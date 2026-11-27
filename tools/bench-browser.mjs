// Runs the page's own benchmark in headless Chromium and prints the result.
//   node tools/bench-browser.mjs [entities] [--json out.json] [--save]
// Results are only uploaded to the shared database with --save.
// Dev tool only: uses the Playwright that is installed on the machine to
// drive the browser. WebGPU runs on SwiftShader (software) with offscreen
// rendering, because a headless container has neither a GPU nor a display.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { serve } from './serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const n = +(process.argv[2] ?? 200000);
const jsonAt = process.argv.indexOf('--json');
const server = await serve(8791);
const browser = await chromium.launch({
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader', '--use-vulkan=swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('pageerror', (e) => console.error('page error:', e.message));
await page.goto(`http://localhost:8791/?offscreen&autobench=${n}${process.argv.includes('--save') ? '' : '&nosave'}`);
await page.waitForFunction(() => window.__bench, null, { timeout: 600000 });
const result = await page.evaluate(() => window.__bench);
const saved = await page.evaluate(() => window.__saved ?? null);
await browser.close();
server.close();
if (result.error) { console.error(result.error); process.exit(1); }

const fastest = Math.min(...result.rows.map((r) => r.total));
console.log(`entities=${result.n}  ${result.userAgent}\nGPU: ${result.gpu}`);
console.table(result.rows.map((r) => ({
  engine: r.name, update: +r.update.toFixed(3), render: +r.render.toFixed(3), total: +r.total.toFixed(3),
  relative: +(r.total / fastest).toFixed(2), 'pipeline fps': r.fps ? +r.fps.toFixed(1) : null,
  'pipeline cpu ms': r.cpuMs ? +r.cpuMs.toFixed(3) : null, checksum: r.checksum,
})));
if (saved) console.log('saved:', JSON.stringify(saved));
if (jsonAt > 0) writeFileSync(process.argv[jsonAt + 1], JSON.stringify(result, null, 2));
