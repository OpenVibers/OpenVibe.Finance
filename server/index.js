'use strict';
/**
 * OpenVibe.Finance's process: the database (DATABASE_URL through PgBouncer; migrations on DATABASE_DIRECT_URL), the
 * vault (FINANCE_DATA_KEY), sign-in through OpenVibe.Network (OV_OAUTH_CLIENT_ID / OV_OAUTH_CLIENT_SECRET), and the
 * app on 127.0.0.1:PORT (5292). SIGTERM closes the server and the pool.
 */
const path = require('node:path');
const { createDb } = require('openvibe-sdk/db');
const { createSsoClient } = require('openvibe-sdk/sso');
const { createVault } = require('./crypto');
const { createApp } = require('./app');

async function main() {
    const env = process.env;
    const port = Number(env.PORT || 5292);
    const baseUrl = env.BASE_URL || 'https://openvibe.finance';
    // Migrations with the owner role on a direct connection (the runtime role through PgBouncer may only read and write
    // rows: OpenVibe.Host roles/data/add-service.sh), then the runtime handle.
    if (!env.DATABASE_URL || !env.DATABASE_DIRECT_URL) throw new Error('DATABASE_URL and DATABASE_DIRECT_URL are required (OpenVibe.Host roles/data/add-service.sh finance)');
    const owner = createDb({ url: env.DATABASE_DIRECT_URL, service: 'finance-migrate', max: 1 });
    try { await owner.migrate({ dir: path.join(__dirname, '..', 'migrations') }); } finally { await owner.close(); }
    const db = createDb({ url: env.DATABASE_URL, service: 'finance' });
    const vault = createVault(env.FINANCE_DATA_KEY);
    const sso = (more = {}) => createSsoClient({
        site: 'finance', siteName: 'OpenVibe.Finance', baseUrl, clientId: env.OV_OAUTH_CLIENT_ID, clientSecret: env.OV_OAUTH_CLIENT_SECRET,
        networkUrl: env.OV_NETWORK_URL || 'https://openvibe.network', networkInternalUrl: env.OV_NETWORK_INTERNAL_URL || 'http://127.0.0.1:4000',
        secureCookies: env.NODE_ENV === 'production', ...more,
    });
    const auth = env.OV_OAUTH_CLIENT_ID && env.OV_OAUTH_CLIENT_SECRET ? sso() : null;
    // POST /mcp only: also a delegated person token naming finance (SDK 0.187; Network's Connect mints it per call).
    const mcpAuth = auth ? sso({ delegated: true }) : null;
    if (!auth) console.warn('[finance] no OAuth client: sign-in is off');
    // Bank connections stay off unless FINANCE_CONNECTOR names one, and the made-up fixture never runs in production.
    const connector = require('./connector').connectorFrom(env);
    const server = createApp({ db, vault, auth, mcpAuth, baseUrl, connector }).listen(port, '127.0.0.1', () => console.log(`[finance] listening on 127.0.0.1:${port}`));
    process.on('SIGTERM', () => server.close(async () => { try { await db.close(); } finally { process.exit(0); } }));
}

main().catch((err) => { console.error('[finance] could not start:', err && err.message); process.exit(1); });
