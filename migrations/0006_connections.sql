-- phase: expand
-- A bank connection (plan new 28): a person's read-only consent for one connector to add one account's transactions.
--   * Read only, by construction: scope is 'read' and nothing else. No connector pays, transfers or moves money, and a
--     connection never shares anyone's history with anyone.
--   * Only inert fixtures for now (server/connector.js): no real provider, no tokens, nothing stored about a bank.
--   * Disconnecting keeps the row with revoked_at (the person sees when); nothing is read after it. One open
--     connection per connector and account.
CREATE TABLE finance_connections (
    id text COLLATE "C" PRIMARY KEY,
    owner text COLLATE "C" NOT NULL,
    provider text COLLATE "C" NOT NULL,
    account_id text COLLATE "C" NOT NULL REFERENCES finance_accounts (id) ON DELETE CASCADE,
    scope text COLLATE "C" NOT NULL DEFAULT 'read' CHECK (scope = 'read'),
    granted_at timestamptz NOT NULL DEFAULT now(),
    last_read_at timestamptz,
    revoked_at timestamptz
);
CREATE INDEX finance_connections_owner ON finance_connections (owner, granted_at);
CREATE UNIQUE INDEX finance_connections_open ON finance_connections (owner, provider, account_id) WHERE revoked_at IS NULL;
