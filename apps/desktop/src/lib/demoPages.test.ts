import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const demoDir = fileURLToPath(new URL("../../demo/", import.meta.url));

// These mount the real app, which owns its scrolling. Every other demo page
// is a fragment and cannot scroll until `<html>` carries `data-demo`.
const MOUNTS_THE_APP = new Set(["new-task-home.html", "render-perf.html", "servers.html"]);

function htmlMissingDataDemo(html: string): boolean {
  const tag = html.match(/<html\b[^>]*>/i);
  return tag === null || !/\bdata-demo\b/.test(tag[0]);
}

describe("demo pages", () => {
  it("sets data-demo on <html> so the page can scroll", () => {
    const missing = readdirSync(demoDir)
      .filter((name) => name.endsWith(".html") && !MOUNTS_THE_APP.has(name))
      .filter((name) => htmlMissingDataDemo(readFileSync(join(demoDir, name), "utf8")));
    expect(
      missing,
      "Add data-demo to <html>. The app pins html, body and #root with overflow hidden, so a demo page without it cannot scroll. A page that mounts the whole app is the exception, and it has to say so.",
    ).toEqual([]);
  });

  it("keeps the whole-app exception named in the page", () => {
    for (const name of MOUNTS_THE_APP) {
      const html = readFileSync(join(demoDir, name), "utf8");
      expect(html, `${name} mounts the app; say so next to the missing data-demo`).toMatch(
        /mounts the whole app/,
      );
    }
  });
});
