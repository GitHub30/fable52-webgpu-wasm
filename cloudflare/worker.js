// Cloudflare Worker that stores benchmark runs in D1. No libraries.
//   POST /api/runs            save one run (called automatically by the page)
//   GET  /api/runs?limit=50   most recent runs with their per-engine results
//   GET  /api/summary         per-engine averages over all runs
const ALLOWED_ORIGINS = [/^https:\/\/github30\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
const ENGINES = ['rust', 'c', 'cpp', 'asm', 'machine', 'gen'];
const MAX_BODY = 16 * 1024;

const str = (v, max = 200) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const num = (v, lo = 0, hi = 1e9) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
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
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...cors(request) } });

async function saveRun(request, env) {
  const origin = request.headers.get('origin') ?? '';
  if (!ALLOWED_ORIGINS.some((re) => re.test(origin))) return json(request, { error: 'origin not allowed' }, 403);
  const text = await request.text();
  if (text.length > MAX_BODY) return json(request, { error: 'body too large' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json(request, { error: 'invalid JSON' }, 400); }

  const entities = num(body?.n, 1, 200000);
  const rows = Array.isArray(body?.rows) ? body.rows.filter((r) => ENGINES.includes(r?.id) && num(r.total, 0, 1e6) !== null) : [];
  const ids = new Set(rows.map((r) => r.id));
  if (entities === null || rows.length === 0 || ids.size !== rows.length) return json(request, { error: 'invalid run' }, 400);

  const d = body.device ?? {};
  const run = await env.DB.prepare(
    `INSERT INTO runs (entities, user_agent, model, platform, platform_version, architecture, mobile, browser,
       gpu_vendor, gpu_architecture, gpu_device, gpu_description, cores, memory_gb, screen, language, country,
       offscreen, checksums_match)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, created_at`,
  ).bind(
    Math.round(entities), str(request.headers.get('user-agent'), 400), str(d.model), str(d.platform), str(d.platformVersion),
    str(d.architecture), flag(d.mobile), str(d.browser), str(d.gpuVendor), str(d.gpuArchitecture), str(d.gpuDevice),
    str(d.gpuDescription), num(d.cores, 1, 4096), num(d.memoryGb, 0, 4096), str(d.screen, 60), str(d.language, 40),
    str(request.cf?.country, 8), flag(d.offscreen), +(new Set(rows.map((r) => r.checksum)).size === 1),
  ).first();

  await env.DB.batch(rows.map((r) => env.DB.prepare(
    `INSERT INTO results (run_id, engine, update_ms, render_ms, total_ms, best_ms, pipeline_fps, pipeline_cpu_ms,
       visible, wasm_bytes, checksum) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(run.id, r.id, num(r.update, 0, 1e6), num(r.render, 0, 1e6), num(r.total, 0, 1e6), num(r.best, 0, 1e6),
    num(r.fps, 0, 1e6), num(r.cpuMs, 0, 1e6), num(r.visible, 0, 200000), num(r.size, 0, 1e8), str(r.checksum, 16))));
  return json(request, { id: run.id, created_at: run.created_at }, 201);
}

async function listRuns(request, env, url) {
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') ?? '50', 10) || 50, 1), 200);
  const runs = (await env.DB.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT ?').bind(limit).all()).results;
  if (runs.length) {
    const lo = runs[runs.length - 1].id, hi = runs[0].id;
    const results = (await env.DB.prepare('SELECT * FROM results WHERE run_id BETWEEN ? AND ?').bind(lo, hi).all()).results;
    const byRun = Object.groupBy(results, (r) => r.run_id);
    for (const run of runs) run.results = (byRun[run.id] ?? []).map(({ run_id, ...rest }) => rest);
  }
  return json(request, { runs });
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
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(request) });
      if (url.pathname === '/api/runs' && request.method === 'POST') return await saveRun(request, env);
      if (url.pathname === '/api/runs' && request.method === 'GET') return await listRuns(request, env, url);
      if (url.pathname === '/api/summary' && request.method === 'GET') return await summary(request, env);
      return json(request, { error: 'not found' }, 404);
    } catch (err) {
      return json(request, { error: 'internal error' }, 500);
    }
  },
};
