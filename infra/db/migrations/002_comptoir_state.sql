-- Durable, transactionally serialized state for the current comptoir MVP.
-- The current domain logic mutates a Book aggregate; one locked row prevents lost updates
-- when multiple app replicas handle requests. Normalize this aggregate before scaling write volume.
CREATE TABLE comptoir_state (
  id smallint PRIMARY KEY CHECK (id = 1),
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO comptoir_state (id, state)
VALUES (
  1,
  '{"accounts":[],"sessions":[],"book":{"players":[],"venues":[],"tables":[],"txs":[],"loyalty":[],"shifts":[],"tournaments":[],"matches":[],"scores":[]}}'::jsonb
);

GRANT SELECT, UPDATE ON comptoir_state TO cuesync_app;
