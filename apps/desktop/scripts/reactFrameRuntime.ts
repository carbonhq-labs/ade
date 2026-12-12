import type { Plugin } from "vite";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
const url = (path: string) => fileURLToPath(new URL("../" + path, import.meta.url));

/// Serves `virtual:react-frame-runtime`: React and the frame bootstrap as one
/// classic script, plus Tailwind's browser build, both as strings.
///
/// A React layer's frame is sandboxed with an opaque origin, so it can load
/// nothing from the app's own origin; whatever it runs has to be inlined into
/// its `srcdoc`. React 19 ships no UMD build to inline, hence a nested build.
export function reactFrameRuntime(): Plugin {
  const id = "virtual:react-frame-runtime";
  const resolved = "\0" + id;
  const entry = url("./src/components/canvases/reactRuntime.ts");
  return {
    name: "carbon-react-frame-runtime",
    resolveId: (source) => (source === id ? resolved : undefined),
    async load(source) {
      if (source !== resolved) return;
      this.addWatchFile(entry);
      const { build } = await import("vite");
      const out = await build({
        configFile: false,
        logLevel: "silent",
        define: { "process.env.NODE_ENV": JSON.stringify("production") },
        build: {
          write: false,
          minify: true,
          target: "es2022",
          lib: { entry, name: "CarbonReactRuntime", formats: ["iife"] },
        },
      });
      const bundle = (Array.isArray(out) ? out[0] : out) as { output: { code: string }[] };
      const tailwind = readFileSync(url("./node_modules/@tailwindcss/browser/dist/index.global.js"), "utf8");
      return `export const runtime = ${JSON.stringify(bundle.output[0].code)};\nexport const tailwind = ${JSON.stringify(tailwind)};\n`;
    },
  };
}
