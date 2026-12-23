'use strict';
/**
 * The optional bank connector (plan new 28), off unless FINANCE_CONNECTOR names one, and never in production yet: the
 * only connector is an inert fixture of made-up transactions, so the read-only consent and disconnect lifecycle can be
 * tried end to end before any real provider (which needs its own review of rights) is considered.
 *
 *   connectorFrom(env) → the connector, or null (bank connections are unavailable)
 *   connector: { id, name, read({ today }) → rows for store.importRows (each with a fitid, so a second read adds nothing) }
 *
 * A connector only reads. Nothing here can pay, transfer, move money or share a person's history.
 */
const day = (today, back) => new Date(Date.parse(`${today}T00:00:00Z`) - back * 86400000).toISOString().slice(0, 10);

const FIXTURE = Object.freeze({
    id: 'fixture',
    name: 'Sample Bank (made-up data)',
    async read({ today }) {
        return [
            { back: 1, amount_cents: -1250, payee: 'Sample Cafe' },
            { back: 3, amount_cents: -6420, payee: 'Sample Grocer' },
            { back: 7, amount_cents: 150000, payee: 'Sample Payroll', category: 'Income' },
        ].map((r) => ({ posted_on: day(today, r.back), amount_cents: r.amount_cents, payee: r.payee, memo: 'Made-up data', category: r.category || '', fitid: `sample-${day(today, r.back)}-${r.payee}` }));
    },
});

function connectorFrom(env = process.env) {
    if (String(env.FINANCE_CONNECTOR || '').trim() !== 'fixture') return null;
    if (env.NODE_ENV === 'production') return null;   // made-up data never reaches a real person's accounts
    return FIXTURE;
}

module.exports = { connectorFrom, FIXTURE };
