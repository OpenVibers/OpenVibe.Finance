'use strict';
/**
 * One description of Finance's public welcome page for people, search engines and AI agents (plan-seo-agents-1216 §1):
 * openvibe-shared/seo-types.describe produces the JSON-LD, the Link header naming the Markdown twin and llms.txt, the
 * llms.txt line and the sitemap entry, so the page never hand-writes any of them. Private money pages are not
 * described here: they are noindex and have no twin.
 */
const { describe } = require('openvibe-shared/seo-types');

const SITE_URL = 'https://openvibe.finance';
const TITLE = 'Your money, your rules, your data';
const ANSWER = 'Your money, your rules, your data: accounts, imports and a monthly picture, private to you.';
const SITE = { id: 'finance', name: 'OpenVibe.Finance', url: SITE_URL };

let cached = null;
function home() {
    if (!cached) {
        cached = describe({
            type: 'home', site: SITE, path: '/', title: TITLE, answer: ANSWER,
            robots: 'index, follow', actions: [],
        });
    }
    return cached;
}

module.exports = { home, SITE_URL, TITLE, ANSWER };
