# canvas-demo.js

Carbon's real Design workspace hero demo (`CanvasPreview windowOnly`, the onboarding.canvas window), bundled from
`apps/web/src/components/design/CanvasPreview.tsx` (Apache-2.0) with React 19
and lucide-react, so its scripted tour and every click work as in the component.

The bundle and its `demos/dev.css` stylesheet live under `apps/web/public/design-proposals/carbon-for-designers/`.

Rebuild after `git pull` in the repo: in a scratch folder with `react react-dom lucide-react esbuild` installed, bundle
an entry that exports `mount(el, { canvasNavigation = false } = {})` and renders
`<CanvasPreview windowOnly canvasNavigation={canvasNavigation} />` with `createRoot(el)`. Set aliases
`@` → `apps/web/src` and `next/link` → a plain `<a>` stub, `jsx: automatic`, `format: esm`.
