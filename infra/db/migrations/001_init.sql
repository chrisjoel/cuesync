-- 001_init.sql - core schema with multi-tenancy enforced by PostgreSQL itself (Row-Level Security).
-- Walk-through: docs/06-data-and-multitenancy.md
-- NOTE: written for PostgreSQL 16 + PostGIS. The roles, constraints and RLS policies are exercised by
-- infra/db/test/rls.test.ts on a real Postgres engine (PGlite). PostGIS itself (geography/ST_DWithin) is NOT
-- covered by that test: try it on a real PostGIS instance (see docs/06-data-and-multitenancy.md).

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto; -- gen_random_uuid()

-- The application connects as this role. It is NOT the table owner and NOT a superuser,
-- so Row-Level Security cannot be bypassed by the app.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'cuesync_app') THEN
    CREATE ROLE cuesync_app LOGIN;
  END IF;
END $$;

CREATE TABLE tenants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE venues (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  name       text NOT NULL,
  location   geography(Point, 4326) NOT NULL,
  table_count int NOT NULL CHECK (table_count > 0),
  amenities  text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX venues_location_gix ON venues USING gist (location); -- makes ST_DWithin fast

CREATE TABLE tickets (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  venue_id   uuid NOT NULL REFERENCES venues(id),
  player_id  uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('time', 'frames')),
  purchased  int  NOT NULL CHECK (purchased > 0),
  consumed   int  NOT NULL DEFAULT 0 CHECK (consumed >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (consumed <= purchased) -- the database refuses to over-consume a ticket, whatever the app does
);

CREATE TABLE queue_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  venue_id    uuid NOT NULL REFERENCES venues(id),
  player_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL REFERENCES tickets(id),
  status      text NOT NULL CHECK (status IN ('waiting','notified','playing','done','expired')),
  priority    int  NOT NULL DEFAULT 0,
  joined_at   timestamptz NOT NULL DEFAULT now(),
  notified_at timestamptz,
  started_at  timestamptz,
  table_id    text
);
CREATE INDEX queue_entries_order_idx ON queue_entries (venue_id, status, priority DESC, joined_at);

-- Idempotency: one row per mutation ever applied. Written in the SAME transaction as the change.
CREATE TABLE processed_mutations (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  id         uuid NOT NULL,
  result     jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE matches (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  venue_id   uuid NOT NULL REFERENCES venues(id),
  player_a   uuid NOT NULL,
  player_b   uuid NOT NULL,
  winner_id  uuid NOT NULL,
  played_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (winner_id IN (player_a, player_b))
);

CREATE TABLE ratings (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  player_id uuid NOT NULL,
  rating    numeric(7,2) NOT NULL DEFAULT 1500,
  games     int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, player_id)
);

-- ---- Row-Level Security: a query can only ever see rows of the tenant set for its transaction ----
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['venues','tickets','queue_entries','processed_mutations','matches','ratings']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'')::uuid) WITH CHECK (tenant_id = current_setting(''app.tenant_id'')::uuid)',
      t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO cuesync_app', t);
  END LOOP;
END $$;

-- Usage from the application, per request:
--   BEGIN;
--   SELECT set_config('app.tenant_id', '<tenant uuid from the verified JWT>', true);  -- true = this transaction only
--   ... queries ...
--   COMMIT;
-- If app.tenant_id is not set, current_setting() raises an error: "forgot to set tenant" fails closed.
