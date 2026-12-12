import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { bareAgentSpawns } from "@/lib/agentSpawn";

const rustDir = fileURLToPath(new URL("../../src-tauri/", import.meta.url));

function rustFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "target") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...rustFiles(path));
    else if (name.endsWith(".rs")) out.push(path);
  }
  return out;
}

describe("agent binaries", () => {
  it("reports each bare name on its line", () => {
    const names = ["claude", "codex", "pi", "fx", "grok", "vibe-acp", "vibe", "gh"];
    const source = names.map((name) => `Command::new("${name}")`).join("\n");
    expect(bareAgentSpawns(source)).toEqual(names.map((name, index) => ({ line: index + 1, name })));
  });

  it("ignores comments, strings and git", () => {
    const source = [
      `// Command::new("claude")`,
      `/* outer /* inner */ Command::new("claude") */`,
      `let documented = r#"Command::new("claude")"#;`,
      `let quoted = "Command::new(\\"codex\\")";`,
      `Command::new("git")`,
      `Command::new(claude())`,
      `Command::new("pi")`,
    ].join("\n");
    expect(bareAgentSpawns(source)).toEqual([{ line: 7, name: "pi" }]);
  });

  it("still sees a call after a character literal that holds a quote", () => {
    const source = `let quote = '"'; let child = Command::new("claude");`;
    expect(bareAgentSpawns(source)).toEqual([{ line: 1, name: "claude" }]);
  });

  it("sees a raw string argument", () => {
    const source = [
      `Command::new(r"claude")`,
      `Command::new(r#"codex"#)`,
      `Command::new(r##"grok"##)`,
    ].join("\n");
    expect(bareAgentSpawns(source)).toEqual([
      { line: 1, name: "claude" },
      { line: 2, name: "codex" },
      { line: 3, name: "grok" },
    ]);
  });

  it("sees a call with whitespace or comments between its tokens", () => {
    const source = [
      `Command::new ("claude")`,
      `Command::new(/* choose CLI */ "codex")`,
      `Command :: new ( "pi" )`,
      `Command // the type\n  ::new /* ctor */ (\n    // agent\n    "fx",\n)`,
    ].join("\n");
    expect(bareAgentSpawns(source)).toEqual([
      { line: 1, name: "claude" },
      { line: 2, name: "codex" },
      { line: 3, name: "pi" },
      { line: 4, name: "fx" },
    ]);
  });

  it("ignores spawns inside byte strings", () => {
    const source = [
      `let example = br#"a" Command::new("claude")"#;`,
      `let plain = b"Command::new(\\"codex\\")";`,
      `let raw = br"Command::new("pi")";`,
      `let deep = br##"a"# Command::new("grok")"##;`,
      `let quote = b'"'; Command::new("gh");`,
    ].join("\n");
    expect(bareAgentSpawns(source)).toEqual([{ line: 5, name: "gh" }]);
  });

  it("decodes escapes in an ordinary string", () => {
    const source = [
      `Command::new("\\x63laude")`,
      `Command::new("cl\\u{61}ude")`,
      `Command::new("co\\u{0_0_6_4}ex")`,
      `Command::new("gr\\\n    ok")`,
    ].join("\n");
    expect(bareAgentSpawns(source)).toEqual([
      { line: 1, name: "claude" },
      { line: 2, name: "claude" },
      { line: 3, name: "codex" },
      { line: 4, name: "grok" },
    ]);
  });

  it("leaves a raw string undecoded", () => {
    const source = [`Command::new(r"\\x63laude")`, `Command::new(r#"cl\\u{61}ude"#)`].join("\n");
    expect(bareAgentSpawns(source)).toEqual([]);
  });

  it("sees a call after a string that spans lines, on the call's own line", () => {
    const source = [
      `let text = "hello`,
      `world"; Command::new("claude");`,
      `let escaped = "a \\" b`,
      `c";`,
      `Command::new("codex");`,
    ].join("\n");
    expect(bareAgentSpawns(source)).toEqual([
      { line: 2, name: "claude" },
      { line: 5, name: "codex" },
    ]);
  });

  it("ignores names that are not plain string arguments", () => {
    const source = [
      `Commands::new("claude")`,
      `Command::new_with("claude")`,
      `Command::new(b"claude")`,
      `Command::new(CLAUDE)`,
    ].join("\n");
    expect(bareAgentSpawns(source)).toEqual([]);
  });

  it("spawns claude, codex, pi, fx, grok and gh through binpath", () => {
    const hits = rustFiles(rustDir).flatMap((path) =>
      bareAgentSpawns(readFileSync(path, "utf8")).map(
        (hit) => `${path.slice(rustDir.length)}:${hit.line} ${hit.name}`,
      ),
    );
    expect(
      hits,
      'Spawn through binpath (claude(), codex(), pi(), fx(), grok(), gh()), not Command::new with the bare name. A bundled app inherits launchd PATH, which does not contain them.',
    ).toEqual([]);
  });
});
