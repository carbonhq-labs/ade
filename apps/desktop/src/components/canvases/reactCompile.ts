import { transform } from "sucrase";
import { parse } from "es-module-lexer/js";

export type CompileError = { message: string; line?: number; column?: number };
export type Compiled =
  | { ok: true; js: string; packages: string[]; stylesheets: string[] }
  | { ok: false; error: CompileError };

/** Modules the frame serves from its bundled React, never from the CDN. */
export const bundledModules = ["react", "react/jsx-runtime", "react/jsx-dev-runtime", "react-dom", "react-dom/client"];

const cdn = "https://esm.sh/";

/** Where a bare specifier loads from. React stays external so a package shares the frame's one copy. */
export function packageUrl(specifier: string) {
  const [request, fragment = ""] = specifier.split(/(#.*)/, 2);
  return cdn + request + (request.includes("?") ? "&" : "?") + "external=react,react-dom" + fragment;
}

function position(source: string, offset: number) {
  const before = source.slice(0, offset).split(/\r\n|[\n\r\u2028\u2029]/);
  return { line: before.length, column: before[before.length - 1].length + 1 };
}

/**
 * Compiles a React layer's TSX into one ES module and lists what it imports.
 * Runs in the editor and in the CLI's QuickJS, so it reaches for no DOM or Node API.
 */
export function compileReact(source: string): Compiled {
  let js: string;
  try {
    js = transform(source, {
      transforms: ["typescript", "jsx"],
      jsxRuntime: "automatic",
      production: true,
      disableESTransforms: true,
      filePath: "Component.tsx",
    }).code;
  } catch (e) {
    const error = e as Error & { pos?: number };
    const message = error.message.replace(/^Error transforming [^:]*: /, "").replace(/\s*\(\d+:\d+\)$/, "");
    return { ok: false, error: { message, ...(typeof error.pos === "number" && position(source, error.pos)) } };
  }
  let imports, exports;
  try {
    [imports, exports] = parse(js);
  } catch (e) {
    return { ok: false, error: { message: (e as Error).message } };
  }
  if (!exports.some((e) => e.type !== "reexport-all" && e.name === "default" && !e.typeOnly))
    return { ok: false, error: { message: "Export the component as the module's default export." } };
  const packages = new Set<string>(), stylesheets: string[] = [];
  const parts: string[] = [];
  let cursor = 0;
  for (const entry of imports) {
    if (entry.type === "import-meta" || (entry.type === "dynamic" ? entry.glob : entry.typeOnly)) continue;
    const name = entry.specifier;
    if (name === undefined) continue;
    const fail = (message: string): Compiled => ({
      ok: false,
      error: { message, line: position(js, entry.importStart).line },
    });
    if (!name) return fail("Import a package name or a URL.");
    if (/^\.{0,2}\//.test(name))
      return fail(`"${name}" is a relative import. A React layer is one file; import packages by name.`);
    const absolute = /^[a-z][a-z0-9+.-]*:/i.test(name);
    if ((!absolute || /^https?:/i.test(name)) && name.split(/[?#]/, 1)[0].endsWith(".css")) {
      const prefix = js.slice(entry.importStart, entry.start - 1).replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n\u2028\u2029]*/g, "");
      if (entry.type !== "static" || prefix.trim() !== "import")
        return fail(`Use a side-effect import for stylesheets: import "${name}".`);
      stylesheets.push(absolute ? name : cdn + name);
      parts.push(js.slice(cursor, entry.importStart), ";");
      cursor = entry.importEnd;
      continue;
    }
    if (absolute || bundledModules.includes(name)) continue;
    packages.add(name);
  }
  if (parts.length) js = parts.join("") + js.slice(cursor);
  return { ok: true, js, packages: [...packages], stylesheets };
}
