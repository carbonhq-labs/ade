import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { decodeMappings, fromAttributes, sourcePath, stackSource } from "./askOverlay.js";
import turbopack from "./fixtures/turbopack_hero.map.json";
import vite from "./fixtures/vite_react19_hero.map.json";

// Owner stacks as React 19 wrote them for an <h1> on line 11 of Hero.jsx
// (Vite) and line 5 (Turbopack), captured from real dev servers.
const VITE_STACK = `Error: react-stack-top-frame
    at exports.jsxDEV (http://localhost:5182/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=b4a0db35:244:31)
    at Hero (http://localhost:5182/src/Hero.jsx:31:21)
    at Object.react_stack_bottom_frame (http://localhost:5182/node_modules/.vite/deps/react-dom_client.js?v=57d76538:20257:20)`;
const TURBOPACK_STACK = `Error: react-stack-top-frame
    at exports.jsxDEV (http://localhost:5182/_next/static/chunks/_95ab2d45._.js:248:88)
    at Hero (http://localhost:5182/_next/static/chunks/_95ab2d45._.js:17:343)`;
const WEBPACK_STACK = `Error: react-stack-top-frame
    at exports.jsxDEV (webpack-internal:///(app-pages-browser)/./node_modules/.pnpm/next@15.5.29/node_modules/next/dist/compiled/react/cjs/react-jsx-dev-runtime.development.js:321:13)
    at Hero (webpack-internal:///(app-pages-browser)/./app/Hero.jsx:12:88)`;

beforeEach(() => vi.stubGlobal("location", { origin: "http://localhost:5182" }));
afterEach(() => vi.unstubAllGlobals());

/// A cache already holding each script's map, so nothing is fetched.
function maps(entries: Record<string, unknown>) {
  return new Map(Object.entries(entries).map(([url, map]) => [url, Promise.resolve({ map, base: url })]));
}

test("decodes VLQ segments into absolute positions", () => {
  expect(decodeMappings("AAAA,EAAE;AACA;;IAAC")).toEqual([[[0, 0, 0, 0], [2, 0, 0, 2]], [[0, 0, 1, 2]], [], [[4, 0, 1, 3]]]);
});

test("maps React 19's owner stack back to the JSX through Vite's map", async () => {
  const cache = maps({ "http://localhost:5182/src/Hero.jsx": structuredClone(vite) });
  expect(await stackSource(VITE_STACK, cache)).toEqual({ file: "src/Hero.jsx", line: 11, column: 7 });
});

test("finds Turbopack's section and skips the frames that map into node_modules", async () => {
  const cache = maps({ "http://localhost:5182/_next/static/chunks/_95ab2d45._.js": structuredClone(turbopack) });
  expect(await stackSource(TURBOPACK_STACK, cache)).toEqual({ file: "/repo/app/Hero.jsx", line: 5, column: 7 });
});

test("takes webpack's eval module path without its compiled line", async () => {
  expect(await stackSource(WEBPACK_STACK, new Map())).toEqual({ file: "app/Hero.jsx", line: null, column: null });
});

test("a frame with no map gives nothing rather than the frame after it", async () => {
  const cache = new Map([["http://localhost:5182/src/Hero.jsx", Promise.resolve(null)]]);
  expect(await stackSource(VITE_STACK, cache)).toBeNull();
});

test("names sources the way each bundler writes them", () => {
  const base = "http://localhost:5182/src/Hero.jsx";
  const path = (source: string, extra = {}) => sourcePath({ sources: [source], ...extra }, 0, base);
  expect(path("Hero.jsx")).toBe("src/Hero.jsx");
  expect(path("Hero.jsx", { file: "/Users/me/app/src/Hero.jsx" })).toBe("/Users/me/app/src/Hero.jsx");
  expect(path("/@fs/Users/me/lib/Card.tsx")).toBe("/Users/me/lib/Card.tsx");
  expect(path("/components/Hero.tsx")).toBe("/components/Hero.tsx");
  expect(path("webpack://_N_E/./app/page.tsx?abc")).toBe("app/page.tsx");
  expect(path("turbopack:///[project]/app/[slug]/page.tsx")).toBe("app/[slug]/page.tsx");
  expect(path("file:///Users/me/app/a%20b.tsx")).toBe("/Users/me/app/a b.tsx");
  expect(path("https://cdn.example.com/x.js")).toBeNull();
});

/// Just enough of an element for the attribute reader.
function element(attrs: Record<string, string>, parentElement: unknown = null) {
  return { getAttribute: (name: string) => attrs[name] ?? null, parentElement } as unknown as Element;
}

test("reads each inspector plugin's attribute, from the nearest ancestor carrying one", () => {
  const inner = (attrs: Record<string, string>) => element({}, element(attrs));
  expect(fromAttributes(inner({ "data-inspector-relative-path": "src/Hero.tsx", "data-inspector-line": "11", "data-inspector-column": "6" })))
    .toEqual({ file: "src/Hero.tsx", line: 11, column: 7, components: [] });
  expect(fromAttributes(inner({ "data-insp-path": "/repo/src/Hero.tsx:11:7:Foo.Bar" })))
    .toEqual({ file: "/repo/src/Hero.tsx", line: 11, column: 7, components: [] });
  expect(fromAttributes(inner({ "data-v-inspector": "src/Hero.vue:4:5" })))
    .toEqual({ file: "src/Hero.vue", line: 4, column: 5, components: [] });
  expect(fromAttributes(inner({ "data-astro-source-file": "/repo/src/pages/index.astro", "data-astro-source-loc": "8:3" })))
    .toEqual({ file: "/repo/src/pages/index.astro", line: 8, column: 3, components: [] });
  expect(fromAttributes(inner({ "data-locatorjs": "/repo/src/App.tsx:3:4" })))
    .toEqual({ file: "/repo/src/App.tsx", line: 3, column: 5, components: [] });
});

test("drops a query, and anything but short string names", () => {
  expect(fromAttributes(element({ "data-v-inspector": "src/Hero.vue?vue&type=template:4:5" })))
    .toEqual({ file: "src/Hero.vue", line: 4, column: 5, components: [] });
  expect(fromAttributes(element({ "data-source": "src/Hero.tsx:99999999999:1" })))
    .toEqual({ file: "src/Hero.tsx", line: null, column: null, components: [] });
});

test("an attribute that does not name a source file is not a location", () => {
  expect(fromAttributes(element({ "data-source": "newsletter:2" }))).toBeNull();
  expect(fromAttributes(element({}))).toBeNull();
});
