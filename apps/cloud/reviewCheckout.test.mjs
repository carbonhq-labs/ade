import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { proxy } from "./proxy.mjs";
import { reviewCheckout } from "./reviewCheckout.mjs";
import { boatSetup } from "./boatSetup.mjs";
import { guestPath } from "./boatGuestFixture.mjs";

export async function reviewFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "carbon-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = "owner/repo";
  const cwd = join(dir, repo);
  const home = join(dir, "guest");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(home, "project"), { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  function write(path, data) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), data);
  }
  function commit(message) {
    git("add", ".");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  }
  git("init", "-q", "-b", "main");
  const files = Array.from({ length: 34 }, (_, i) => ({
    filename: `src/file-${String(i + 1).padStart(2, "0")}.js`, status: "modified",
  }));
  for (const { filename } of files) write(filename, "export function cents(amount) {\n  return amount * 100;\n}\n");
  write("AGENTS.md", "Old rules");
  write("prior.js", Array.from({ length: 40 }, (_, i) => `line ${i + 1}\n`).join(""));
  write("removed.js", "first\nsecond\n");
  write("before/old.txt", "private\n");
  write(".gitattributes", "*.js filter=unsafe diff=unsafe\n");
  const mergeBase = commit("common history");
  write("AGENTS.md", "Trusted root rules");
  write("src/AGENTS.md", "Trusted nested rules");
  write("other/AGENTS.md", "Unrelated rules");
  write("src/file-01.js", "base-only edit\n");
  const baseSha = commit("base moved independently");
  git("switch", "-q", "--detach", mergeBase);
  for (const [i, { filename }] of files.entries()) {
    write(filename, `export function cents(amount) {\n  if (amount < 0) return 0;\n  return amount * ${i === 33 ? 1000 : 100};\n}\n`);
  }
  const spec = { repo, pr: 7, sha: commit("fork"), baseRef: "main", baseSha, files, total: files.length, paths: [] };
  git("update-ref", "refs/pull/7/head", spec.sha);
  const marker = join(home, "ran");
  writeFileSync(join(home, ".gitconfig"), `[filter "unsafe"]\n smudge = touch ${marker}\n[diff "unsafe"]\n textconv = touch ${marker}\n[core]\n hooksPath = ${home}\n`);
  writeFileSync(join(home, "post-checkout"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });

  async function forward(url, { headers, body, method }) {
    const { pathname, search } = new URL(url);
    const result = execFileSync("git", ["http-backend"], {
      input: body, env: { PATH: process.env.PATH, GIT_PROJECT_ROOT: dir, GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: pathname.replace(".git/", "/.git/"), QUERY_STRING: search.slice(1), REQUEST_METHOD: method,
        CONTENT_TYPE: headers["content-type"] ?? "", CONTENT_LENGTH: String(body?.length ?? 0) },
    });
    const index = result.indexOf("\r\n\r\n");
    const type = /Content-Type: ([^\r]+)/i.exec(result.subarray(0, index).toString())[1];
    return new Response(result.subarray(index + 4), { headers: { "content-type": type } });
  }
  async function read(input = spec) {
    const gateway = await proxy(null, Math.floor(Date.now() / 1000) + 120, forward, null, { repo, credential: async () => null });
    const file = join(home, "bearer");
    writeFileSync(file, gateway.token, { mode: 0o600 });
    let closed = false;
    async function boat(op, vm, ...args) {
      assert.equal(op, "exec");
      assert.equal(vm, "bx_guest");
      assert(!args.some(a => a.includes(gateway.token) || Buffer.byteLength(a) > 128 * 1024));
      if (!args.includes(file)) assert(closed);
      const [bin, ...argv] = args.slice(args.indexOf("--") + 1);
      const { stdout } = await promisify(execFile)(bin, argv.map(a => a.replaceAll("127.0.0.1:7412", `127.0.0.1:${gateway.port}`)),
        { env: { HOME: home, PATH: process.env.PATH, GIT_DIR: "/invalid" } });
      const result = JSON.stringify({ stdout });
      assert(Buffer.byteLength(result) < 1024 * 1024);
      return result;
    }
    try {
      return await reviewCheckout(boat, "bx_guest", input, {
        file, finishClone() { closed = true; gateway.finishClone(); },
      });
    } finally {
      gateway.close();
      assert(closed);
      assert(!existsSync(file));
      assert(!existsSync(marker));
      assert.deepEqual(readdirSync(join(home, "project")), []);
    }
  }
  async function prepare(m) {
    let port;
    const env = { HOME: home, PATH: guestPath(dir) };
    const guest = a => a.replaceAll("127.0.0.1:7412", `127.0.0.1:${port}`).replaceAll("/tmp/carbon-", `${home}/carbon-`);
    const boat = async (op, vm, ...args) => {
      assert.equal(op, "exec");
      const [bin, ...argv] = args.slice(args.indexOf("--") + 1);
      const { stdout } = await promisify(execFile)(bin, argv.map(guest), { env });
      return args.includes("--json") ? JSON.stringify({ stdout }) : stdout;
    };
    const setup = boatSetup(boat, "bx_guest", m, {
      upload: (_, value, path) => writeFileSync(guest(path), value),
      openTunnel: (_, remote, local) => {
        assert.equal(remote, 7412);
        port = local;
        return { kill() {} };
      },
      forward, github: async () => null, checkpoint: m.config.checkpoint,
      deadline: () => Math.floor(Date.now() / 1000) + 120,
    });
    const plan = await setup.prepare(repo);
    assert.deepEqual(plan.scripts, []);
    assert(!existsSync(join(home, "review-source")));
    assert(!existsSync(marker));
    assert.deepEqual(readdirSync(join(home, "project")), []);
    return m.prompt;
  }
  return { spec, git, home, cwd, write, commit, mergeBase, read, prepare };
}

