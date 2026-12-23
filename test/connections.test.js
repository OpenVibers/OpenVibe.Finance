'use strict';
/**
 * Bank connections (plan new 28) on a migrated PostgreSQL (PGlite): off by default and said so; with the inert fixture,
 * a read-only consent, reading, a double click, disconnecting (twice, too), a reply that comes back after the person
 * disconnected, a connector that fails, connections switched off with one still open, two people who never see each
 * other's, export and deletion. A stand-in signs people in with an x-test-user header.
 */
const assert = require('assert');
const path = require('node:path');
const crypto = require('node:crypto');
const { createTestDb } = require('openvibe-sdk/testing');
const { createVault } = require('../server/crypto');
const { createApp } = require('../server/app');
const { connectorFrom, FIXTURE } = require('../server/connector');

const ADA = 'usr_01JCZ3NDEKTSV4RRFFQ69G5FAW';
const BO = 'usr_01JCZ3NDEKTSV4RRFFQ69G5FAX';
const SAME = { 'sec-fetch-site': 'same-origin' };

(async () => {
    const { db, close } = await createTestDb({ migrations: path.join(__dirname, '..', 'migrations'), store: process.env.FINANCE_TEST_STORE || 'pglite', service: 'finance' });
    const vault = createVault(crypto.randomBytes(32).toString('base64'));
    const auth = {
        router: (express) => express.Router(),
        optionalAuth: () => (req, _res, next) => { const u = req.get('x-test-user'); if (u) req.user = { subject_id: u }; next(); },
    };
    // The fixture, with a hook to run something while it "reads" (the person disconnecting in another tab) or to fail.
    let during = null;
    const fixture = { id: FIXTURE.id, name: FIXTURE.name, read: async (a) => { if (during) await during(); return FIXTURE.read(a); } };
    const servers = [];
    const start = async (connector) => {
        const server = createApp({ db, vault, auth, connector, now: () => new Date('2026-11-18T12:00:00Z') }).listen(0, '127.0.0.1');
        await new Promise((r) => server.once('listening', r));
        servers.push(server);
        const base = `http://127.0.0.1:${server.address().port}`;
        return async (p, { as = null, method = 'GET', form = null, headers = SAME } = {}) => {
            const h = { ...headers };
            if (as) h['x-test-user'] = as;
            let body;
            if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
            const r = await fetch(base + p, { method, headers: h, body, redirect: 'manual' });
            return { status: r.status, location: r.headers.get('location'), text: await r.text() };
        };
    };
    const off = await start(null);
    const on = await start(fixture);
    const txns = async (owner) => Number(await db.value('SELECT count(*) FROM finance_transactions WHERE owner = $1', [owner]));
    let failed = 0;
    const check = async (name, fn) => { try { await fn(); console.log(`  ✓ ${name}`); } catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.stack}`); } };

    try {
        const acc = /\/accounts\/(acc_[\w-]+)/.exec((await on('/accounts', { as: ADA, method: 'POST', form: { name: 'Everyday checking', kind: 'checking' } })).location)[1];
        let con;

        await check('the switch: unset, or the fixture in production, is no connector', async () => {
            assert.strictEqual(connectorFrom({}), null);
            assert.strictEqual(connectorFrom({ FINANCE_CONNECTOR: 'fixture', NODE_ENV: 'production' }), null);
            assert.strictEqual(connectorFrom({ FINANCE_CONNECTOR: 'plaid' }), null);
            assert.strictEqual(connectorFrom({ FINANCE_CONNECTOR: 'fixture' }), FIXTURE);
        });

        await check('off: the page says it is not available, nothing connects, the home page does not offer it', async () => {
            const page = await off('/connections', { as: ADA });
            assert.strictEqual(page.status, 200);
            assert.match(page.text, /Bank connections are not available here/);
            assert.doesNotMatch(page.text, /action="\/connections"/);
            assert.strictEqual((await off('/connections', { as: ADA, method: 'POST', form: { account: acc, allow: 'yes' } })).status, 409);
            assert.doesNotMatch((await off('/', { as: ADA })).text, /href="\/connections"/);
            assert.strictEqual(Number(await db.value('SELECT count(*) FROM finance_connections')), 0);
            assert.strictEqual((await off('/connections')).status, 303, 'signed out: sign in');
        });

        await check('on: consent needs the tick; a double click is one read-only connection', async () => {
            assert.match((await on('/', { as: ADA })).text, /href="\/connections">Bank connections</);
            assert.match((await on('/connections', { as: ADA })).text, /It can never pay, move money, invest, or share your history/);
            assert.strictEqual((await on('/connections', { as: ADA, method: 'POST', form: { account: acc } })).location, '/connections?unsure=1');
            assert.strictEqual(Number(await db.value('SELECT count(*) FROM finance_connections')), 0);
            const [a, b] = await Promise.all([1, 2].map(() => on('/connections', { as: ADA, method: 'POST', form: { account: acc, allow: 'yes' } })));
            assert.strictEqual(a.location, '/connections?connected=1');
            assert.strictEqual(b.location, '/connections?connected=1');
            const rows = await db.many('SELECT id, scope, revoked_at FROM finance_connections WHERE owner = $1', [ADA]);
            assert.strictEqual(rows.length, 1);
            assert.strictEqual(rows[0].scope, 'read');
            con = rows[0].id;
            await assert.rejects(db.exec("UPDATE finance_connections SET scope = 'pay' WHERE id = $1", [con]), 'the database holds read only');
            assert.match((await on('/connections', { as: ADA })).text, /Connected [A-Z][a-z]{2} \d{1,2}, \d{4}\. Reads only\. Not read yet\./);
        });

        await check('reading adds the made-up transactions once; reading again adds none', async () => {
            assert.strictEqual((await on(`/connections/${con}/read`, { as: ADA, method: 'POST' })).location, '/connections?imported=3,0');
            assert.strictEqual(await txns(ADA), 3);
            assert.strictEqual((await on(`/connections/${con}/read`, { as: ADA, method: 'POST' })).location, '/connections?imported=0,3');
            assert.strictEqual(await txns(ADA), 3);
            assert.match((await on(`/accounts/${acc}`, { as: ADA })).text, /Sample Grocer/);
        });

        await check('owner only: another person neither sees, reads nor disconnects it', async () => {
            const page = await on('/connections', { as: BO });
            assert.doesNotMatch(page.text, /Everyday checking|Sample Bank \(made-up data\)<\/span><span>Connected/);
            assert.strictEqual((await on(`/connections/${con}/read`, { as: BO, method: 'POST' })).status, 404);
            assert.strictEqual((await on(`/connections/${con}/disconnect`, { as: BO, method: 'POST' })).status, 404);
            assert.strictEqual((await on('/connections', { as: BO, method: 'POST', form: { account: acc, allow: 'yes' } })).status, 404, 'nor connects her account');
            assert.strictEqual(await db.value('SELECT revoked_at FROM finance_connections WHERE id = $1', [con]), null);
            assert.strictEqual((await on('/api/v1/connections', { as: ADA })).status, 404, 'no API twin');
            assert.strictEqual((await on(`/connections/${con}/disconnect`, { as: ADA, method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403, 'a write from another site is refused');
        });

        await check('a connector that fails reads nothing and says so', async () => {
            during = async () => { throw new Error('upstream down'); };
            const r = await on(`/connections/${con}/read`, { as: ADA, method: 'POST' });
            during = null;
            assert.strictEqual(r.status, 502);
            assert.match(r.text, /The bank did not answer\. Nothing was read/);
        });

        await check('an answer that comes back after the person disconnected adds nothing', async () => {
            const fresh = /\/accounts\/(acc_[\w-]+)/.exec((await on('/accounts', { as: ADA, method: 'POST', form: { name: 'Second', kind: 'savings' } })).location)[1];
            await on('/connections', { as: ADA, method: 'POST', form: { account: fresh, allow: 'yes' } });
            const late = await db.value('SELECT id FROM finance_connections WHERE account_id = $1', [fresh]);
            during = async () => { assert.strictEqual((await on(`/connections/${late}/disconnect`, { as: ADA, method: 'POST' })).location, '/connections?disconnected=1'); };
            const r = await on(`/connections/${late}/read`, { as: ADA, method: 'POST' });
            during = null;
            assert.strictEqual(r.status, 409, r.text);
            assert.match(r.text, /disconnected: nothing was read/);
            assert.strictEqual(Number(await db.value('SELECT count(*) FROM finance_transactions WHERE account_id = $1', [fresh])), 0);
            assert.strictEqual(await db.value('SELECT last_read_at FROM finance_connections WHERE id = $1', [late]), null);
        });

        await check('switched off with one still open: said truthfully, nothing read, disconnect still works', async () => {
            const page = await off('/connections', { as: ADA });
            assert.match(page.text, /Connected, but not reading: bank connections are off here now/);
            // The way to take the consent back stays in reach: the home page links it while one is open, even when off.
            assert.match((await off('/', { as: ADA })).text, /href="\/connections">Bank connections</, 'an open consent keeps its link home');
            assert.doesNotMatch((await off('/', { as: BO })).text, /href="\/connections"/, 'nobody else is offered it');
            assert.doesNotMatch(page.text, new RegExp(`/connections/${con}/read`));
            assert.strictEqual((await off(`/connections/${con}/read`, { as: ADA, method: 'POST' })).status, 409);
            assert.strictEqual((await off(`/connections/${con}/disconnect`, { as: ADA, method: 'POST' })).location, '/connections?disconnected=1');
            assert.strictEqual((await off(`/connections/${con}/disconnect`, { as: ADA, method: 'POST' })).location, '/connections?disconnected=1', 'twice is fine');
        });

        await check('disconnected: said so, never read again, its reads kept; a new consent is a new connection', async () => {
            const page = await on('/connections', { as: ADA });
            assert.match(page.text, /Disconnected [A-Z][a-z]{2} \d{1,2}, \d{4}\. Nothing more is read/);
            assert.doesNotMatch(page.text, new RegExp(`/connections/${con}/(read|disconnect)`));
            assert.strictEqual((await on(`/connections/${con}/read`, { as: ADA, method: 'POST' })).status, 409);
            assert.strictEqual(await txns(ADA), 3);
            await on('/connections', { as: ADA, method: 'POST', form: { account: acc, allow: 'yes' } });
            assert.strictEqual(Number(await db.value('SELECT count(*) FROM finance_connections WHERE account_id = $1 AND revoked_at IS NULL', [acc])), 1);
        });

        await check('export carries the consents; delete everything removes them', async () => {
            const out = JSON.parse((await on('/data/export', { as: ADA })).text);
            assert.strictEqual(out.connections.length, 3);
            assert.ok(out.connections.every((c) => c.scope === 'read' && c.provider === 'fixture'));
            await on('/data/delete', { as: ADA, method: 'POST', form: { sure: 'yes' } });
            assert.strictEqual(Number(await db.value('SELECT count(*) FROM finance_connections WHERE owner = $1', [ADA])), 0);
        });
    } finally {
        for (const s of servers) s.close();
        await close();
    }
    if (failed) { console.log(`connections: ${failed} failed`); process.exit(1); }
    console.log('connections: all passed');
})().catch((e) => { console.error(e); process.exit(1); });
