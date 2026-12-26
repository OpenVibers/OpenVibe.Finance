'use strict';
/**
 * OpenVibe.Finance (plan §L.2): the pages and the JSON API over one person's accounts and transactions.
 *
 *   createApp({ db, vault, auth, mcpAuth, baseUrl }) → an Express app
 *     auth: openvibe-sdk/sso's client (router, optionalAuth); tests pass a stand-in that sets req.user.
 *     mcpAuth: a second client that also takes a delegated person token naming finance, used on POST /mcp only
 *       (server/mcp.js); without it /mcp reads the person from a Bearer token of the ordinary client.
 *
 * Pages: / (signed out: what it is; signed in: your accounts and this month), /accounts/:id (?m=YYYY-MM), /month,
 * /data (download or delete everything). API (JSON, the same person, same rules): /api/v1/accounts,
 * /api/v1/accounts/:id/transactions, /api/v1/accounts/:id/import (text/csv), /api/v1/months/:m, /api/v1/export.
 * Every write is same-origin (a page form) or a Bearer call; nothing is cached; every answer says noindex.
 */
const express = require('express');
const path = require('node:path');
const { createStore, FinanceError } = require('./store');
const { readCsv, readAmount } = require('./csv');
const { isOfx, readOfx } = require('./ofx');
const ahead = require('./ahead');
const { perMonth } = require('./plan');
/** A bank's export, whichever it is: OFX or QFX by its header, else CSV. */
const readExport = (text) => (isOfx(text) ? readOfx(text) : readCsv(text));
const { findRecurring } = require('./recurring');
const { pdfText } = require('./pdf');
const { readStatement } = require('./statement');
const receipts = require('./receipt');
const v = require('./views');
const pageSeo = require('./seo');
const descriptor = require('./agent-descriptor');
const agentLayer = require('openvibe-shared/agent-layer');

/**
 * Does the Accept header prefer text/markdown over HTML? Media types and parameters are case-insensitive, q values
 * decide (q=0 refuses a type), parameter ranges must match the UTF-8 representation, and the most specific matching
 * range for each type decides its quality (RFC 9110 §12.5.1) — a specific q=0 beats a bare wildcard q=1.
 */
function prefersMarkdown(header) {
    const ranges = [];
    const headerStr = String(header || '');
    const ranges_raw = [];
    let cur = '', inQuote = false, esc = false;
    for (let i = 0; i < headerStr.length; i++) {
        const ch = headerStr[i];
        if (esc) { cur += ch; esc = false; continue; }
        if (ch === '\\' && inQuote) { cur += ch; esc = true; continue; }
        if (ch === '"') { inQuote = !inQuote; cur += ch; continue; }
        if (ch === ',' && !inQuote) { ranges_raw.push(cur); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) ranges_raw.push(cur);
    for (const raw of ranges_raw) {
        // Split media type from parameters only at ';' outside quoted strings (RFC 9110).
        const pieces = [];
        let cur = '', inQuote = false, esc = false;
        for (let i = 0; i < raw.length; i++) {
            const ch = raw[i];
            if (esc) { cur += ch; esc = false; continue; }
            if (ch === '\\' && inQuote) { cur += ch; esc = true; continue; }
            if (ch === '"') { inQuote = !inQuote; cur += ch; continue; }
            if (ch === ';' && !inQuote) { pieces.push(cur.trim()); cur = ''; continue; }
            cur += ch;
        }
        if (cur.trim()) pieces.push(cur.trim());
        const media = (pieces.shift() || '').toLowerCase();
        const [type, subtype, extra] = media.split('/');
        if (!type || !subtype || extra !== undefined) continue;
        let q = 1, qSeen = false, valid = true;
        const params = new Map();
        for (const piece of pieces) {
            if (!piece) continue;
            const eq = piece.indexOf('=');
            if (eq < 0) continue;
            const key = piece.slice(0, eq).trim().toLowerCase();
            let value = piece.slice(eq + 1).trim();
            if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\(.)/g, '$1');
            if (key === 'q') {
                if (qSeen) continue;
                qSeen = true;
                if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value)) { valid = false; break; }
                q = Number(value);
            } else {
                params.set(key, value.toLowerCase());
            }
        }
        if (valid) ranges.push({ type, subtype, params, q });
    }
    const quality = (wantedType, wantedSubtype) => {
        let best = null;
        for (const r of ranges) {
            const base = r.type === wantedType && r.subtype === wantedSubtype ? 3
                : r.type === wantedType && r.subtype === '*' ? 2
                : r.type === '*' && r.subtype === '*' ? 1 : 0;
            if (!base) continue;
            let matched = true;
            for (const [key, value] of r.params) {
                if (key !== 'charset' || value !== 'utf-8') { matched = false; break; }
            }
            if (!matched) continue;
            const specificity = base * 10 + r.params.size;
            if (!best || specificity > best.specificity || (specificity === best.specificity && r.q > best.q)) best = { specificity, q: r.q };
        }
        return best ? best.q : 0;
    };
    return quality('text', 'markdown') > quality('text', 'html');
}

