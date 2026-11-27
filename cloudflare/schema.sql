CREATE TABLE IF NOT EXISTS runs (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  app_version        TEXT,
  page_url           TEXT,
  entities           INTEGER NOT NULL,
  user_agent         TEXT,
  model              TEXT,     -- device model (UA client hints; Chromium on Android etc.)
  platform           TEXT,     -- OS
  platform_version   TEXT,
  architecture       TEXT,     -- CPU architecture + bitness
  mobile             INTEGER,
  browser            TEXT,     -- brand + full version
  gpu_vendor         TEXT,     -- WebGPU adapter info
  gpu_architecture   TEXT,
  gpu_device         TEXT,
  gpu_description    TEXT,
  gpu_fallback       INTEGER,  -- software adapter
  webgl_renderer     TEXT,     -- unmasked WebGL renderer (usually the most readable GPU name)
  webgl_vendor       TEXT,
  cores              INTEGER,
  memory_gb          REAL,
  max_touch_points   INTEGER,
  screen_width       INTEGER,
  screen_height      INTEGER,
  viewport_width     INTEGER,  -- canvas pixels actually rendered during the run
  viewport_height    INTEGER,
  dpr                REAL,
  orientation        TEXT,
  fullscreen         INTEGER,
  orientation_locked INTEGER,
  offscreen          INTEGER,
  wasm_simd          INTEGER,
  language           TEXT,
  timezone           TEXT,
  country            TEXT,     -- from the Cloudflare edge; no IP address is stored
  colo               TEXT,
  checksums_match    INTEGER,
  device_json        TEXT      -- everything the client reported, verbatim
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
  instantiate_ms  REAL,
  visible         REAL,
  wasm_bytes      INTEGER,
  checksum        TEXT,
  PRIMARY KEY (run_id, engine)
);
CREATE INDEX IF NOT EXISTS results_engine ON results(engine);
