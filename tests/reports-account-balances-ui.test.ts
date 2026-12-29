import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('ReportsClient.tsx — onglet "Soldes comptes clients"', () => {
  const src = readFileSync('app/(app)/reports/ReportsClient.tsx', 'utf8');

  it('ajoute account_balances à la liste des rapports, endpoint customer-balances', () => {
    expect(src).toMatch(/key: 'account_balances', label: 'Soldes comptes clients', icon: 'customers', endpoint: 'customer-balances'/);
  });

  it('le clic "Historique" charge /api/customers/:id/account-movements', () => {
    expect(src).toMatch(/fetch\(`\/api\/customers\/\$\{row\.customer_id\}\/account-movements`\)/);
  });
});
