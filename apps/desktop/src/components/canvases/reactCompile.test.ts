import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { compileReact, packageUrl } from "./reactCompile";
import { newLayer, readDocument, reactStarter } from "./document";

describe("compileReact", () => {
  it("compiles TSX with automatic JSX and keeps React out of the package list", () => {
    const out = compileReact(`import { useState } from "react";
type P = { label?: string };
export default function App({ label = "Hi" }: P) {
  const [n, set] = useState(0);
  return <button onClick={() => set(n + 1)}>{label} {n}</button>;
}`);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.js).toContain('from "react/jsx-runtime"');
    expect(out.js).not.toContain(": P");
    expect(out.packages).toEqual([]);
  });

  it("lists npm packages and lifts CSS imports out of the module", () => {
    const out = compileReact(`import { motion } from "framer-motion";
import "react-day-picker/style.css";
import confetti from "canvas-confetti@1.9.3";
export default () => <motion.div onClick={() => confetti()} />;
const later = () => import("lodash-es");`);
    expect(out.ok && out.packages).toEqual(["framer-motion", "canvas-confetti@1.9.3", "lodash-es"]);
    expect(out.ok && out.stylesheets).toEqual(["https://esm.sh/react-day-picker/style.css"]);
    expect(out.ok && out.js).not.toContain("style.css");
  });

  it("preserves statement boundaries around standalone stylesheet imports", () => {
    const out = compileReact(`let count = 0
import /* theme */ "https://example.com/theme.css?v=1#main"
(() => count++)()
export default count;`);
    expect(out.ok && out.stylesheets).toEqual(["https://example.com/theme.css?v=1#main"]);
    expect(out.ok && out.js).toMatch(/0\s*;\s*\(/);
  });

  it.each([
    'import styles from "pkg/a.css"; export default styles;',
    'export { default } from "pkg/a.css";',
    'export * from "pkg/a.css"; export default 1;',
    'export default () => import("pkg/a.css");',
  ])("rejects a stylesheet that cannot become a link: %s", (source) => {
    expect(compileReact(source)).toMatchObject({ ok: false, error: { line: 1, message: expect.stringContaining("side-effect") } });
  });

  it("collects runtime re-exports and literal imports, including pinned subpaths", () => {
    const out = compileReact(`import type { Props } from "./types";
export type { More } from "./more";
export * from "@scope/theme@2/sub";
export { Button as default } from "kit@1/buttons";
const load = () => import(\`dynamic/sub\`);
const inline = () => import("data:text/javascript,export default 1");`);
    expect(out.ok && out.packages).toEqual(["@scope/theme@2/sub", "kit@1/buttons", "dynamic/sub"]);
    expect(compileReact('export * from "kit";')).toMatchObject({ ok: false });
    expect(packageUrl("kit@1/buttons?bundle#part")).toBe("https://esm.sh/kit@1/buttons?bundle&external=react,react-dom#part");
  });

  it("reports a syntax error at its line and column", () => {
    const out = compileReact("export default function A() {\n  return <div>;\n}");
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error.line).toBe(2);
    expect(out.error.message).not.toMatch(/\(\d+:\d+\)$/);
  });

  it("refuses a module with no default export or a relative import", () => {
    expect(compileReact("export const A = () => null;")).toMatchObject({ ok: false });
    const relative = compileReact('import B from "./B";\nexport default B;');
    expect(!relative.ok && relative.error.message).toMatch(/relative import/);
  });

  it("keeps React external on package URLs", () => {
    expect(packageUrl("recharts")).toBe("https://esm.sh/recharts?external=react,react-dom");
    expect(packageUrl("x?bundle")).toBe("https://esm.sh/x?bundle&external=react,react-dom");
  });

  it("compiles the starter a new layer gets", () => {
    expect(compileReact(reactStarter).ok).toBe(true);
  });
});

describe("React layers in the document", () => {
  const doc = (layer: object) =>
    JSON.stringify({ version: 1, pages: [{ id: "p", name: "P", background: "#000" }], tokens: [], elements: [layer] });

  it("round-trips a new layer through the validator", () => {
    const layer = newLayer("React", "p", null, 0, 0);
    expect(layer.code).toBe(reactStarter);
    expect(layer.effects).toEqual([]);
    expect(readDocument(doc({ ...layer, css: ".a{}" })).elements[0].kind).toBe("React");
  });

  it("rejects code on other kinds and a React layer with no code", () => {
    const rect = newLayer("Rectangle", "p", null, 0, 0);
    expect(() => readDocument(doc({ ...rect, code: "x" }))).toThrow();
    expect(() => readDocument(doc({ ...rect, css: "" }))).toThrow();
    const { code: _, ...bare } = newLayer("React", "p", null, 0, 0);
    expect(() => readDocument(doc(bare))).toThrow();
  });

  it.each(["code", "css"])("caps %s at 512 KiB of UTF-8", field => {
    const layer = newLayer("React", "p", null, 0, 0);
    const limit = "🌱".repeat(131072);
    expect(() => readDocument(doc({ ...layer, [field]: limit }))).not.toThrow();
    expect(() => readDocument(doc({ ...layer, [field]: limit + "a" }))).toThrow();
  });
});

it("refuses headless geometry that depends on a hugging component", async () => {
  const bundle = new URL("../../../src-tauri/src/canvas_agent.generated.js", import.meta.url);
  const node = () => ({ style: {}, append() {} });
  const document = { createElement: node, head: node(), body: node(), fonts: { load: async () => {} } };
  const agent = runInNewContext(readFileSync(bundle, "utf8") + "\nCanvasAgent", { document });
  const frame = newLayer("Frame", "page-1", null, 0, 0);
  const component = newLayer("React", "page-1", frame.id, 0, 0);
  component.style.height = "fit-content";
  const render = (group: string, args: object) => agent.render(
    JSON.stringify({ version: 1, elements: [frame, component] }),
    JSON.stringify({ group, args }), "", [800, 600],
  );
  for (const args of [
    { op: "align", edge: "left" }, { op: "measure" }, { op: "sizing", axis: "height", mode: "fixed" },
  ]) {
    await expect(render("layer", { ...args, id: component.id })).rejects.toThrow("hugs its content");
  }
  await expect(render("export-svg", { id: frame.id })).rejects.toThrow("hugs its content");
  frame.style.display = "flex";
  await expect(render("layer", { op: "flow", mode: "free", id: frame.id })).rejects.toThrow("hugs its content");
});
