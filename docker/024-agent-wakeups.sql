CREATE TABLE IF NOT EXISTS agent_wakeups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL UNIQUE REFERENCES agent_messages(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'in_progress', 'waiting_children', 'completed', 'failed')),
  phase TEXT NOT NULL DEFAULT 'initial'
    CHECK (phase IN ('initial', 'review')),
  response TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_agent_wakeups_queue
  ON agent_wakeups(status, created_at);

ALTER TABLE agent_tasks
  ADD COLUMN IF NOT EXISTS wake_id UUID REFERENCES agent_wakeups(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_agent_tasks_wake ON agent_tasks(wake_id);

-- How family mail ends by itself (server/agent-wakeups/threadGuards.js).
-- needs_reply: does this message want an answer (NULL on rows from before).
-- exchange_root / exchange_turn: every message sent during a wake belongs to
-- the exchange of the message that caused the wake; the turn counts the wakes
-- before it. The root is NULL on the message that starts an exchange.
-- wake_held: why a stored message woke nobody (a threadGuards.js reason such
-- as exchange_cap), NULL when it woke its recipient or was never going to.
ALTER TABLE agent_messages
  ADD COLUMN IF NOT EXISTS needs_reply BOOLEAN,
  ADD COLUMN IF NOT EXISTS exchange_root UUID,
  ADD COLUMN IF NOT EXISTS exchange_turn INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wake_held TEXT;

CREATE INDEX IF NOT EXISTS idx_agent_messages_exchange
  ON agent_messages(exchange_root, exchange_turn) WHERE exchange_root IS NOT NULL;
