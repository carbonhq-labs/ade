import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { directTauriImports, isTransportModule } from "@/lib/tauriImports";

const srcDir = fileURLToPath(new URL("../", import.meta.url));

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

describe("Tauri imports", () => {
  it("finds a banned import and ignores text that only looks like one", () => {
    const cases: { source: string; names: string[] }[] = [
      { source: `import { invoke } from "@tauri-apps/api/core";`, names: ["invoke"] },
      { source: `import { listen } from "@tauri-apps/api/event";`, names: ["listen"] },
      { source: `import { convertFileSrc } from "@tauri-apps/api/core";`, names: ["convertFileSrc"] },
      { source: `import { invoke as importedInvoke } from "@tauri-apps/api/core";`, names: ["invoke"] },
      { source: `import { listen as tauriListen } from "@tauri-apps/api/event";`, names: ["listen"] },
      { source: `import * as core from "@tauri-apps/api/core";`, names: ["*"] },
      { source: `const loaded = await import("@tauri-apps/api/event");`, names: ["import()"] },
      { source: `import { emit } from "@tauri-apps/api/event";`, names: [] },
      { source: `import { mockIPC, mockConvertFileSrc } from "@tauri-apps/api/mocks";`, names: [] },
      { source: `import type { Event } from "@tauri-apps/api/event";`, names: [] },
      { source: `import { type invoke, emit } from "@tauri-apps/api/core";`, names: [] },
      { source: `// import { invoke } from "@tauri-apps/api/core";`, names: [] },
      { source: `const example = 'import { invoke } from "@tauri-apps/api/core";';`, names: [] },
      { source: `import { /* server call */ invoke } from "@tauri-apps/api/core";`, names: ["invoke"] },
      {
        source: 'import { useState } from "react"\nimport { invoke } from "@tauri-apps/api/core"',
        names: ["invoke"],
      },
      { source: 'const s = `${import("@tauri-apps/api/core")}`', names: ["import()"] },
      {
        source: 'const s = `${/[{]/.test(value)}import("@tauri-apps/api/core")`;',
        names: [],
      },
      {
        source: 'const n = 1 / 2;\nimport { invoke } from "@tauri-apps/api/core";',
        names: ["invoke"],
      },
      {
        source: 'const re = /[^]/; [import("@tauri-apps/api/core")].length / 2;',
        names: ["import()"],
      },
      {
        source: 'const ratio = total! / await (await import("@tauri-apps/api/core")).invoke<number>("get_count");',
        names: ["import()"],
      },
      {
        source: 'const ok = !/[{]/;\nimport { invoke } from "@tauri-apps/api/core";',
        names: ["invoke"],
      },
      {
        source: `if (ok) !/[']/.test(text) && import("@tauri-apps/api/core");`,
        names: ["import()"],
      },
      {
        source: 'const ratio = foo()! / await (await import("@tauri-apps/api/core")).invoke<number>("n");',
        names: ["import()"],
      },
      {
        source:
          'const ratio = await getCount().catch(() => 0)! / await (await import("@tauri-apps/api/core")).invoke<number>("n");',
        names: ["import()"],
      },
      {
        source:
          'const ratio = total as number & {} / await (await import("@tauri-apps/api/core")).invoke<number>("n");',
        names: ["import()"],
      },
      {
        source: `if (ok) {} !/[']/.test(text) && import("@tauri-apps/api/core");`,
        names: ["import()"],
      },
      {
        source: `if (ok) { const re = /}/; } !/[']/.test(text) && import("@tauri-apps/api/core");`,
        names: ["import()"],
      },
      {
        source: `if (ok) { const label = "Path: /tmp"; const n = 10 / 2; } !/[']/.test(text) && import("@tauri-apps/api/core");`,
        names: ["import()"],
      },
      {
        source: `if (ok) { const n = total as number & {} / (() => { return /x/.test(text) ? 1 : 2; })(); } !/[']/.test(text) && import("@tauri-apps/api/core");`,
        names: ["import()"],
      },
      {
        source: `class A {} !/[']/.test(text) && import("@tauri-apps/api/core");`,
        names: ["import()"],
      },
      { source: 'const core = import.meta.env.DEV && import("@tauri-apps/api/core");', names: ["import()"] },
      { source: 'if (import.meta.env.DEV) await import("@tauri-apps/api/event");', names: ["import()"] },
      {
        source: 'const url = new URL("./x", import.meta.url);\nimport { invoke } from "@tauri-apps/api/core";',
        names: ["invoke"],
      },
      { source: "const core = import(`@tauri-apps/api/core`);", names: ["import()"] },
      { source: 'const example = <p>import("@tauri-apps/api/core")</p>;', names: [] },
      { source: 'const example = <p>import {"{"} invoke {"}"} from "@tauri-apps/api/core";</p>;', names: [] },
      { source: 'const example = <p>{import("@tauri-apps/api/core")}</p>;', names: ["import()"] },
      { source: 'const example = <p title={String(import("@tauri-apps/api/event"))}>x</p>;', names: ["import()"] },
    ];
    for (const entry of cases) {
      expect(directTauriImports(entry.source).map((hit) => hit.name), entry.source).toEqual(entry.names);
    }
    const renamed = `import {\n  invoke as importedInvoke\n} from "@tauri-apps/api/core";`;
    expect(directTauriImports(renamed)).toEqual([{ line: 1, name: "invoke" }]);
  });

  it("imports invoke and listen from @/lib/transport, and fileSrc for files", () => {
    const hits = sources(srcDir)
      .filter((path) => !isTransportModule(path))
      .flatMap((path) =>
        directTauriImports(readFileSync(path, "utf8"), path).map(
          (hit) => `${path.slice(srcDir.length)}:${hit.line} ${hit.name}`,
        ),
      );
    expect(
      hits,
      "Import invoke and listen from @/lib/transport. Replace convertFileSrc with fileSrc. A direct Tauri import skips the background server, so a remote session never sees the call, and a file URL is not confined to the server's /file route.",
    ).toEqual([]);
  });
});
