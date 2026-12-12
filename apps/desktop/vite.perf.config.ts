// Builds demo/render-perf.html in production mode, since React's development build is several
// times slower and hides what the release app pays. Profiler counts read zero there; the timings
// (`shownMs`, long frames) are what to compare.
//   node scripts/render-perf-fixtures.mjs && npx vite build --config vite.perf.config.ts
//   cp -R node_modules/.cache/render-perf /tmp/render-perf-build/fixtures
//   npx vite preview --config vite.perf.config.ts --port 1482
//   then open /demo/render-perf.html?fixtures=/fixtures, or /demo/page-perf.html for large Pages
// For canvases: node scripts/canvas-perf-fixtures.mjs <project>, copy node_modules/.cache/canvas-perf
// to /tmp/render-perf-build/canvas-fixtures, and open /demo/canvas-perf.html?fixtures=/canvas-fixtures
import { mergeConfig } from "vite";
import base from "./vite.config";

export default async (env: { command: "build" | "serve"; mode: string }) =>
  mergeConfig(await (base as (e: typeof env) => Promise<object>)(env), {
    build: { target: "esnext", minify: false, outDir: "/tmp/render-perf-build", emptyOutDir: true, rollupOptions: { input: ["demo/render-perf.html", "demo/page-perf.html", "demo/canvas-perf.html"] } },
    // Lets `perf.profile` sample with the JS Self-Profiling API.
    preview: { headers: { "Document-Policy": "js-profiling" } },
  });
