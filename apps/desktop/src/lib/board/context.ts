/// What a Board message carries beside its words: files, and mentions of Carbon
/// things. Pure, so the composer's limits, the previews it picks, the picker's
/// ranking and the chips a post draws are tested without a DOM.
import type { MentionSpan } from "@/lib/mention";

/// Board's limits, stated again from engine.rs so the composer refuses a file
/// before anything is copied.
export const BOARD_FILES_PER_MESSAGE = 10;
export const BOARD_FILE_MAX_BYTES = 100 * 1024 * 1024;

/// A file on a post or pinned to the composer. `path` and `preview` are where
/// the server keeps its bytes and a PDF's first page, on this Mac.
export type BoardFile = {
  id: string;
  name: string;
  type: string;
  size: number;
  path?: string;
  preview?: string;
};

/// What `board_attach` answers per path: the stored file, or why not.
export type BoardAttachAnswer = (BoardFile & { source: string }) | { path: string; error: string };

export type Refusal = { name: string; reason: string };

export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1).replace(/\.0$/, "") : Math.round(mb)} MB`;
}

/// Which of `incoming` fit beside the `pinned` already on the message, in order,
/// and why each other one does not. A file over the size limit is refused on its
/// own; once the count is reached, every file after it is.
export function admitFiles<T extends { name: string; size?: number }>(pinned: number, incoming: readonly T[]): { accepted: T[]; refused: Refusal[] } {
  const accepted: T[] = [];
  const refused: Refusal[] = [];
  for (const file of incoming) {
    if (file.size !== undefined && file.size > BOARD_FILE_MAX_BYTES) {
      refused.push({ name: file.name, reason: `${file.name} is over 100 MB, the most Board takes per file.` });
    } else if (pinned + accepted.length >= BOARD_FILES_PER_MESSAGE) {
      refused.push({ name: file.name, reason: `${file.name} wasn’t attached. A message holds ${BOARD_FILES_PER_MESSAGE} files.` });
    } else {
      accepted.push(file);
    }
  }
  return { accepted, refused };
}

export type PreviewKind = "image" | "video" | "pdf" | "file";

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const VIDEO = /\.(mp4|m4v|mov|webm)$/i;

/// How a file draws: an image as a thumbnail, a video as a player, a PDF as its
/// first page when the server drew one, and anything else as a chip. SVG is a
/// chip on purpose: an image tag would run none of its script, but neither
/// would a chip, and a chip cannot mislead.
export function previewKind(file: Pick<BoardFile, "name" | "type" | "path" | "preview">): PreviewKind {
  if (!file.path) return "file";
  const type = file.type.toLowerCase();
  if (type === "image/svg+xml") return "file";
  if (type.startsWith("image/") || (type === "application/octet-stream" && IMAGE.test(file.name))) return "image";
  if (type.startsWith("video/") || (type === "application/octet-stream" && VIDEO.test(file.name))) return "video";
  if ((type === "application/pdf" || /\.pdf$/i.test(file.name)) && file.preview) return "pdf";
  return "file";
}

export const REFERENCE_KINDS = ["page", "issue", "task", "thread", "canvas", "mcp", "skill", "session", "atom"] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

export const REFERENCE_LABELS: Record<ReferenceKind, string> = {
  page: "Pages",
  issue: "Issues",
  task: "Board tasks",
  thread: "Board threads",
  canvas: "Canvases",
  mcp: "MCP servers",
  skill: "Skills",
  session: "Sessions",
  atom: "Atoms",
};

/// One Carbon thing, as `board_references` lists it.
export type BoardReference = {
  kind: ReferenceKind;
  id: string;
  title: string;
  detail?: string;
  link?: string;
};

const SCHEME = "carbon://";

/// The link a mention travels as. An issue carries its URL, since a chip must
/// open one without asking the tracker again.
export function referenceHref(ref: Pick<BoardReference, "kind" | "id" | "link">): string {
  const url = ref.kind === "issue" && ref.link && /^https?:\/\//i.test(ref.link) ? `?url=${encodeURIComponent(ref.link)}` : "";
  return `${SCHEME}${ref.kind}/${encodeURIComponent(ref.id)}${url}`;
}

/// `[Title](carbon://kind/id)`, with brackets in the title escaped so the link
/// stays one link however the title reads.
export function referenceMarkdown(ref: BoardReference): string {
  const title = (ref.title.trim() || ref.id).replace(/[\\[\]]/g, (c) => `\\${c}`).replace(/\s+/g, " ");
  return `[${title}](${referenceHref(ref)})`;
}

export type ParsedReference = { kind: ReferenceKind; id: string; url?: string };

/// What a mention's link becomes on its way through the Markdown sanitizer,
/// which keeps a fragment and drops a `carbon://` href.
export const REFERENCE_FRAGMENT = "#carbon-ref=";

/// A mention read back from a rendered link: the fragment the sanitizer passed,
/// or the `carbon://` link itself.
export function referenceFromAnchor(href: string | undefined): ParsedReference | null {
  if (href?.startsWith(REFERENCE_FRAGMENT)) {
    try {
      return parseReferenceHref(decodeURIComponent(href.slice(REFERENCE_FRAGMENT.length)));
    } catch {
      return null;
    }
  }
  return parseReferenceHref(href);
}

/// A chip's target read back from its link, or `null` for anything else. Only
/// kinds Carbon offers, and only a web URL for an issue, so a hand-written link
/// cannot make a chip open something else.
export function parseReferenceHref(href: string | undefined): ParsedReference | null {
  if (!href?.startsWith(SCHEME)) return null;
  const rest = href.slice(SCHEME.length);
  const [path, query = ""] = rest.split("?", 2);
  const slash = path.indexOf("/");
  if (slash < 0) return null;
  const kind = path.slice(0, slash) as ReferenceKind;
  if (!REFERENCE_KINDS.includes(kind)) return null;
  let id: string;
  try {
    id = decodeURIComponent(path.slice(slash + 1));
  } catch {
    return null;
  }
  if (!id) return null;
  const raw = new URLSearchParams(query).get("url");
  const url = raw && /^https?:\/\//i.test(raw) ? raw : undefined;
  return { kind, id, ...(url && { url }) };
}

/// The picker's order for `query`: a title starting with it first, then one
/// with a word starting with it, then any other match, each keeping the kinds'
/// order. Whatever the server sent that no longer matches the text typed since
/// is dropped, so the list never lags the query.
export function rankReferences(query: string, refs: readonly BoardReference[]): BoardReference[] {
  const q = query.trim().toLowerCase();
  const kindOrder = (ref: BoardReference) => REFERENCE_KINDS.indexOf(ref.kind);
  const score = (ref: BoardReference) => {
    if (!q) return 0;
    const title = ref.title.toLowerCase();
    if (title.startsWith(q)) return 0;
    if (title.split(/[\s/_.-]+/).some((word) => word.startsWith(q))) return 1;
    if (title.includes(q)) return 2;
    if (`${ref.detail ?? ""} ${ref.id}`.toLowerCase().includes(q)) return 3;
    return -1;
  };
  return refs
    .map((ref, index) => ({ ref, index, score: score(ref) }))
    .filter(({ score }) => score >= 0)
    .sort((a, b) => a.score - b.score || kindOrder(a.ref) - kindOrder(b.ref) || a.index - b.index)
    .map(({ ref }) => ref);
}

/// Each kind's matches, in `REFERENCE_KINDS` order, for a grouped picker.
export function groupReferences(refs: readonly BoardReference[]): { kind: ReferenceKind; refs: BoardReference[] }[] {
  return REFERENCE_KINDS
    .map((kind) => ({ kind, refs: refs.filter((ref) => ref.kind === kind) }))
    .filter((group) => group.refs.length > 0);
}

/// Replaces the `@`/`#` token being typed with the mention's link and one space.
export function applyReference(text: string, span: MentionSpan, ref: BoardReference): { text: string; caret: number } {
  const head = text.slice(0, span.start) + referenceMarkdown(ref);
  const tail = text.slice(span.end);
  return { text: head + (tail.startsWith(" ") ? tail : ` ${tail}`), caret: head.length + 1 };
}

/// The Settings entry an MCP or skill chip opens: an MCP server by its source and name,
/// the key Settings' row carries, and a skill by its path.
export type SettingsFocus = { tab: "mcp" | "skills"; key: string; n: number };

/// Where a chip of `ref`'s kind lands in Settings. `n` counts clicks, so opening the same
/// chip twice focuses its row again.
export function settingsFocusFor(ref: ParsedReference, previous: SettingsFocus | null): SettingsFocus | null {
  if (ref.kind !== "mcp" && ref.kind !== "skill") return null;
  return { tab: ref.kind === "mcp" ? "mcp" : "skills", key: ref.id, n: (previous?.n ?? 0) + 1 };
}

/// `current` once request `n` was carried out: gone if it is still the one asked for, kept
/// if a newer click replaced it meanwhile.
export function acknowledgeFocus(current: SettingsFocus | null, n: number): SettingsFocus | null {
  return current?.n === n ? null : current;
}

/// Whether the MCP row of `name` in source `sourceId` is the one `key` names. Two files can
/// each hold a server of one name, so a key names its source too; a chip posted before
/// keys did carries the bare name and matches every row of it.
export function mcpRowMatches(key: string, sourceId: string, name: string): boolean {
  return key.includes("\n") ? key === `${sourceId}\n${name}` : key === name;
}

/// The Atoms view a mentioned Board task or thread opens: its channel, with it open.
export function referencedThreadView(root: { channel: string; id: string }) {
  return { kind: "board" as const, route: { kind: "channel" as const, path: root.channel, thread: root.id } };
}

/// Chips whose target is on the Atoms page, so ⌘- and middle-click can open them in a tab.
export function referenceOpensTab(kind: string): boolean {
  return kind === "task" || kind === "thread" || kind === "session" || kind === "atom";
}
