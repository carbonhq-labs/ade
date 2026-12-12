#!/usr/bin/env node
// Deploys the site and the docs to Cloudflare Workers: the failover for when
// Vercel cannot deploy. Run from the repo root as `pnpm deploy:cloudflare`.
// What it is for and how the domain is switched: apps/web/CLOUDFLARE.md.
//
// Flags: --allow-dirty deploys uncommitted changes too; --site-only skips the
// docs and reuses the docs worker already deployed.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const web = path.resolve(import.meta.dirname, "..");
const docs = path.resolve(web, "../docs");
const wrangler = path.join(web, "node_modules/.bin/wrangler");
const opennext = path.join(web, "node_modules/.bin/opennextjs-cloudflare");
const args = new Set(process.argv.slice(2));

function run(command, commandArgs, options = {}) {
  console.log(`\n$ ${path.basename(command)} ${commandArgs.join(" ")}`);
  const result = spawnSync(command, commandArgs, { stdio: "inherit", ...options });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/// Runs a command, echoing its output, and returns that output for parsing.
function capture(command, commandArgs, options = {}) {
  console.log(`\n$ ${path.basename(command)} ${commandArgs.join(" ")}`);
  // spawnSync kills the child past maxBuffer, 1 MiB by default; an upload lists every file.
  const result = spawnSync(command, commandArgs, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout + result.stderr;
}

const git = (...gitArgs) => execFileSync("git", gitArgs, { cwd: web, encoding: "utf8" }).trim();
if (git("status", "--porcelain") && !args.has("--allow-dirty")) {
  console.error("Uncommitted changes. Commit them, or pass --allow-dirty to deploy them anyway.");
  process.exit(1);
}
console.log(`Deploying ${git("rev-parse", "--short", "HEAD")} (${git("rev-parse", "--abbrev-ref", "HEAD")}) to Cloudflare.`);

let docsOrigin;
if (args.has("--site-only")) {
  docsOrigin = process.env.DOCS_ORIGIN;
  if (!docsOrigin) {
    console.error("--site-only needs DOCS_ORIGIN, the docs worker's address from an earlier deploy.");
    process.exit(1);
  }
} else {
  run("pnpm", ["build"], { cwd: docs });
  // Blume writes its header rules for the docs served under /docs; this worker
  // serves them from its root.
  const headersFile = path.join(docs, "dist/_headers");
  writeFileSync(headersFile, readFileSync(headersFile, "utf8").replace(/^\/docs(?=\/|$)/gm, ""));
  const output = capture(wrangler, ["deploy"], { cwd: docs });
  docsOrigin = output.match(/https:\/\/carbon-docs\.[a-z0-9-]+\.workers\.dev/)?.[0];
  if (!docsOrigin) {
    console.error("Deployed the docs but found no workers.dev address in wrangler's output.");
    process.exit(1);
  }
}

// DOCS_ORIGIN is read at build time: next.config.ts turns it into the /docs rewrite.
const env = { ...process.env, DOCS_ORIGIN: docsOrigin };
run(opennext, ["build"], { cwd: web, env });

// Next's hashed files never change under one name, which Cloudflare cannot know
// without being told; Vercel sends the same header for them.
writeFileSync(
  path.join(web, ".open-next/assets/_headers"),
  "/_next/static/*\n  Cache-Control: public, max-age=31536000, immutable\n",
);

run(opennext, ["deploy"], { cwd: web, env });
console.log(`\nDocs: ${docsOrigin}\nSite: deployed as the carbon-web worker; see the address above.`);
