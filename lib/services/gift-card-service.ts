import type { PoolClient } from 'pg';
import { withTransaction, query } from '@/lib/db/client';
import { generateEan13 } from './ean';

/**
 * Service carte cadeau.
 * Code : EAN-13 avec préfixe interne 29 (réservé in-store). Scannable.
 * Tous les mouvements sont append-only (gift_card_movements).
 */
export class GiftCardService {
  static async create(args: {
    organizationId: string;
    /** null : émission automatique (ex. webhook de paiement en ligne), sans
     *  utilisateur HelloPos humain à l'origine — colonne déjà nullable. */
    userId: string | null;
    amount: number;
    expiresAt?: string | null;
    buyer?: { id?: string | null; name?: string; phone?: string; email?: string };
    beneficiaryId?: string | null;
    /** 'gift_card' = carte cadeau (défaut) | 'voucher' = bon d'achat. */
    kind?: 'gift_card' | 'voucher';
    /**
     * Code existant à reprendre (ex. carte/bon déjà en circulation issu de
     * l'ancien logiciel). Si absent, un EAN-13 interne est généré.
     */
    code?: string | null;
    /**
     * Client de transaction déjà ouvert, à réutiliser au lieu d'en ouvrir un
     * nouveau — pour qu'un appelant (ex. webhook d'émission de carte cadeau
     * en ligne) puisse verrouiller/mettre à jour une AUTRE ligne dans LA
     * MÊME transaction atomique que la création de la carte. Sans client
     * fourni : comportement inchangé (ouvre sa propre transaction).
     */
    client?: PoolClient;
  }): Promise<{ id: string; code: string }> {
    if (args.amount <= 0) throw new Error('AMOUNT_REQUIRED');
    const kind = args.kind === 'voucher' ? 'voucher' : 'gift_card';
    // Validité par défaut : 1 an à compter de l'émission si aucune date n'est
    // fournie (une carte cadeau sans date d'expiration est l'exception, pas la
    // règle).
    const expiresAt = args.expiresAt
      ?? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    const run = async (client: PoolClient) => {
      // Code : soit celui fourni (reprise d'un existant, doit être unique),
      // soit un EAN-13 généré avec le préfixe interne 29.
      let code = '';
      const wanted = args.code?.trim();
      if (wanted) {
        const exists = await client.query(
          `SELECT 1 FROM gift_cards WHERE code = $1`,
          [wanted],
        );
        if ((exists.rowCount ?? 0) > 0) throw new Error('CODE_ALREADY_EXISTS');
        code = wanted;
      } else {
        for (let i = 0; i < 5; i++) {
          const candidate = generateEan13('29');
          const exists = await client.query(
            `SELECT 1 FROM gift_cards WHERE code = $1`,
            [candidate],
          );
          if (exists.rowCount === 0) { code = candidate; break; }
        }
      }
      if (!code) throw new Error('CODE_GENERATION_FAILED');

      // La colonne `kind` (migration 0054) peut être absente sur un schéma
      // ancien : détection runtime pour ne pas casser la création.
      const kindColRes = await client.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_name = 'gift_cards' AND column_name = 'kind'`,
      );
      const hasKindCol = (kindColRes.rowCount ?? 0) > 0;

      // Détection runtime : colonnes acheteur présentes ? (la migration 0006 a-t-elle été appliquée ?)
      const colsRes = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'gift_cards' AND column_name IN ('buyer_name','buyer_phone','buyer_email')`,
      );
      const hasBuyerCols = colsRes.rowCount === 3;

      // Colonne `kind` insérée seulement si elle existe (sinon défaut BDD).
      const kindCol = hasKindCol ? ', kind' : '';
      const kindVal = hasKindCol ? `, '${kind}'` : '';

      let ins;
      if (hasBuyerCols) {
        ins = await client.query<{ id: string }>(
          `INSERT INTO gift_cards
             (organization_id, code, initial_amount, balance,
              expires_at, buyer_id, beneficiary_id,
              buyer_name, buyer_phone, buyer_email, status${kindCol})
           VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8,$9,'active'${kindVal})
           RETURNING id`,
          [
            args.organizationId, code, args.amount,
            expiresAt,
            args.buyer?.id ?? null,
            args.beneficiaryId ?? null,
            args.buyer?.name ?? null,
            args.buyer?.phone ?? null,
            args.buyer?.email ?? null,
          ],
        );
      } else {
        // Schéma initial — pas de coordonnées libres ; on accepte quand même la création.
        ins = await client.query<{ id: string }>(
          `INSERT INTO gift_cards
             (organization_id, code, initial_amount, balance,
              expires_at, buyer_id, beneficiary_id, status${kindCol})
           VALUES ($1,$2,$3,$3,$4,$5,$6,'active'${kindVal})
           RETURNING id`,
          [
            args.organizationId, code, args.amount,
            expiresAt,
            args.buyer?.id ?? null,
            args.beneficiaryId ?? null,
          ],
        );
      }

      const gcId = ins.rows[0]!.id;
      await client.query(
        `INSERT INTO gift_card_movements
           (organization_id, gift_card_id, movement_type, amount_delta, balance_after, user_id)
         VALUES ($1,$2,'issue',$3,$3,$4)`,
        [args.organizationId, gcId, args.amount, args.userId],
      );

      return { id: gcId, code };
    };
    if (args.client) return run(args.client);
    return withTransaction(run);
  }

  /**
   * Corrige manuellement le solde d'une carte cadeau (migration 0110).
   * Motif obligatoire, mouvement 'correction' tracé (append-only, comme
   * tout gift_card_movements) — jamais une simple écriture silencieuse.
   *
   * Cas d'usage réel : un règlement de compte client par carte cadeau
   * n'avait pas débité la carte (bug corrigé séparément) — son solde restait
   * faussé sans aucun moyen, avant cet outil, de le corriger depuis l'app.
   */
  static async correctBalance(args: {
    organizationId: string;
    userId: string;
    giftCardId: string;
    newBalance: number;
    reason: string;
  }): Promise<{ balance: number; status: string }> {
    return withTransaction(async (client) => {
      const gc = await client.query<{ id: string; balance: string; initial_amount: string }>(
        `SELECT id, balance::text, initial_amount::text FROM gift_cards
          WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [args.giftCardId, args.organizationId],
      );
      if (gc.rowCount === 0) throw new Error('GIFT_CARD_NOT_FOUND');
      const current = gc.rows[0]!;
      const oldBalance = Number(current.balance);
      const newBalance = Math.round(args.newBalance * 100) / 100;
      if (newBalance < 0) throw new Error('INVALID_BALANCE');
      if (newBalance > Number(current.initial_amount) + 0.005) throw new Error('BALANCE_EXCEEDS_INITIAL');

      const newStatus = newBalance <= 0.005
        ? 'used'
        : newBalance >= Number(current.initial_amount) - 0.005 ? 'active' : 'partially_used';
      await client.query(
        `UPDATE gift_cards SET balance = $1, status = $2 WHERE id = $3`,
        [newBalance, newStatus, args.giftCardId],
      );
      await client.query(
        `INSERT INTO gift_card_movements
           (organization_id, gift_card_id, movement_type, amount_delta, balance_after, user_id, reason)
         VALUES ($1,$2,'correction',$3,$4,$5,$6)`,
        [args.organizationId, args.giftCardId, newBalance - oldBalance, newBalance, args.userId, args.reason],
      );
      return { balance: newBalance, status: newStatus };
    });
  }

  /** Recherche un code (équivalent au scan). */
  static async lookup(organizationId: string, code: string) {
    const { rows } = await query<{
      id: string; code: string; balance: string; status: string;
      expires_at: string | null;
      buyer_name: string | null; buyer_phone: string | null;
      beneficiary_id: string | null;
    }>(
      `SELECT id, code, balance::text, status, expires_at,
              buyer_name, buyer_phone, beneficiary_id
         FROM gift_cards
        WHERE organization_id = $1 AND code = $2`,
      [organizationId, code.trim()],
    );
    return rows[0] ?? null;
  }

  /**
   * Recherche libre. Si q est vide on renvoie les cartes utilisables les
   * plus récentes (utile au moment de l'encaissement).
   * Champs cherchés : code, buyer_name, buyer_phone, buyer_email,
   *                   nom du client bénéficiaire rattaché.
   */
  static async search(organizationId: string, q: string, limit = 20) {
    const trimmed = q.trim().toLowerCase();
    if (!trimmed) {
      const { rows } = await query(
        `SELECT g.id, g.code, g.balance::text, g.status, g.expires_at,
                g.buyer_name, g.buyer_phone, g.initial_amount::text,
                COALESCE(c.company_name,
                  NULLIF(TRIM(CONCAT(c.first_name,' ',c.last_name)), '')) AS beneficiary_name
           FROM gift_cards g
           LEFT JOIN customers c ON c.id = g.beneficiary_id
          WHERE g.organization_id = $1
            AND g.status IN ('active','partially_used')
          ORDER BY g.issued_at DESC
          LIMIT $2`,
        [organizationId, limit],
      );
      return rows;
    }
    const needle = `%${trimmed}%`;
    const { rows } = await query(
      `SELECT g.id, g.code, g.balance::text, g.status, g.expires_at,
              g.buyer_name, g.buyer_phone, g.initial_amount::text,
              COALESCE(c.company_name,
                NULLIF(TRIM(CONCAT(c.first_name,' ',c.last_name)), '')) AS beneficiary_name
         FROM gift_cards g
         LEFT JOIN customers c ON c.id = g.beneficiary_id
        WHERE g.organization_id = $1
          AND (lower(coalesce(g.buyer_name,'')) LIKE $2
               OR coalesce(g.buyer_phone,'') LIKE $2
               OR lower(coalesce(g.buyer_email,'')) LIKE $2
               OR g.code LIKE $2
               OR lower(coalesce(c.company_name,'')) LIKE $2
               OR lower(coalesce(c.first_name,'')) LIKE $2
               OR lower(coalesce(c.last_name,'')) LIKE $2)
        ORDER BY g.issued_at DESC
        LIMIT $3`,
      [organizationId, needle, limit],
    );
    return rows;
  }
}
