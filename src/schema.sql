CREATE TABLE IF NOT EXISTS entities (
  id text PRIMARY KEY,
  label text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('hardware','service','agent'))
);
CREATE TABLE IF NOT EXISTS current_snapshots (
  entity_id text PRIMARY KEY REFERENCES entities(id),
  observed_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id uuid PRIMARY KEY,
  entity_id text NOT NULL REFERENCES entities(id),
  observed_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS metric_samples (
  entity_id text NOT NULL REFERENCES entities(id),
  observed_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY(entity_id, observed_at)
);
CREATE INDEX IF NOT EXISTS events_time ON events(observed_at DESC);
CREATE INDEX IF NOT EXISTS samples_time ON metric_samples(observed_at);

-- v0.2 migration: preserve all v0.1 rows and broaden the entity kind constraint.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = 'entities'::regclass AND conname = 'entities_kind_check'
      AND pg_get_constraintdef(oid) NOT LIKE '%agent%') THEN
    ALTER TABLE entities DROP CONSTRAINT entities_kind_check;
    ALTER TABLE entities ADD CONSTRAINT entities_kind_check CHECK (kind IN ('hardware','service','agent'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS events_entity_time ON events(entity_id, observed_at DESC);
