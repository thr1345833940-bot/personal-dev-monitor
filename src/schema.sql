CREATE TABLE IF NOT EXISTS entities (
  id text PRIMARY KEY,
  label text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('hardware','service'))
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