if (import.meta.main) {
  test("a fork-only ref checks out detached, with base rules and all 34 merge-base patches", async t => {
    const { spec, home, read, mergeBase } = await reviewFixture(t);
    const result = await read();
    assert.equal(result.sha, spec.sha);
    assert.equal(result.baseSha, spec.baseSha);
    assert.equal(result.mergeBase, mergeBase);
    assert.match(result.rules, /Trusted root rules[\s\S]*Trusted nested rules/);
    assert.doesNotMatch(result.rules, /Old rules|Unrelated/);
    assert.equal(result.files.length, 34);
    assert(result.files.every(f => f.patch.includes("@@") && !f.patch.includes("base-only")));
    assert.match(result.files.at(-1).patch, / export function cents\(amount\) \{\n-  return amount \* 100;\n\+  if .*\n\+  return amount \* 1000;/);
    const meta = join(home, "review-source/.git");
    assert.equal(readFileSync(join(meta, "HEAD"), "utf8").trim(), spec.sha);
    assert.doesNotMatch(readFileSync(join(meta, "config"), "utf8"), /http|authorization|credential/i);
  });

  for (const ref of ["refs/pull/7/head", "refs/heads/main"]) {
    test(`a changed ${ref} aborts before checkout and closes the clone gateway`, async t => {
      const { git, home, read, mergeBase } = await reviewFixture(t);
      git("update-ref", ref, mergeBase);
      await assert.rejects(read(), { status: 409 });
      assert(!existsSync(join(home, "review-source/src")));
    });
  }

  test("12 lines of context, renamed and deleted lines, and base rules survive a long root file", async t => {
    const { git, spec, write, commit, read } = await reviewFixture(t);
    git("switch", "-q", "main");
    write("AGENTS.md", "Long root rules\n" + "x".repeat(50_000));
    spec.baseSha = commit("long rules");
    git("switch", "-q", "--detach", spec.sha);
    git("mv", "prior.js", "src/after.js");
    write("src/after.js", git("show", "HEAD:prior.js").replace("line 20", "new line 20") + "\n");
    git("rm", "-q", "removed.js");
    git("mv", "before/old.txt", "after.txt");
    spec.sha = commit("rename and remove");
    git("update-ref", "refs/pull/7/head", spec.sha);
    spec.files.push({ filename: "src/after.js", status: "renamed", previous_filename: "prior.js" },
      { filename: "removed.js", status: "removed" },
      { filename: "after.txt", status: "renamed", previous_filename: "before/old.txt" });
    spec.paths = ["before/"];
    spec.total = spec.files.length;
    const { files, rules } = await read();
    assert.match(rules, /Long root rules[\s\S]*Trusted nested rules/);
    assert(Buffer.byteLength(rules) <= 32 * 1024);
    assert.equal(files.at(-3).path, "src/after.js");
    assert.match(files.at(-3).patch, /@@ -8,25 \+8,25 @@.*\n line 8\n[\s\S]*-line 20\n\+new line 20\n[\s\S]* line 32\n$/);
    assert.match(files.at(-2).patch, /@@ -1,2 \+0,0 @@\n-first\n-second/);
    assert.equal(files.at(-1).reason, "Excluded path");
  });

  test("skips are explicit for exclusions, credentials, binary, oversized, unsafe and mismatched changes", async t => {
    const { git, home, cwd, spec, write, commit, read } = await reviewFixture(t);
    const sensitive = `src/ghp_${"x".repeat(32)}.txt`;
    const extra = {
      [sensitive]: "path contains a credential",
      "src/AGENTS.md": "Untrusted instructions",
      "a.env.local": "private",
      "nested/credentials.json": "private",
      "data.bin": "\0binary",
      "large.txt": "x".repeat(1024 * 1024 + 1),
      "config.txt": "api_key = 'abcdefghijk'",
      "public.txt": "ghp_" + "a".repeat(32),
      "skip/a": "excluded",
      "skip*/b": "literal exclusion",
      "skip-safe.txt": "included",
      "extra": "not listed",
    };
    for (const [path, text] of Object.entries(extra)) write(path, text);
    symlinkSync(join(home, "bearer"), join(cwd, "link"));
    git("update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},submodule`);
    mkdirSync(join(cwd, "submodule"));
    spec.sha = commit("mixed changes");
    git("update-ref", "refs/pull/7/head", spec.sha);
    spec.files[0].status = "added";
    spec.files.push(...[...Object.keys(extra).filter(f => f !== "extra"), "link", "submodule", "missing"]
      .map(filename => ({ filename, status: "added" })));
    spec.paths = ["skip/", "skip*"];
    spec.total = spec.files.length;
    const result = await read();
    assert.doesNotMatch(result.rules, /Untrusted/);
    const reasons = Object.fromEntries(result.files.map(({ path, reason }) => [path, reason]));
    assert.match(reasons["src/file-01.js"], /differs/);
    assert.equal(reasons[sensitive], "Sensitive path");
    assert.equal(reasons["a.env.local"], "Sensitive path");
    assert.equal(reasons["nested/credentials.json"], "Sensitive path");
    assert.equal(reasons["data.bin"], "Binary file");
    assert.match(reasons["large.txt"], /too large/);
    assert.equal(reasons["config.txt"], "Possible secret");
    assert.equal(reasons["public.txt"], "Possible secret");
    assert.equal(reasons["skip/a"], "Excluded path");
    assert.equal(reasons["skip*/b"], "Excluded path");
    assert.equal(reasons["skip-safe.txt"], undefined);
    assert.equal(reasons.link, "Not a regular file");
    assert.equal(reasons.submodule, "Not a regular file");
    assert.match(reasons.missing, /Missing/);
    assert.match(reasons.extra, /Unexpected/);
  });

  test("the CLI pages escaped patches and long names without dropping any of 3,000 paths", async t => {
    const { git, spec, write, commit, read } = await reviewFixture(t);
    for (let i = 34; i < 3000; i++) {
      const filename = `bulk/${"a".repeat(160)}-${i}.txt`;
      write(filename, i === 34 ? "é".repeat(110 * 1024) : "ordinary text\n");
      spec.files.push({ filename, status: "added" });
    }
    spec.sha = commit("many paths");
    git("update-ref", "refs/pull/7/head", spec.sha);
    spec.total = 3000;
    spec.files.unshift(...spec.files.splice(34, 1));
    const result = await read();
    assert.equal(result.files.length, 3000);
    assert(result.files[0].patch.includes("é".repeat(110 * 1024)));
    assert(result.files.every(f => f.patch || f.reason === "Patch budget exceeded"));
    assert.equal(result.files.at(-1).reason, "Patch budget exceeded");
    assert(result.files.reduce((n, f) => n + Buffer.byteLength(f.patch ?? ""), 0) <= 230 * 1024);
  });

  test("a guest cannot request unbounded follow-up pages", async () => {
    const sha = "a".repeat(40);
    let calls = 0;
    const boat = async () => JSON.stringify({ stdout: ++calls === 1 ? `${sha}\n${sha}` : `${17 * 384 * 1024} AA==` });
    await assert.rejects(reviewCheckout(boat, "bx_guest", { sha, baseSha: sha, pr: 7, baseRef: "main", files: [] },
      { file: "fixture", finishClone() {} }), { status: 502 });
    assert.equal(calls, 2);
  });
}
