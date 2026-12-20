'use strict';
// What openvibe.finance tells an agent about itself (openvibe-shared/agent-layer): /.well-known/agent.json and
// /.well-known/mcp.json. Finance has its own Bearer MCP server at POST https://openvibe.finance/mcp (11 tools); the
// OpenVibe network's Services server stays separate in mcp.json. The money pages themselves stay signed in and noindex.
module.exports = {
    id: 'finance',
    name: 'OpenVibe.Finance',
    purpose: 'Your money, your rules, your data: accounts, imports and a monthly picture, private to you.',
    home: 'https://openvibe.finance',
    site: 'openvibe.finance',
    mcp: { transport: 'streamable-http', url: 'https://openvibe.finance/mcp', auth: 'bearer' },
    policy: {
        auth: ['none', 'Network OIDC', 'bearer'],
        rateLimit: 'none on the public welcome; accounts and API need the person\'s own sign-in',
    },
};
