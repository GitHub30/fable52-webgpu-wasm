// Cloudflare Worker that stores benchmark runs in D1. No libraries.
//   GET  /                    endpoint list
//   GET  /api/health          run count
//   POST /api/runs            save one run (called automatically by the page)
//   GET  /api/runs?limit=50   most recent runs with their per-engine results
//   GET  /api/runs/:id        one run including the full device JSON
//   GET  /api/summary         per-engine averages over all runs
const ALLOWED_ORIGINS = [/^https:\/\/github30\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
const ENGINES = ['rust', 'c', 'cpp', 'asm', 'machine', 'gen'];
const MAX_BODY = 32 * 1024;

const str = (v, max = 200) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const num = (v, lo = 0, hi = 1e9) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const int = (v, lo, hi) => { const n = num(v, lo, hi); return n === null ? null : Math.round(n); };
const flag = (v) => (typeof v === 'boolean' ? +v : null);

function cors(request) {
  const origin = request.headers.get('origin') ?? '';
  const headers = { vary: 'origin' };
  if (ALLOWED_ORIGINS.some((re) => re.test(origin))) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-methods'] = 'GET, POST, OPTIONS';
    headers['access-control-allow-headers'] = 'content-type';
    headers['access-control-max-age'] = '86400';
  }
  return headers;
}

const json = (request, body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...cors(request) } });

