'use strict';
const assert = require('assert');
const html = require('../server/views').welcome();
const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
const types = blocks.flatMap((b) => [].concat(b['@type']));
assert(types.includes('WebSite'), 'WebSite JSON-LD');
assert(types.includes('Organization'), 'Organization JSON-LD');
assert.strictEqual(blocks.find((b) => b['@type'] === 'WebSite').name, 'OpenVibe.Finance');
console.log('seo: finance home WebSite and Organization JSON-LD: passed');
