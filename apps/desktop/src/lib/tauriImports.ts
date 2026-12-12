import { parseSync } from "vite";

const BANNED = new Set(["invoke", "listen", "convertFileSrc"]);
const TAURI = new Set(["@tauri-apps/api/core", "@tauri-apps/api/event"]);

/// A value import of `invoke`, `listen` or `convertFileSrc` from Tauri itself.
export type DirectTauriImport = { line: number; name: string };

/// Names imported from `@tauri-apps/api/core` or `event` that must come from
/// `@/lib/transport`. `convertFileSrc` is `fileSrc` there. `emit` stays legal.
/// Reads oxc's import records, so JSX text, strings and `import.meta` never
/// pass for an import. `path` picks the grammar: `.ts` forbids JSX.
export function directTauriImports(source: string, path = "source.tsx"): DirectTauriImport[] {
  if (!source.includes("@tauri-apps/api/core") && !source.includes("@tauri-apps/api/event")) {
    return [];
  }
  const lang = path.endsWith(".ts") ? "ts" : "tsx";
  const { module, errors } = parseSync(path, source, { lang });
  // A file that fails to parse may hold imports oxc never reached, so passing it would hide them.
  if (errors.length > 0) {
    throw new Error(`${path}: ${errors.map((error) => error.message).join("; ")}`);
  }
  const found: DirectTauriImport[] = [];
  for (const stmt of module.staticImports) {
    if (!TAURI.has(stmt.moduleRequest.value)) continue;
    const line = lineAt(source, stmt.start);
    for (const entry of stmt.entries) {
      if (entry.isType) continue;
      if (entry.importName.kind === "NamespaceObject") found.push({ line, name: "*" });
      else if (entry.importName.name && BANNED.has(entry.importName.name)) {
        found.push({ line, name: entry.importName.name });
      }
    }
  }
  // oxc records a dynamic import again when it re-parses after a generic call like `f<T>(…)`.
  const seen = new Set<number>();
  for (const call of module.dynamicImports) {
    if (seen.has(call.start)) continue;
    seen.add(call.start);
    const specifier = source.slice(call.moduleRequest.start, call.moduleRequest.end);
    if (TAURI.has(literalValue(specifier))) {
      found.push({ line: lineAt(source, call.start), name: "import()" });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

/// The text of a string or substitution-free template literal, or "" for any other expression.
function literalValue(expr: string): string {
  const match = expr.match(/^(["'`])([^"'`\\$]*)\1$/);
  return match ? match[2] : "";
}

function lineAt(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/// True when this file is allowed to import those names from Tauri.
export function isTransportModule(path: string): boolean {
  return path.endsWith("/lib/transport.ts") || path.endsWith("\\lib\\transport.ts");
}