// INSERT built from an object so columns and values cannot get out of step.
const insert = (env, table, row, returning = '') => {
  const cols = Object.keys(row);
  return env.DB.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) ${returning}`)
    .bind(...cols.map((c) => row[c]));
};

async function saveRun(request, env) {
  const origin = request.headers.get('origin') ?? '';
  if (!ALLOWED_ORIGINS.some((re) => re.test(origin))) return json(request, { error: 'origin not allowed' }, 403);
  const text = await request.text();
  if (text.length > MAX_BODY) return json(request, { error: 'body too large' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json(request, { error: 'invalid JSON' }, 400); }

  const entities = int(body?.n, 1, 200000);
  const rows = Array.isArray(body?.rows) ? body.rows.filter((r) => ENGINES.includes(r?.id) && num(r.total, 0, 1e6) !== null) : [];
  if (entities === null || rows.length === 0 || new Set(rows.map((r) => r.id)).size !== rows.length) {
    return json(request, { error: 'invalid run' }, 400);
  }

  const d = body.device && typeof body.device === 'object' ? body.device : {};
  const run = await insert(env, 'runs', {
    app_version: str(body.appVersion, 20),
    page_url: str(d.pageUrl, 300),
    entities,
    user_agent: str(request.headers.get('user-agent'), 400),
    model: str(d.model), platform: str(d.platform), platform_version: str(d.platformVersion),
    architecture: str(d.architecture), mobile: flag(d.mobile), browser: str(d.browser),
    gpu_vendor: str(d.gpuVendor), gpu_architecture: str(d.gpuArchitecture), gpu_device: str(d.gpuDevice),
    gpu_description: str(d.gpuDescription), gpu_fallback: flag(d.gpuFallback),
    webgl_renderer: str(d.webglRenderer, 300), webgl_vendor: str(d.webglVendor),
    cores: int(d.cores, 1, 4096), memory_gb: num(d.memoryGb, 0, 4096), max_touch_points: int(d.maxTouchPoints, 0, 256),
    screen_width: int(d.screenWidth, 1, 1e5), screen_height: int(d.screenHeight, 1, 1e5),
    viewport_width: int(d.viewportWidth, 1, 1e5), viewport_height: int(d.viewportHeight, 1, 1e5),
    dpr: num(d.dpr, 0.1, 16), orientation: str(d.orientation, 40),
    fullscreen: flag(d.fullscreen), orientation_locked: flag(d.orientationLocked), offscreen: flag(d.offscreen),
    wasm_simd: flag(d.wasmSimd), language: str(d.language, 40), timezone: str(d.timezone, 60),
    country: str(request.cf?.country, 8), colo: str(request.cf?.colo, 8),
    checksums_match: +(new Set(rows.map((r) => r.checksum)).size === 1),
    device_json: JSON.stringify(d).slice(0, 8000),
  }, 'RETURNING id, created_at').first();

  await env.DB.batch(rows.map((r) => insert(env, 'results', {
    run_id: run.id, engine: r.id,
    update_ms: num(r.update, 0, 1e6), render_ms: num(r.render, 0, 1e6), total_ms: num(r.total, 0, 1e6),
    best_ms: num(r.best, 0, 1e6), pipeline_fps: num(r.fps, 0, 1e6), pipeline_cpu_ms: num(r.cpuMs, 0, 1e6),
    instantiate_ms: num(r.instantiateMs, 0, 1e6), visible: num(r.visible, 0, 200000),
    wasm_bytes: int(r.size, 0, 1e8), checksum: str(r.checksum, 16),
  })));
  return json(request, { id: run.id, created_at: run.created_at }, 201);
}

const withoutRunId = (rows) => rows.map(({ run_id, ...rest }) => rest);

async function listRuns(request, env, url) {
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') ?? '50', 10) || 50, 1), 200);
  const runs = (await env.DB.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT ?').bind(limit).all()).results;
  if (runs.length) {
    const results = (await env.DB.prepare('SELECT * FROM results WHERE run_id BETWEEN ? AND ?')
      .bind(runs[runs.length - 1].id, runs[0].id).all()).results;
    const byRun = Object.groupBy(results, (r) => r.run_id);
    for (const run of runs) {
      delete run.device_json;                       // only in the detail view
      run.results = withoutRunId(byRun[run.id] ?? []);
    }
  }
  const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM runs').first();
  return json(request, { totalRuns: total.n, runs });
}

async function getRun(request, env, id) {
  const run = await env.DB.prepare('SELECT * FROM runs WHERE id = ?').bind(id).first();
  if (!run) return json(request, { error: 'not found' }, 404);
  try { run.device = JSON.parse(run.device_json); } catch { run.device = null; }
  delete run.device_json;
  run.results = withoutRunId((await env.DB.prepare('SELECT * FROM results WHERE run_id = ?').bind(id).all()).results);
  return json(request, run);
}

async function summary(request, env) {
  const { results } = await env.DB.prepare(
    `SELECT r.entities, s.engine, COUNT(*) AS runs, AVG(s.update_ms) AS update_ms, AVG(s.render_ms) AS render_ms,
            AVG(s.total_ms) AS total_ms, AVG(s.pipeline_fps) AS pipeline_fps
     FROM results s JOIN runs r ON r.id = s.run_id GROUP BY r.entities, s.engine ORDER BY r.entities, total_ms`,
  ).all();
  return json(request, { summary: results });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const get = request.method === 'GET';
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(request) });
      if (path === '/' && get) {
        return json(request, {
          service: 'fable52-webgpu-wasm benchmark results',
          endpoints: ['GET /api/health', 'POST /api/runs', 'GET /api/runs?limit=50', 'GET /api/runs/:id', 'GET /api/summary'],
        });
      }
      if (path === '/api/health' && get) {
        return json(request, { ok: true, totalRuns: (await env.DB.prepare('SELECT COUNT(*) AS n FROM runs').first()).n });
      }
      if (path === '/api/runs' && request.method === 'POST') return await saveRun(request, env);
      if (path === '/api/runs' && get) return await listRuns(request, env, url);
      const detail = /^\/api\/runs\/(\d{1,12})$/.exec(path);
      if (detail && get) return await getRun(request, env, +detail[1]);
      if (path === '/api/summary' && get) return await summary(request, env);
      return json(request, { error: 'not found' }, 404);
    } catch (err) {
      return json(request, { error: 'internal error' }, 500);
    }
  },
};
