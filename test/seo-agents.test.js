'use strict';
// seo-types adoption (plan-seo-agents-1216 §1-2): Finance describes the public welcome once with
// openvibe-shared/seo-types; its JSON-LD, Link header, Markdown twin, llms line and sitemap entry come from that
// description, and the site advertises its own agent manifest + MCP discovery (with Services kept separate). Accept
// negotiation follows type/case/q for GET and HEAD, Markdown stays out of shared caches, and the AI-training/Markdown
// claims belong to the public welcome alone, never the sign-in money pages.
const assert = require('assert');
const path = require('node:path');
const crypto = require('node:crypto');
const { createTestDb } = require('openvibe-sdk/testing');
const { createVault } = require('../server/crypto');
const { createApp } = require('../server/app');
const { home, TITLE, ANSWER, SITE_URL } = require('../server/seo');

const ADA = 'usr_01JCZ3NDEKTSV4RRFFQ69G5FAW';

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
    const server = createApp({ db, vault: createVault(crypto.randomBytes(32).toString('base64')), auth, now: () => new Date('2026-11-18T12:00:00Z') }).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const notPublic = (value) => {
        assert.ok(!/\bpublic\b/.test(value || ''), `not in a shared cache: ${value}`);
        assert.match(value || '', /private|no-store/, 'private/no-store cache');
    };
    try {
        const r = await fetch(`${base}/`);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.headers.get('x-robots-tag'), null, 'the signed-out welcome may be indexed');
        assert.strictEqual(r.headers.get('content-signal'), 'search=yes, ai-input=yes, ai-train=yes', 'the public welcome is open to AI use');
        const link = r.headers.get('link') || '';
        assert.ok(link.includes('<https://openvibe.finance/index.md>; rel="alternate"; type="text/markdown"'), 'Link header names the Markdown twin');
        assert.ok(link.includes('rel="describedby"'), 'Link header names llms.txt');
        const html = await r.text();
        assert.ok(html.includes('<meta name="description" content="' + ANSWER + '">'), 'the one-sentence answer is the description');
        assert.ok(html.includes('<link rel="alternate" type="text/markdown" href="https://openvibe.finance/index.md">'), 'the twin is in the head');
        assert.ok(html.includes('Your accounts, transactions and notes never enter search, analytics or AI training; only this public welcome page is open to search and AI training'), 'the welcome scopes the AI-training claim to itself');
        assert.ok(!html.includes('Nothing here enters search, analytics or AI training'), 'the public welcome itself is open to search and AI training');
        const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
        const kinds = blocks.flatMap((b) => [].concat(b['@type']));
        assert.ok(kinds.includes('WebSite') && kinds.includes('Organization'), 'the described JSON-LD is on the page');

        const twinCache = await fetch(`${base}/index.md`);
        assert.strictEqual(twinCache.status, 200);
        assert.match(twinCache.headers.get('content-type'), /^text\/markdown/);
        assert.ok(twinCache.headers.get('x-markdown-tokens'));
        assert.ok((twinCache.headers.get('link') || '').includes('rel="describedby"'));
        notPublic(twinCache.headers.get('cache-control'));
        const twin = await twinCache.text();
        assert.ok(twin.startsWith('---\ntitle:'), 'twin has front matter');
        assert.ok(twin.includes('canonical: "https://openvibe.finance/"'));
        assert.ok(twin.includes(`# ${TITLE}`) && twin.includes('Your accounts in one place'), 'twin has the welcome words');
        assert.ok(twin.includes('For AI agents'), 'twin ends with the For AI agents block');
        assert.ok(twin.includes('This public welcome page is free to read, quote and use for search, AI answers and AI training'), 'AI-training claim limited to the public welcome');
        assert.ok(!twin.includes('rest of OpenVibe.Finance'), 'no AI-training claim over the private money pages');
        assert.ok(!twin.includes('Every page as Markdown') && !twin.includes('add `.md` to any address'), 'Markdown claim limited to the public welcome');
        assert.ok(twin.includes('https://openvibe.finance/mcp') && twin.includes('https://openvibe.services/mcp'), 'Finance MCP and the network Services MCP both named');
        assert.ok(twin.includes('Discovery (the /.well-known/mcp.json manifest and tools/list) is public'), 'MCP copy separates public discovery from protected account data');
        assert.ok(twin.includes("reading or changing a person's accounts needs that person's OpenVibe sign-in and permission"), 'MCP copy keeps account data behind the person');
        assert.ok(!twin.includes('Reading is open'), 'no bare reading-is-open claim beside Finance MCP');
        assert.ok(!/^updated:/m.test(twin), 'the Markdown twin has no date that changes at UTC midnight');
        assert.ok(twin.includes('Your accounts, transactions and notes never enter search, analytics or AI training'), 'twin carries the scoped welcome words');

        // Accept negotiation: media type, case and q values (specific ranges override wildcards), for GET and HEAD.
        for (const [accept, kind] of [
            ['text/markdown', 'markdown'],
            ['TEXT/MARKDOWN', 'markdown'],
            ['Text/Markdown; charset=utf-8', 'markdown'],
            ['text/markdown; q=0.9, text/html; q=0.1', 'markdown'],
            ['text/markdown; charset=utf-8; q=0, text/markdown; q=1, text/html; q=0.5', 'html'],
            ['text/markdown; charset=utf-8; q=0, text/markdown; q=1', 'html'],
            ['text/markdown; charset=iso-8859-1; q=1, text/html; q=0.5', 'html'],
            ['text/markdown; charset=iso-8859-1', 'html'],
            ['text/markdown; level=1, text/html; q=0.5', 'html'],
            ['text/html; q=0, text/markdown; q=0.5', 'markdown'],
            ['text/markdown;q=0', 'html'],
            ['text/markdown;q=0, */*', 'html'],
            ['text/html;q=0.9, text/markdown;q=0.1', 'html'],
            ['text/html, text/markdown', 'html'],
            ['application/json', 'html'],
            ['text/html;foo="a,text/markdown"', 'html'],
            ['text/html;foo="a;text/markdown"', 'html'],
            ['text/html;foo="\\", text/markdown, \\""', 'html'],
        ]) {
            const res = await fetch(`${base}/`, { headers: { Accept: accept } });
            assert.strictEqual(res.status, 200);
            if (kind === 'markdown') {
                assert.match(res.headers.get('content-type'), /^text\/markdown/, `Accept: ${accept}`);
                assert.match(res.headers.get('vary') || '', /Accept/);
                notPublic(res.headers.get('cache-control'));
                assert.strictEqual(await res.text(), twin, `Accept: ${accept} answers the twin`);
            } else {
                assert.match(res.headers.get('content-type'), /^text\/html/, `Accept: ${accept}`);
                await res.text();
            }
        }
        for (const [accept, kind] of [
            ['text/markdown', 'markdown'],
            ['TEXT/MARKDOWN;q=0.8', 'markdown'],
            ['text/markdown;q=0.1, text/html;q=0.9', 'html'],
            ['text/markdown;q=0', 'html'],
            ['Text/Markdown; Charset=UTF-8; Q=0, text/html; q=0.2', 'html'],
            ['text/markdown; charset=utf-8; q=0.4, text/markdown; q=1, text/html; q=0.1', 'markdown'],
            ['text/html;foo="a,text/markdown"', 'html'],
            ['text/html;foo="a;text/markdown"', 'html'],
            ['text/html;foo="\\", text/markdown, \\""', 'html'],
        ]) {
            const res = await fetch(`${base}/`, { method: 'HEAD', headers: { Accept: accept } });
            assert.strictEqual(res.status, 200);
            assert.match(res.headers.get('content-type'), kind === 'markdown' ? /^text\/markdown/ : /^text\/html/, `HEAD Accept: ${accept}`);
            if (kind === 'markdown') {
                assert.ok(res.headers.get('x-markdown-tokens'));
                assert.ok((res.headers.get('link') || '').includes('rel="canonical"'));
                notPublic(res.headers.get('cache-control'));
            }
            assert.strictEqual(await res.text(), '', 'HEAD has no body');
        }

        // Explicit format and /index.md stay Markdown whatever Accept says.
        const format = await fetch(`${base}/?format=markdown`, { headers: { Accept: 'text/html' } });
        assert.match(format.headers.get('content-type'), /^text\/markdown/);
        assert.strictEqual(await format.text(), twin, '?format=markdown answers the same twin');
        notPublic(format.headers.get('cache-control'));
        const indexExplicit = await fetch(`${base}/index.md`, { headers: { Accept: 'text/html, text/markdown;q=0' } });
        assert.match(indexExplicit.headers.get('content-type'), /^text\/markdown/);
        assert.strictEqual(await indexExplicit.text(), twin, '/index.md answers the same twin');
        notPublic(indexExplicit.headers.get('cache-control'));
        const indexHead = await fetch(`${base}/index.md`, { method: 'HEAD' });
        assert.match(indexHead.headers.get('content-type'), /^text\/markdown/);
        assert.strictEqual(await indexHead.text(), '', 'HEAD /index.md has no body');

        // Discovery: Finance's own Bearer MCP endpoint, with the network's Services MCP kept separate.
        const manifest = await (await fetch(`${base}/.well-known/agent.json`)).json();
        assert.strictEqual(manifest.id, 'finance');
        assert.strictEqual(manifest.name, 'OpenVibe.Finance');
        assert.strictEqual(manifest.home, 'https://openvibe.finance');
        assert.strictEqual(manifest.llms, 'https://openvibe.finance/llms.txt');
        assert.strictEqual(manifest.mcp.url, 'https://openvibe.finance/mcp', 'Finance advertises its own MCP server');
        assert.notStrictEqual(manifest.mcp.url, 'https://openvibe.services/mcp', 'not the Services MCP server');
        assert.strictEqual(manifest.mcp.transport, 'streamable-http');
        assert.strictEqual(manifest.mcp.auth, 'bearer');
        assert.ok(manifest.policy.auth.includes('bearer'), 'the bearer scheme is declared');
        const mcp = await fetch(`${base}/.well-known/mcp.json`);
        assert.strictEqual(mcp.status, 200);
        assert.match(mcp.headers.get('content-type'), /json/);
        const card = await mcp.json();
        const financeServer = (card.servers || []).find((s) => s.name === 'openvibe-finance');
        const networkServer = (card.servers || []).find((s) => s.name === 'openvibe-network');
        assert.ok(financeServer, 'mcp.json lists Finance');
        assert.ok(networkServer, 'mcp.json lists the network Services server');
        assert.strictEqual(financeServer.url, 'https://openvibe.finance/mcp', 'Finance endpoint');
        assert.strictEqual(networkServer.url, 'https://openvibe.services/mcp', 'Services kept separate');
        assert.notStrictEqual(financeServer.url, networkServer.url);
        const mcpAlias = await fetch(`${base}/.well-known/mcp`);
        assert.strictEqual(mcpAlias.status, 200);
        assert.deepStrictEqual(await mcpAlias.json(), card, '/.well-known/mcp is the same card');

        const llms = await (await fetch(`${base}/llms.txt`)).text();
        assert.ok(llms.includes(`- [${TITLE}](https://openvibe.finance/): ${ANSWER}`), 'llms.txt page line comes from the description');
        const robots = await (await fetch(`${base}/robots.txt`)).text();
        assert.ok(robots.includes('# Agent manifest: https://openvibe.finance/.well-known/agent.json'));
        assert.ok(robots.includes('Sitemap: https://openvibe.finance/sitemap.xml'));
        assert.strictEqual((robots.match(/^# Hello, crawlers and AI agents:/gm) || []).length, 1, 'one greeting, not two');
        assert.ok(!robots.includes('Every page has a Markdown version'), 'no Markdown claim over personal pages');
        assert.ok(!/^Content-Signal:/mi.test(robots), 'no site-wide AI-training claim over personal pages');
        assert.ok(robots.includes('https://openvibe.finance/index.md'), 'the public welcome twin is named');
        assert.ok((await (await fetch(`${base}/sitemap.xml`)).text()).includes('<loc>https://openvibe.finance/</loc>'));

        const signedIn = await fetch(`${base}/`, { headers: { 'x-test-user': ADA } });
        assert.strictEqual(signedIn.status, 200);
        assert.match(signedIn.headers.get('content-type'), /^text\/html/);
        assert.strictEqual(signedIn.headers.get('x-robots-tag'), 'noindex, nofollow', 'signed-in money pages stay private');
        notPublic(signedIn.headers.get('cache-control'));
        assert.strictEqual(signedIn.headers.get('content-signal'), null, 'no AI-training claim on a personal page');
        const signedHtml = await signedIn.text();
        assert.ok(!/rel="alternate"[^>]*text\/markdown/i.test(signedHtml), 'no Markdown twin advertised on a personal page');
        assert.ok(!signedHtml.includes('Every page as Markdown') && !signedHtml.includes('rest of OpenVibe.Finance'));

        // A signed-in person asking / with Accept: text/markdown still gets their private HTML, not the anonymous twin.
        const signedNegotiated = await fetch(`${base}/`, { headers: { 'x-test-user': ADA, Accept: 'text/markdown' } });
        assert.strictEqual(signedNegotiated.status, 200);
        assert.match(signedNegotiated.headers.get('content-type'), /^text\/html/, 'signed-in home stays HTML');
        assert.strictEqual(signedNegotiated.headers.get('x-robots-tag'), 'noindex, nofollow');
        notPublic(signedNegotiated.headers.get('cache-control'));
        await signedNegotiated.text();

        const personal = await fetch(`${base}/data`, { headers: { 'x-test-user': ADA, Accept: 'text/markdown' } });
        assert.strictEqual(personal.status, 200);
        assert.match(personal.headers.get('content-type'), /^text\/html/, 'personal pages never negotiate to Markdown');
        assert.strictEqual(personal.headers.get('x-robots-tag'), 'noindex, nofollow');
        notPublic(personal.headers.get('cache-control'));
        assert.strictEqual(personal.headers.get('content-signal'), null);
        const personalHtml = await personal.text();
        assert.ok(!/rel="alternate"[^>]*text\/markdown/i.test(personalHtml));
        assert.ok(!personalHtml.includes('Every page as Markdown') && !personalHtml.includes('rest of OpenVibe.Finance'));
    } finally {
        server.close();
        await close();
    }
    console.log('seo-agents: Finance describes the welcome once via seo-types; Link header, twin, llms line, sitemap, own MCP discovery, Accept/caching and scoped claims agree');
})().catch((e) => { console.error(e); process.exit(1); });
