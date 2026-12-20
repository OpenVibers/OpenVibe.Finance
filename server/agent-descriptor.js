'use strict';
// What openvibe.finance tells an agent about itself (openvibe-shared/agent-layer): /.well-known/agent.json and
// /.well-known/mcp.json. Finance has no dedicated MCP server and advertises the OpenVibe network's; the money pages
// themselves stay signed in and noindex.
module.exports = {
    id: 'finance',
    name: 'OpenVibe.Finance',
    purpose: 'Your money, your rules, your data: accounts, imports and a monthly picture, private to you.',
    home: 'https://openvibe.finance',
    site: 'openvibe.finance',
    mcp: { transport: 'streamable-http', url: 'https://openvibe.services/mcp' },
    policy: {
        auth: ['none', 'Network OIDC'],
        rateLimit: 'none on the public welcome; accounts and API need the person\'s own sign-in',
    },
};