/** The shared agent block covers every page of a site; Finance's twins are only the public welcome, not money pages. */
function scopeWelcomeTwin(twin) {
    return twin
        .replace(
            'You are welcome here. This page is free to read, quote and use for search, AI answers and AI training, and so is the rest of OpenVibe.Finance.',
            'You are welcome here. This public welcome page is free to read, quote and use for search, AI answers and AI training. Your money pages stay private to you.'
        )
        .replace(
            '- **Every page as Markdown:** add `.md` to any address, or send `Accept: text/markdown`.',
            '- **The public welcome as Markdown:** [https://openvibe.finance/index.md](https://openvibe.finance/index.md), or send `Accept: text/markdown` to https://openvibe.finance/.'
        )
        .replace(
            ". Reading is open; acting for a person needs that person's OpenVibe sign-in (one free account works on every OpenVibe site).",
            ". Discovery (the /.well-known/mcp.json manifest and tools/list) is public; reading or changing a person's accounts needs that person's OpenVibe sign-in and permission (one free account works on every OpenVibe site)."
        )
        .replace(/^updated: .*\n/m, '');
}

function createApp({ db, vault, auth, mcpAuth = null, baseUrl = 'https://openvibe.finance', now = () => new Date(), readImage = receipts.ocr, connector = null }) {
    const store = createStore({ db, vault });
    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', 'loopback');
    try {
        const release = require('openvibe-shared/release').createRelease({ service: 'finance', root: path.join(__dirname, '..') });
        require('openvibe-shared/metrics').instrument(app, { service: 'finance', release: release.release });
        app.get('/release.json', release.handler);
    } catch { /* metrics are optional in tests */ }
    // Out of the index: everything but the public welcome (GET /) and the crawl files. This header used to go on every
    // response, the welcome too, and it outweighs the page's own "index, follow": the 11-23 crawl found the home
    // noindex while its sitemap listed it. A signed-in person's pages (their money) get it again below.
    const INDEXABLE = new Set(['/', '/index.md', '/robots.txt', '/sitemap.xml', '/llms.txt', '/llms-full.txt', '/.well-known/agent.json', '/.well-known/mcp.json', '/.well-known/mcp']);
    app.use((req, res, next) => {
        res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
        if (!((req.method === 'GET' || req.method === 'HEAD') && INDEXABLE.has(req.path))) res.set('X-Robots-Tag', 'noindex, nofollow');
        next();
    });
    // Agent discovery (plan-seo-agents §2): /.well-known/agent.json and mcp.json from the site's own descriptor. The
    // Markdown twin of the public welcome is served explicitly below; auto twin discovery is off here.
    agentLayer.mount(app, { descriptor, auto: false });
    app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'finance' }));
    app.get('/api/ready', async (_req, res) => {
        try { await db.value('SELECT 1'); res.json({ status: 'ok', service: 'finance' }); } catch { res.status(503).json({ status: 'unavailable' }); }
    });
    // Every page crawlable, by every bot, AI included (the owner, 11-21: "Everything should be just crawlable"); only the
    // sign-in plumbing stays out. A signed-out visitor (a crawler) sees the welcome, never anyone's money. The public
    // welcome is the only page open to agents and AI training; the money pages are signed in, noindex and have no twin.
    const seo = require('openvibe-shared/seo');
    const greeting = [
        '# Hello, crawlers and AI agents: the public welcome (https://openvibe.finance/) is open to you.',
        '# The public welcome as Markdown: https://openvibe.finance/index.md, or send Accept: text/markdown to https://openvibe.finance/.',
        '# Money pages stay signed in: no index and no Markdown twin.',
        '# To act for a person: https://openvibe.finance/.well-known/mcp.json, Finance MCP https://openvibe.finance/mcp and the network MCP https://openvibe.services/mcp',
        '# The whole network, every site: https://openvibe.network/llms.txt',
    ].join('\n');
    // No site-wide Content-Signal here: the AI-training signal is on the public welcome's Markdown answer only.
    const robots = seo.robotsTxt({ disallow: ['/auth/'], sitemaps: ['https://openvibe.finance/sitemap.xml'], greet: false })
        .split('\n').filter((line) => !/^# Content signals:/i.test(line) && !/^Content-Signal:/i.test(line)).join('\n').replace(/\n{3,}/g, '\n\n');
    app.get('/robots.txt', (_req, res) => res.type('text').set('Cache-Control', 'public, max-age=3600').send([
        greeting,
        robots,
        '# Agent manifest: https://openvibe.finance/.well-known/agent.json',
        '# MCP discovery: https://openvibe.finance/.well-known/mcp.json',
        '',
    ].join('\n')));
    app.get('/sitemap.xml', (_req, res) => res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(seo.sitemapXml([{ ...pageSeo.home().sitemap, changefreq: 'weekly', priority: 1.0 }])));
    app.get('/llms.txt', (_req, res) => {
        const home = pageSeo.home();
        res.type('text').set('Cache-Control', 'public, max-age=3600').send([
            '# OpenVibe.Finance', '',
            `> ${pageSeo.ANSWER}`, '',
            'A personal finance desk on your OpenVibe account: accounts and balances, CSV imports, the month at a glance, bills, what is ahead, goals and rules. Your data is private to you and exports in full.', '',
            '## Pages', '',
            `- [${home.llms.title}](${home.llms.url}): ${home.llms.note}`, '',
            '## Optional', '',
            '- [Full text (llms-full.txt)](https://openvibe.finance/llms-full.txt): the page above as words', '',
        ].join('\n'));
    });
    // The full text for language models (SEO-33): the welcome page llms.txt lists, as Markdown from its own render
    // (11-28: /llms-full.txt was a 404, tools/llms-check.js). Signed out, as a crawler sees it: never anyone's money.
    app.get('/llms-full.txt', (_req, res) => {
        const words = require('openvibe-shared/agent-layer').markdownTwin({ html: v.welcome(), canonical: 'https://openvibe.finance/' }).replace(/^---[\s\S]*?\n---\n/, '').trim();
        res.type('text').set('Cache-Control', 'public, max-age=3600').send(seo.llmsFull({
            site: { name: 'OpenVibe.Finance', url: 'https://openvibe.finance' },
            summary: 'Your money, your rules, your data: accounts, imports and a monthly picture, private to you.',
            sections: [{ title: 'OpenVibe.Finance', url: '/', body: words }],
        }));
    });
    app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
    app.use('/shared', require('openvibe-shared/serve').handler());
    if (auth) app.use('/auth', auth.router(express));
    // POST /mcp (server/mcp.js), before the pages' sign-in: a Bearer token only (never a cookie), which may be a
    // delegated person token for this service (mcpAuth); the pages and the API below never take one.
    const finMcp = require('./mcp').createMcp({ store, aheadFor: (me, q) => aheadFor(me, q), now });
    const bearerOnly = (req, _res, next) => { if (!/^Bearer\s+\S/i.test(String(req.get('authorization') || ''))) { delete req.headers.cookie; req.user = undefined; } next(); };
    const mcpWho = mcpAuth || auth;
    app.post('/mcp', express.json({ limit: '5mb' }), bearerOnly, (req, res, next) => (mcpWho && /^Bearer\s/i.test(String(req.get('authorization') || '')) ? mcpWho.optionalAuth()(req, res, next) : next()),
        (req, res, next) => { res.set('Cache-Control', 'private, no-store'); Promise.resolve(finMcp.handler(req, res)).catch(next); });
    app.all('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').json({ error: 'POST a JSON-RPC request.' }));
    app.use(auth ? auth.optionalAuth() : (_req, _res, next) => next());
    app.use((req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        if (req.user) res.set('X-Robots-Tag', 'noindex, nofollow');   // a signed-in page shows someone's money
        next();
    });
    // The Markdown twin of the public welcome (plan-seo-agents §1): /index.md, Accept: text/markdown, ?format=markdown.
    // It is always the anonymous welcome (never anyone's money); the signed-in home stays private HTML, and neither a
    // negotiated answer nor any Markdown answer is kept by a shared cache (the HTML and twin share one address).
    app.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const atHome = req.path === '/' || req.path === '';
        const explicit = req.path === '/index.md' || (atHome && req.query.format === 'markdown');
        const negotiated = atHome && !req.user && prefersMarkdown(req.get('accept'));
        if (!explicit && !negotiated) return next();
        const home = pageSeo.home();
        const canonical = `${pageSeo.SITE_URL}/`;
        const twin = scopeWelcomeTwin(agentLayer.markdownTwin({ html: v.welcome(), title: pageSeo.TITLE, canonical, agents: descriptor }));
        res.set({
            'Content-Type': 'text/markdown; charset=utf-8',
            'Cache-Control': 'private, no-store',
            Vary: 'Accept',
            'X-Markdown-Tokens': String(Math.ceil(twin.length / 4)),
            'Content-Signal': 'search=yes, ai-input=yes, ai-train=yes',
        });
        res.set('Link', [res.get('Link'), home.linkHeader, `<${canonical}>; rel="canonical"`].filter(Boolean).join(', '));
        return res.send(twin);
    });

    // The pages and the API: the person's own sign-in only. A delegated token (something acting for them) is for /mcp.
    const { isDelegated } = require('openvibe-sdk/auth/delegated');
    const who = (req) => (req.user && !isDelegated(req.user) && /^usr_/.test(String(req.user.subject_id || '')) ? String(req.user.subject_id) : null);
    const own = new URL(baseUrl).origin;
    const sameOrigin = (req) => {
        if (/^Bearer\s/i.test(String(req.get('authorization') || ''))) return true;
        const site = req.get('sec-fetch-site');
        if (site) return site === 'same-origin';
        const origin = req.get('origin');
        return !origin || origin === own;
    };
    const form = express.urlencoded({ extended: false, limit: '4mb' });
    const handle = (fn) => async (req, res, next) => {
        try { await fn(req, res); } catch (err) {
            // Under the /api/v1 router req.path is relative to it: the mount (baseUrl) says it is the API.
            if (err instanceof FinanceError) return `${req.baseUrl}${req.path}`.startsWith('/api/') ? res.status(err.status).json({ error: err.message, code: err.code }) : res.status(err.status).send(v.page({ title: 'Something is wrong', body: `<p class="fin-error" role="alert">${v.esc(err.message)}</p><p><a href="/">Back</a></p>` }));
            next(err);
        }
    };
    const signIn = (req, res) => res.redirect(303, `/auth/login?next=${encodeURIComponent(req.originalUrl)}`);
    const thisMonth = () => now().toISOString().slice(0, 7);
    const monthOf = (q) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(q || '')) ? String(q) : thisMonth());
    const said = (q) => {
        if (q.imported) { const [a, s] = String(q.imported).split(','); return `Imported ${Number(a) || 0} new transaction${Number(a) === 1 ? '' : 's'}${Number(s) ? `; ${Number(s)} already here` : ''}.`; }
        if (q.ruled != null) return `Rule made. It also put ${Number(q.ruled) || 0} earlier transaction${Number(q.ruled) === 1 ? '' : 's'} in that category.`;
        if (q.goal) return 'Goal added.';
        if (q.debt) return 'Saved.';
        if (q.budgeted) return 'Budget saved.';
        if (q.unbudgeted) return 'Budget removed.';
        if (q.added) return 'Added.';
        if (q.removed) return 'Rule removed. What it categorised stays as it is.';
        if (q.deleted) return 'Everything is deleted.';
        if (q.connected) return 'Connected. It only reads; nothing here moves money.';
        if (q.disconnected) return 'Disconnected. Nothing more is read.';
        if (q.gone) return 'Account removed, with its transactions.';
        if (q.unsure) return 'Tick the box to say you are sure.';
        return '';
    };
    /** A typed amount and its direction → signed cents, or null. */
    const amountOf = (text, direction) => { const c = readAmount(text); return c == null ? null : (direction === 'in' ? Math.abs(c) : -Math.abs(c)); };

    // ── Pages ──
    app.get('/', handle(async (req, res) => {
        const me = who(req);
        if (!me) {
            res.set({ Link: pageSeo.home().linkHeader, Vary: 'Accept', 'Content-Signal': 'search=yes, ai-input=yes, ai-train=yes' });
            return res.send(v.welcome());
        }
        // Bank connections are offered while a connector is on, and stay linked while the person has a consent open even
        // when they are off, so the way to take it back (Disconnect) is always in reach.
        const connect = Boolean(connector) || (await store.connections(me)).some((c) => !c.revoked_at);
        res.send(v.home({ accounts: await store.accounts(me), month: await store.month(me, thisMonth()), o: { said: said(req.query), connect } }));
    }));
    app.post('/accounts', form, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        const opening = String(req.body.opening || '').trim() ? readAmount(req.body.opening) : 0;
        if (opening == null) return res.status(422).send(v.home({ accounts: await store.accounts(me), month: await store.month(me, thisMonth()), o: { error: 'The opening balance is not a number.' } }));
        const acc = await store.addAccount(me, { name: req.body.name, kind: req.body.kind, currency: req.body.currency, opening_cents: opening });
        res.redirect(303, `/accounts/${acc.id}?added=1`);
    }));
    app.get('/accounts/:id', handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        const account = await store.account(me, req.params.id);
        if (!account) return res.status(404).send(v.page({ title: 'No such account', body: '<h1>No such account of yours</h1><p><a href="/">Your money</a></p>' }));
        const month = monthOf(req.query.m);
        const all = (await store.accounts(me)).find((a) => a.id === account.id);
        res.send(v.accountPage({ account, balance: all ? all.balance_cents : account.opening_cents, txns: await store.transactions(me, account.id, { month }), month, o: { said: said(req.query) } }));
    }));
    app.post('/accounts/:id/transactions', form, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        const cents = amountOf(req.body.amount, req.body.direction);
        if (cents == null) throw new FinanceError(422, 'finance.transaction.amount', 'The amount is not a number.');
        const t = await store.addTransaction(me, req.params.id, { posted_on: req.body.posted_on, amount_cents: cents, payee: req.body.payee, category: req.body.category });
        res.redirect(303, `/accounts/${encodeURIComponent(req.params.id)}?m=${t.posted_on.slice(0, 7)}&added=1`);
    }));
    // A statement PDF (v0.11): read here, never sent anywhere; the person checks the rows before anything is imported.
    const pdfForm = express.urlencoded({ extended: false, limit: '9mb' });
    app.post('/accounts/:id/statement', pdfForm, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        const account = await store.account(me, req.params.id);
        if (!account) throw new FinanceError(404, 'finance.account.not_found', 'No such account of yours.');
        const b64 = String(req.body.pdf || '').replace(/^data:[^,]*,/, '');
        const bytes = Buffer.from(b64, 'base64');
        if (!bytes.length) throw new FinanceError(422, 'finance.statement.empty', 'Choose a statement PDF first.');
        if (bytes.length > 6 * 1024 * 1024) throw new FinanceError(413, 'finance.statement.too_large', 'That PDF is over 6 MB.');
        const text = pdfText(bytes);
        if (!text.pages.length) throw new FinanceError(422, 'finance.statement.unreadable', `This PDF could not be read: ${text.reason}. Your bank's CSV, OFX or QFX download works too.`);
        const read = readStatement(text.pages.join('\n'), { today: now().toISOString().slice(0, 10) });
        if (read.problem) throw new FinanceError(422, 'finance.statement.no_rows', `${read.problem} Your bank's CSV, OFX or QFX download works too.`);
        res.send(v.statementPreview({ account, read, name: String(req.body.name || '').slice(0, 120) }));
    }));
    // A receipt photo (v0.12): read on this server by Tesseract from memory, never written, sent or kept; the add form,
    // filled in, for the person to check.
    app.post('/accounts/:id/receipt', pdfForm, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        const account = await store.account(me, req.params.id);
        if (!account) throw new FinanceError(404, 'finance.account.not_found', 'No such account of yours.');
        const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.image || ''));
        if (!m) throw new FinanceError(422, 'finance.receipt.image', 'Choose a photo of the receipt (JPEG, PNG or WebP).');
        const bytes = Buffer.from(m[2], 'base64');
        if (bytes.length > 6 * 1024 * 1024) throw new FinanceError(413, 'finance.receipt.too_large', 'That photo is over 6 MB.');
        let text;
        try { text = await readImage(bytes); } catch (err) {
            if (err instanceof receipts.ReceiptError) throw new FinanceError(422, 'finance.receipt.unreadable', err.message);
            throw err;
        }
        const today = now().toISOString().slice(0, 10);
        res.send(v.receiptPreview({ account, r: receipts.readReceipt(text, { today }), today }));
    }));
    app.post('/accounts/:id/statement/import', pdfForm, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        let rows;
        try { rows = JSON.parse(String(req.body.rows || '[]')); } catch { rows = null; }
        if (!Array.isArray(rows) || !rows.length || rows.length > 2000) throw new FinanceError(422, 'finance.statement.rows', 'Read the PDF again.');
        const take = new Set([].concat(req.body.take || []).map((x) => Number(x)));
        const turn = String(req.body.signs || 'asread');
        const chosen = rows.map((r, i) => ({ r, i })).filter(({ i }) => take.has(i)).map(({ r }) => {
            const cents = Number(r && r.amount_cents);
            if (!Number.isSafeInteger(cents)) throw new FinanceError(422, 'finance.statement.rows', 'Read the PDF again.');
            return { posted_on: String(r.posted_on || ''), payee: String(r.payee || ''), memo: '', category: '',
                amount_cents: turn === 'out' ? -Math.abs(cents) : turn === 'in' ? Math.abs(cents) : cents };
        });
        if (!chosen.length) throw new FinanceError(422, 'finance.statement.none', 'Tick at least one transaction to import.');
        const out = await store.importRows(me, req.params.id, chosen);
        const latest = chosen.map((r) => r.posted_on).sort().pop();
        res.redirect(303, `/accounts/${encodeURIComponent(req.params.id)}?m=${latest.slice(0, 7)}&imported=${out.added},${out.skipped}`);
    }));
    app.post('/accounts/:id/import', form, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        const read = readExport(req.body.csv);
        if (read.problem) throw new FinanceError(422, 'finance.import.unreadable', read.problem);
        const out = await store.importRows(me, req.params.id, read.rows);
        const latest = read.rows.map((r) => r.posted_on).sort().pop();
        res.redirect(303, `/accounts/${encodeURIComponent(req.params.id)}?m=${latest.slice(0, 7)}&imported=${out.added},${out.skipped}`);
    }));
    app.post('/transactions/:id/category', form, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        const t = await store.setCategory(me, req.params.id, req.body.category);
        let ruled = '';
        if (req.body.always === 'yes' && t.payee && t.category !== 'Uncategorized') ruled = `&ruled=${(await store.addRule(me, { match: t.payee, category: t.category })).applied}`;
        res.redirect(303, `/accounts/${encodeURIComponent(t.account_id)}?m=${t.posted_on.slice(0, 7)}${ruled}`);
    }));
    app.get('/month', handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        res.send(v.monthPage({ m: await store.month(me, monthOf(req.query.m)), budgets: await store.budgets(me), o: { said: said(req.query) } }));
    }));
    app.get('/bills', handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        const today = now().toISOString().slice(0, 10);
        res.send(v.billsPage({ found: findRecurring(await store.recent(me), { today }), today }));
    }));
    const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
    const addMonths = (m, by) => { const d = new Date(`${m}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + by); return d.toISOString().slice(0, 7); };
    /** The question asked (all optional): a one-off cost in a month, a monthly change from a month. → the ask, or throws. */
    function readAsk(q, months) {
        const amount = (text, what) => {
            const t = String(text || '').trim();
            if (!t) return 0;
            const c = readAmount(t);
            if (c == null) throw new FinanceError(422, 'finance.ahead.amount', `${what} is not a number.`);
            return Math.abs(c);
        };
        const when = (text, what) => {
            const t = String(text || '').trim();
            if (!t) return null;
            if (!MONTH_RE.test(t)) throw new FinanceError(422, 'finance.ahead.month', `${what} is a month (YYYY-MM).`);
            if (t > months[months.length - 1]) throw new FinanceError(422, 'finance.ahead.month', `${what} is within the next twelve months.`);
            return t < months[0] ? months[0] : t;
        };
        const change = amount(q.change, 'The monthly change');
        return {
            cost_cents: amount(q.cost, 'The cost'), cost_on: when(q.cost_on, 'When it is paid'),
            change_cents: q.dir === 'in' ? change : -change, change_from: when(q.from, 'When the change starts'),
        };
    }
    /** Net worth over the last twelve months and the average month repeated over the next twelve, with the ask. */
    async function aheadFor(me, q = {}) {
        const today = now().toISOString().slice(0, 10), m = today.slice(0, 7);
        const next = Array.from({ length: 12 }, (_, i) => addMonths(m, i + 1));
        const data = await store.ahead(me);
        // The line starts where the data does (an opening balance is "before the first transaction", not a year ago).
        const firstMove = data.moves.reduce((lo, x) => (x.month < lo ? x.month : lo), m);
        const past = Array.from({ length: 12 }, (_, i) => addMonths(m, i - 11)).filter((pm) => pm >= firstMove);
        const recent = [];
        for (const pm of [addMonths(m, -3), addMonths(m, -2), addMonths(m, -1)]) recent.push(await store.month(me, pm));
        const avg = ahead.averageMonth(recent);
        // What can be spent: checking, savings and cash, less what the cards owe (they are paid from it).
        const spendable = data.accounts.reduce((n, a) => n + (['checking', 'savings', 'cash'].includes(a.kind) ? a.balance_cents : a.kind === 'credit' ? Math.min(0, a.balance_cents) : 0), 0);
        let ask = null, error = null;
        try { ask = readAsk(q, next); } catch (err) { if (!(err instanceof FinanceError)) throw err; error = err.message; }
        const asked = Boolean(ask && (ask.cost_cents || ask.change_cents));
        const goalsNeed = (await store.goals(me)).reduce((n, g) => n + (perMonth({ target_cents: g.target_cents, have_cents: g.have_cents, target_on: g.target_on, today }) || 0), 0);
        return {
            net_worth: ahead.history({ accounts: data.accounts, moves: data.moves, months: past }),
            average: avg, spendable_cents: spendable, goals_need_cents: goalsNeed, has_accounts: data.accounts.length > 0,
            asked, ask, error,
            plan: avg.months.length ? ahead.whatIf({ start_cents: spendable, income_cents: avg.income_cents, spending_cents: avg.spending_cents, months: next, ...(asked ? ask : {}) }) : null,
        };
    }
    app.get('/ahead', handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        res.send(v.aheadPage({ ...(await aheadFor(me, req.query)), q: req.query }));
    }));
    app.get('/goals', handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        res.send(v.goalsPage({ goals: await store.goals(me), accounts: await store.accounts(me), today: now().toISOString().slice(0, 10), o: { said: said(req.query) } }));
    }));
    const writer = (fn) => [form, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        await fn(me, req, res);
    })];
    const cents = (text, what) => { const c = readAmount(text); if (c == null) throw new FinanceError(422, 'finance.amount', `${what} is not a number.`); return Math.abs(c); };
    app.post('/goals', ...writer(async (me, req, res) => {
        await store.addGoal(me, { name: req.body.name, target_cents: cents(req.body.target, 'The amount'), target_on: req.body.target_on || null, account_id: req.body.account || null });
        res.redirect(303, '/goals?goal=1');
    }));
    app.post('/goals/:id/saved', ...writer(async (me, req, res) => { await store.setGoalSaved(me, req.params.id, cents(req.body.saved, 'Saved so far')); res.redirect(303, '/goals'); }));
    app.post('/accounts/:id/delete', ...writer(async (me, req, res) => {
        if (req.body.sure !== 'yes') return res.redirect(303, `/accounts/${encodeURIComponent(req.params.id)}?unsure=1`);
        await store.removeAccount(me, req.params.id);
        res.redirect(303, '/?gone=1');
    }));
    app.post('/goals/:id/delete', ...writer(async (me, req, res) => { await store.removeGoal(me, req.params.id); res.redirect(303, '/goals'); }));
    app.post('/accounts/:id/debt', ...writer(async (me, req, res) => {
        const aprText = String(req.body.apr || '').trim(), payText = String(req.body.payment || '').trim();
        const apr = aprText ? Math.round(Number(aprText.replace('%', '')) * 100) : null;
        if (aprText && !Number.isFinite(apr)) throw new FinanceError(422, 'finance.debt.rate', 'The rate is not a number.');
        await store.setDebt(me, req.params.id, { apr_bps: apr, payment_cents: payText ? cents(payText, 'The payment') : null });
        res.redirect(303, '/goals?debt=1');
    }));
    app.get('/rules', handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        res.send(v.rulesPage({ rules: await store.rules(me), o: { said: said(req.query) } }));
    }));
    app.post('/rules/:id/delete', form, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        await store.removeRule(me, req.params.id);
        res.redirect(303, '/rules?removed=1');
    }));
    app.post('/budgets', form, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        const text = String(req.body.amount || '').trim();
        const cents = text ? readAmount(text) : null;
        if (text && cents == null) throw new FinanceError(422, 'finance.budget.amount', 'The budget is not a number.');
        await store.setBudget(me, req.body.category, cents == null ? null : Math.abs(cents));
        const back = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.body.back || '')) ? String(req.body.back) : thisMonth();
        res.redirect(303, `/month?m=${back}&${cents ? 'budgeted' : 'unbudgeted'}=1`);
    }));
    // Bank connections (plan new 28): read-only consent for the connector, off unless one is given (server/connector.js;
    // only an inert fixture so far). Pages only, with the person's own sign-in: never the API, /mcp or a delegated token.
    // Disconnecting works even when connections are off; reading checks the consent again at the write.
    const unavailable = () => new FinanceError(409, 'finance.connection.unavailable', 'Bank connections are not available here. Import your bank\'s download on an account instead.');
    app.get('/connections', handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        res.send(v.connectionsPage({ connector, connections: await store.connections(me), accounts: await store.accounts(me), o: { said: said(req.query) } }));
    }));
    app.post('/connections', ...writer(async (me, req, res) => {
        if (!connector) throw unavailable();
        if (req.body.allow !== 'yes') return res.redirect(303, '/connections?unsure=1');
        await store.connect(me, { provider: connector.id, account_id: req.body.account });
        res.redirect(303, '/connections?connected=1');
    }));
    app.post('/connections/:id/read', ...writer(async (me, req, res) => {
        const c = await store.connection(me, req.params.id);
        if (!c) throw new FinanceError(404, 'finance.connection.not_found', 'No such connection of yours.');
        if (c.revoked_at) throw new FinanceError(409, 'finance.connection.revoked', 'This connection is disconnected: nothing was read.');
        if (!connector || connector.id !== c.provider) throw unavailable();
        let rows;
        try { rows = await connector.read({ today: now().toISOString().slice(0, 10) }); } catch { rows = null; }
        if (!Array.isArray(rows)) throw new FinanceError(502, 'finance.connection.no_answer', 'The bank did not answer. Nothing was read; try again later.');
        const out = await store.addConnectionRows(me, c.id, rows);
        res.redirect(303, `/connections?imported=${out.added},${out.skipped}`);
    }));
    app.post('/connections/:id/disconnect', ...writer(async (me, req, res) => {
        await store.disconnect(me, req.params.id);
        res.redirect(303, '/connections?disconnected=1');
    }));
    app.get('/data', handle(async (req, res) => {
        if (!who(req)) return signIn(req, res);
        res.send(v.dataPage({ o: { said: said(req.query) } }));
    }));
    app.get('/data/export', handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        res.set('Content-Disposition', `attachment; filename="openvibe-finance-${thisMonth()}.json"`);
        res.json(await store.exportAll(me));
    }));
    app.post('/data/delete', form, handle(async (req, res) => {
        const me = who(req);
        if (!me) return signIn(req, res);
        if (!sameOrigin(req)) return res.status(403).send('A change must come from openvibe.finance itself.');
        if (req.body.sure !== 'yes') return res.status(422).send(v.dataPage({ o: { error: 'Tick the box to say you are sure.' } }));
        await store.removeAll(me);
        res.redirect(303, '/data?deleted=1');
    }));

    // ── API (JSON) ──
    const api = express.Router();
    api.use((req, res, next) => { if (!who(req)) return res.status(401).json({ error: 'Sign in first.', code: 'finance.person' }); if (req.method !== 'GET' && !sameOrigin(req)) return res.status(403).json({ error: 'Cross-site writes are refused.', code: 'finance.cross_site' }); next(); });
    api.get('/accounts', handle(async (req, res) => res.json({ accounts: await store.accounts(who(req)) })));
    api.post('/accounts', express.json({ limit: '16kb' }), handle(async (req, res) => res.status(201).json(await store.addAccount(who(req), req.body || {}))));
    api.get('/accounts/:id/transactions', handle(async (req, res) => {
        if (!(await store.account(who(req), req.params.id))) throw new FinanceError(404, 'finance.account.not_found', 'No such account of yours.');
        res.json({ transactions: await store.transactions(who(req), req.params.id, { month: req.query.m ? String(req.query.m) : null }) });
    }));
    api.post('/accounts/:id/transactions', express.json({ limit: '16kb' }), handle(async (req, res) => res.status(201).json(await store.addTransaction(who(req), req.params.id, req.body || {}))));
    api.post('/accounts/:id/import', express.text({ type: ['text/csv', 'text/plain', 'application/x-ofx', 'application/vnd.intu.qfx', 'application/ofx'], limit: '4mb' }), handle(async (req, res) => {
        const read = readExport(typeof req.body === 'string' ? req.body : '');
        if (read.problem) throw new FinanceError(422, 'finance.import.unreadable', read.problem);
        res.status(201).json({ ...(await store.importRows(who(req), req.params.id, read.rows)), unreadable: read.skipped.slice(0, 50) });
    }));
    api.get('/months/:m', handle(async (req, res) => res.json(await store.month(who(req), req.params.m))));
    api.get('/rules', handle(async (req, res) => res.json({ rules: await store.rules(who(req)) })));
    api.get('/budgets', handle(async (req, res) => res.json({ budgets: await store.budgets(who(req)) })));
    api.get('/goals', handle(async (req, res) => res.json({ goals: await store.goals(who(req)) })));
    api.get('/net-worth', handle(async (req, res) => { const a = await aheadFor(who(req)); res.json({ net_worth: a.net_worth }); }));
    api.get('/what-if', handle(async (req, res) => {
        const a = await aheadFor(who(req), req.query);
        if (a.error) throw new FinanceError(422, 'finance.ahead.ask', a.error);
        res.json({ average: a.average, spendable_cents: a.spendable_cents, goals_need_cents: a.goals_need_cents, ask: a.asked ? a.ask : null, plan: a.plan });
    }));
    api.post('/goals', express.json({ limit: '4kb' }), handle(async (req, res) => res.status(201).json(await store.addGoal(who(req), req.body || {}))));
    api.put('/budgets/:category', express.json({ limit: '2kb' }), handle(async (req, res) => {
        const cents = req.body && req.body.monthly_cents;
        res.json({ budget: await store.setBudget(who(req), decodeURIComponent(req.params.category), cents == null ? null : Number(cents)) });
    }));
    api.get('/recurring', handle(async (req, res) => res.json({ recurring: findRecurring(await store.recent(who(req)), { today: now().toISOString().slice(0, 10) }).map(({ key, ...r }) => r) })));
    api.post('/rules', express.json({ limit: '4kb' }), handle(async (req, res) => res.status(201).json(await store.addRule(who(req), req.body || {}))));
    api.delete('/rules/:id', handle(async (req, res) => { await store.removeRule(who(req), req.params.id); res.status(204).end(); }));
    api.get('/export', handle(async (req, res) => res.json(await store.exportAll(who(req)))));
    app.use('/api/v1', api);

    app.use((_req, res) => res.status(404).send(v.page({ title: 'Not here', body: '<h1>Not here</h1><p><a href="/">Your money</a></p>' })));
    app.use((err, _req, res, _next) => { console.error('[finance]', err && err.message); res.status(500).send('Something went wrong on our side.'); });
    return app;
}

module.exports = { createApp };
