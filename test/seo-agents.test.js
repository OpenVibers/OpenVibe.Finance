'use strict';
// seo-types adoption (plan-seo-agents-1216 §1-2): Finance describes the public welcome once with
// openvibe-shared/seo-types; its JSON-LD, Link header, Markdown twin, llms line and sitemap entry come from that
// description, and the site advertises its agent manifest + MCP discovery. Private money pages stay signed-in,
// noindex and without a twin.
const assert = require('assert');
const path = require('node:path');
const crypto = require('node:crypto');
const { createTestDb } = require('openvibe-sdk/testing');
const { createVault } = require('../server/crypto');
const { createApp } = require('../server/app');
const { home, TITLE, ANSWER, SITE_URL } = require('../server/seo');

(async () => {
    const page = home();
    assert.deepStrictEqual(page.problems, [], 'the welcome passes every seo-types rule');
    assert.strictEqual(page.title, TITLE);
    assert.strictEqual(page.url, `${SITE_URL}/`);
    const types = page.jsonLd.flatMap((b) => [].concat(b['@type']));
    assert.ok(types.includes('WebSite') && types.includes('Organization'), 'WebSite and Organization JSON-LD');
    assert.strictEqual(page.jsonLd.find((b) => b['@type'] === 'WebSite').name, 'OpenVibe.Finance');
    assert.ok(page.linkHeader.includes('rel="alternate"') && page.linkHeader.includes('text/markdown') && page.linkHeader.includes('rel="describedby"'));
    assert.strictEqual(page.llms.url, `${SITE_URL}/`);

    const { db, close } = await createTestDb({ migrations: path.join(__dirname, '..', 'migrations'), store: process.env.FINANCE_TEST_STORE || 'pglite', service: 'finance' });
    const auth = { router: (express) => express.Router(), optionalAuth: () => (req, _res, next) => { const u = req.get('x-test-user'); if (u) req.user = { subject_id: u }; next(); } };
    const server = createApp({ db, vault: createVault(crypto.randomBytes(32).toString('base64')), auth }).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const r = await fetch(`${base}/`);
        assert.strictEqual(r.status, 200);
        const link = r.headers.get('link') || '';
        assert.ok(link.includes('<https://openvibe.finance/index.md>; rel="alternate"; type="text/markdown"'), 'Link header names the Markdown twin');
        assert.ok(link.includes('rel="describedby"'), 'Link header names llms.txt');
        const html = await r.text();
        assert.ok(html.includes('<meta name="description" content="' + ANSWER + '">'), 'the one-sentence answer is the description');
        assert.ok(html.includes('<link rel="alternate" type="text/markdown" href="https://openvibe.finance/index.md">'), 'the twin is in the head');
        const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
        const kinds = blocks.flatMap((b) => [].concat(b['@type']));
        assert.ok(kinds.includes('WebSite') && kinds.includes('Organization'), 'the described JSON-LD is on the page');

        const twinCache = await fetch(`${base}/index.md`);
        assert.strictEqual(twinCache.status, 200);
        assert.match(twinCache.headers.get('content-type'), /^text\/markdown/);
        assert.ok(twinCache.headers.get('x-markdown-tokens'));
        assert.ok((twinCache.headers.get('link') || '').includes('rel="describedby"'));
        const twin = await twinCache.text();
        assert.ok(twin.startsWith('---\ntitle:'), 'twin has front matter');
        assert.ok(twin.includes('canonical: "https://openvibe.finance/"'));
        assert.ok(twin.includes(`# ${TITLE}`) && twin.includes('Your accounts in one place'), 'twin has the welcome words');
        assert.ok(twin.includes('For AI agents'), 'twin ends with the For AI agents block');

        const negotiated = await fetch(`${base}/`, { headers: { Accept: 'text/markdown' } });
        assert.strictEqual(negotiated.status, 200);
        assert.match(negotiated.headers.get('content-type'), /^text\/markdown/);
        assert.match(negotiated.headers.get('vary') || '', /Accept/);
        assert.strictEqual(await negotiated.text(), twin, 'Accept: text/markdown answers the same twin');
        const format = await fetch(`${base}/?format=markdown`);
        assert.match(format.headers.get('content-type'), /^text\/markdown/);
        assert.strictEqual(await format.text(), twin, '?format=markdown answers the same twin');

        const manifest = await (await fetch(`${base}/.well-known/agent.json`)).json();
        assert.strictEqual(manifest.id, 'finance');
        assert.strictEqual(manifest.name, 'OpenVibe.Finance');
        assert.strictEqual(manifest.home, 'https://openvibe.finance');
        assert.strictEqual(manifest.llms, 'https://openvibe.finance/llms.txt');
        const mcp = await fetch(`${base}/.well-known/mcp.json`);
        assert.strictEqual(mcp.status, 200);
        assert.match(mcp.headers.get('content-type'), /json/);

        const llms = await (await fetch(`${base}/llms.txt`)).text();
        assert.ok(llms.includes(`- [${TITLE}](https://openvibe.finance/): ${ANSWER}`), 'llms.txt page line comes from the description');
        const robots = await (await fetch(`${base}/robots.txt`)).text();
        assert.ok(robots.includes('# Agent manifest: https://openvibe.finance/.well-known/agent.json'));
        assert.ok(robots.includes('Sitemap: https://openvibe.finance/sitemap.xml'));
        assert.ok((await (await fetch(`${base}/sitemap.xml`)).text()).includes('<loc>https://openvibe.finance/</loc>'));

        const signedIn = await fetch(`${base}/`, { headers: { 'x-test-user': 'usr_01JCZ3NDEKTSV4RRFFQ69G5FAW' } });
        assert.strictEqual(signedIn.status, 200);
        assert.match(signedIn.headers.get('content-type'), /^text\/html/);
        assert.strictEqual(signedIn.headers.get('x-robots-tag'), 'noindex, nofollow', 'signed-in money pages stay private');
    } finally {
        server.close();
        await close();
    }
    console.log('seo-agents: Finance describes the welcome once via seo-types; Link header, twin, llms line, sitemap and agent discovery agree');
})().catch((e) => { console.error(e); process.exit(1); });
