/**
 * Email de relance d'une facture impayée (bouton « Relancer » de la page
 * Facturation). Fonction pure : construit l'objet et le corps HTML.
 */

/** jj/mm/aaaa à partir d'une date ISO, 'YYYY-MM-DD' ou Date. '' si invalide. */
export function frDate(d: string | Date | null | undefined): string {
  if (!d) return '';
  if (typeof d === 'string') {
    const m = d.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m && d.length === 10) return `${m[3]}/${m[2]}/${m[1]}`;
  }
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface ReminderEmailInput {
  number: string | null;
  /** Date du premier envoi ; à défaut, la date d'émission est utilisée. */
  sentAt: string | Date | null;
  issueDate: string | null;
  /** Nom de la boutique, ajouté sous « Cordialement, ». */
  shopName?: string | null;
}

/** Paragraphes du message (texte brut), partagés par l'email et l'aperçu. */
export function reminderParagraphs(input: ReminderEmailInput): string[] {
  const date = frDate(input.sentAt) || frDate(input.issueDate);
  const facture = input.number ? `la facture ${input.number}` : 'la facture';
  return [
    'Bonjour,',
    `Sauf erreur de notre part, ${facture} que nous vous avons précédemment adressée`
      + `${date ? ` le ${date}` : ''} reste à ce jour impayée.`,
    'Nous vous remercions de bien vouloir procéder à son règlement dans les meilleurs délais. '
      + 'Vous trouverez à nouveau cette facture en pièce jointe.',
    'Si votre règlement a été effectué entre-temps, nous vous invitons à ne pas tenir compte de cette relance.',
    'Nous restons à votre disposition pour toute information complémentaire.',
    input.shopName?.trim() ? `Cordialement,\n${input.shopName.trim()}` : 'Cordialement,',
  ];
}

export function buildReminderEmail(input: ReminderEmailInput): { subject: string; html: string } {
  const subject = `Relance : facture ${input.number ?? ''} impayée`.replace(/\s+/g, ' ').trim();
  const html = reminderParagraphs(input)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
  return { subject, html };
}
