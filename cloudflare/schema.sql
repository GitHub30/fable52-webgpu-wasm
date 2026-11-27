CREATE TABLE IF NOT EXISTS runs (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  entities         INTEGER NOT NULL,
  user_agent       TEXT,
  model            TEXT,     -- device model (UA client hints; Chromium on Android etc.)
  platform         TEXT,     -- OS
  platform_version TEXT,
  architecture     TEXT,     -- CPU architecture + bitness
  mobile           INTEGER,
  browser          TEXT,     -- brand + full version
  gpu_vendor       TEXT,
  gpu_architecture TEXT,
  gpu_device       TEXT,
  gpu_description  TEXT,
  cores            INTEGER,
  memory_gb        REAL,
  screen           TEXT,     -- "width x height @ devicePixelRatio"
  language         TEXT,
  country          TEXT,     -- from Cloudflare edge, no IP address is stored
  offscreen        INTEGER,
  checksums_match  INTEGER
);
CREATE TABLE IF NOT EXISTS results (
  run_id          INTEGER NOT NULL REFERENCES runs(id),
  engine          TEXT NOT NULL,
  update_ms       REAL,
  render_ms       REAL,
  total_ms        REAL,
  best_ms         REAL,
  pipeline_fps    REAL,
  pipeline_cpu_ms REAL,
  visible         REAL,
  wasm_bytes      INTEGER,
  checksum        TEXT,
  PRIMARY KEY (run_id, engine)
);
CREATE INDEX IF NOT EXISTS results_engine ON results(engine);
