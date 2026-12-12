import { describe, expect, it } from "vitest";

import { mentionSpan } from "@/lib/mention";
import {
  acknowledgeFocus,
  mcpRowMatches,
  referenceOpensTab,
  settingsFocusFor,
  admitFiles, applyReference, referenceFromAnchor, REFERENCE_FRAGMENT, BOARD_FILE_MAX_BYTES, formatSize, groupReferences, parseReferenceHref, previewKind,
  rankReferences, referenceHref, referenceMarkdown, type BoardReference,
} from "./context";

const file = (name: string, size = 10) => ({ name, size });

describe("attachment limits", () => {
  it("takes up to ten files per message, counting those already pinned", () => {
    const { accepted, refused } = admitFiles(8, [file("a"), file("b"), file("c"), file("d")]);
    expect(accepted.map((f) => f.name)).toEqual(["a", "b"]);
    expect(refused.map((r) => r.name)).toEqual(["c", "d"]);
    expect(refused[0].reason).toBe("c wasn’t attached. A message holds 10 files.");
  });

  it("refuses a file over 100 MB on its own and keeps the rest", () => {
    const { accepted, refused } = admitFiles(0, [file("big.mov", BOARD_FILE_MAX_BYTES + 1), file("ok.mov", BOARD_FILE_MAX_BYTES)]);
    expect(accepted.map((f) => f.name)).toEqual(["ok.mov"]);
    expect(refused).toEqual([{ name: "big.mov", reason: "big.mov is over 100 MB, the most Board takes per file." }]);
  });

  it("lets a file of unknown size through for the server to judge", () => {
    expect(admitFiles(0, [{ name: "pasted.png" }]).accepted).toHaveLength(1);
  });

  it("says sizes the way the chip shows them", () => {
    expect([formatSize(512), formatSize(2048), formatSize(1.5 * 1024 * 1024), formatSize(42 * 1024 * 1024)]).toEqual(["512 B", "2 KB", "1.5 MB", "42 MB"]);
  });
});

describe("previews", () => {
  const at = { path: "/h/board/attachments/x" };
  it("draws images, videos and a PDF's first page, and a chip for everything else", () => {
    expect(previewKind({ ...at, name: "shot.png", type: "image/png" })).toBe("image");
    expect(previewKind({ ...at, name: "clip.mov", type: "video/quicktime" })).toBe("video");
    expect(previewKind({ ...at, name: "clip.mp4", type: "application/octet-stream" })).toBe("video");
    expect(previewKind({ ...at, name: "spec.pdf", type: "application/pdf", preview: "/h/x.preview.png" })).toBe("pdf");
    expect(previewKind({ ...at, name: "notes.zip", type: "application/zip" })).toBe("file");
  });

  it("falls back to a chip when nothing can be drawn", () => {
    expect(previewKind({ ...at, name: "spec.pdf", type: "application/pdf" })).toBe("file");
    expect(previewKind({ name: "shot.png", type: "image/png" })).toBe("file");
    expect(previewKind({ ...at, name: "logo.svg", type: "image/svg+xml" })).toBe("file");
  });
});

const refs: BoardReference[] = [
  { kind: "session", id: "s1", title: "Fix the login roadmap bug" },
  { kind: "page", id: "p1", title: "Q3 roadmap" },
  { kind: "issue", id: "CBN-12", title: "Roadmap review", link: "https://linear.app/c/issue/CBN-12" },
  { kind: "atom", id: "a1", title: "Buildie", detail: "@ada/buildie" },
  { kind: "canvas", id: "/p/canvases/Road.canvas.json", title: "Road", detail: "carbonhq" },
];

describe("picker search", () => {
  it("ranks a title starting with the query, then a word starting with it, then any match", () => {
    expect(rankReferences("road", refs).map((r) => r.id)).toEqual(["CBN-12", "/p/canvases/Road.canvas.json", "p1", "s1"]);
  });

  it("matches an Atom by its handle and drops what no longer matches", () => {
    expect(rankReferences("buildie", refs).map((r) => r.id)).toEqual(["a1"]);
    expect(rankReferences("ada/b", refs).map((r) => r.id)).toEqual(["a1"]);
    expect(rankReferences("zzz", refs)).toEqual([]);
  });

  it("groups matches by kind in the picker's order", () => {
    expect(groupReferences(rankReferences("", refs)).map((g) => g.kind)).toEqual(["page", "issue", "canvas", "session", "atom"]);
  });

  it("opens on # as well as @, and a pick writes the mention's link", () => {
    const text = "see #roa please";
    const span = mentionSpan(text, 8, "@#")!;
    expect(span).toMatchObject({ trigger: "#", query: "roa" });
    expect(mentionSpan("color #fff", 10, "@")).toBeNull();
    const next = applyReference(text, span, refs[1]);
    expect(next.text).toBe("see [Q3 roadmap](carbon://page/p1) please");
    expect(next.text[next.caret - 1]).toBe(" ");
  });
});

describe("chips", () => {
  it("round-trips a mention through its link", () => {
    const canvas = refs[4];
    expect(referenceMarkdown(canvas)).toBe("[Road](carbon://canvas/%2Fp%2Fcanvases%2FRoad.canvas.json)");
    expect(parseReferenceHref(referenceHref(canvas))).toEqual({ kind: "canvas", id: "/p/canvases/Road.canvas.json" });
    expect(parseReferenceHref(referenceHref(refs[2]))).toEqual({ kind: "issue", id: "CBN-12", url: "https://linear.app/c/issue/CBN-12" });
  });

  it("reads a chip back from the fragment the sanitizer lets through", () => {
    const href = referenceHref({ kind: "page", id: "p1" });
    expect(referenceFromAnchor(`${REFERENCE_FRAGMENT}${encodeURIComponent(href)}`)).toEqual({ kind: "page", id: "p1" });
    expect(referenceFromAnchor(`${REFERENCE_FRAGMENT}%E0%A4%A`)).toBeNull();
    expect(referenceFromAnchor("#carbon-page=x")).toBeNull();
  });

  it("keeps a title with brackets one link", () => {
    expect(referenceMarkdown({ kind: "page", id: "p", title: "Plan [draft]\nv2" })).toBe("[Plan \\[draft\\] v2](carbon://page/p)");
  });

  it("draws no chip for links Carbon never offered", () => {
    expect(parseReferenceHref("https://example.com")).toBeNull();
    expect(parseReferenceHref("carbon://shell/rm")).toBeNull();
    expect(parseReferenceHref("carbon://page/")).toBeNull();
    expect(parseReferenceHref("carbon://page/%E0%A4%A")).toBeNull();
    expect(parseReferenceHref("carbon://issue/X-1?url=javascript%3Aalert(1)")).toEqual({ kind: "issue", id: "X-1" });
  });
});

describe("chips that open Settings", () => {
  const mcp = (id: string) => ({ kind: "mcp" as const, id });
  const skill = (id: string) => ({ kind: "skill" as const, id });

  it("opens each MCP server and skill by its own key", () => {
    const github = settingsFocusFor(mcp("claude-user\ngithub"), null)!;
    const linear = settingsFocusFor(mcp("claude-user\nlinear"), github)!;
    expect([github.tab, github.key, linear.key]).toEqual(["mcp", "claude-user\ngithub", "claude-user\nlinear"]);
    const deploy = settingsFocusFor(skill("/s/deploy"), linear)!;
    const review = settingsFocusFor(skill("/s/review"), deploy)!;
    expect([deploy.tab, deploy.key, review.key]).toEqual(["skills", "/s/deploy", "/s/review"]);
    // Each click counts, so the same chip twice focuses its row again.
    expect(review.n).toBe(4);
    expect(settingsFocusFor({ kind: "page", id: "p" }, review)).toBeNull();
  });

  it("drops a request once shown, but never a newer one that replaced it", () => {
    const first = { tab: "skills" as const, key: "/s/deploy", n: 1 };
    const second = { tab: "mcp" as const, key: "claude-user\ngithub", n: 2 };
    expect(acknowledgeFocus(first, 1)).toBeNull();
    expect(acknowledgeFocus(second, 1)).toBe(second);
    expect(acknowledgeFocus(null, 1)).toBeNull();
  });

  it("tells two servers of one name apart by their source", () => {
    expect(mcpRowMatches("claude-user\ngithub", "claude-user", "github")).toBe(true);
    expect(mcpRowMatches("claude-user\ngithub", "codex-user", "github")).toBe(false);
    expect(mcpRowMatches("claude-user\ngithub", "claude-user", "linear")).toBe(false);
    // A chip posted before keys named their source still finds the server.
    expect(mcpRowMatches("github", "codex-user", "github")).toBe(true);
  });

  it("lets ⌘-click open in a tab only what lives on the Atoms page", () => {
    expect(["task", "thread", "session", "atom"].every(referenceOpensTab)).toBe(true);
    expect(["page", "issue", "canvas", "mcp", "skill"].some(referenceOpensTab)).toBe(false);
  });
});
