// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { UserAvatar } from "@/components/profile/ProfileMenu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useOwnerProfile } from "@/hooks/useOwnerProfile";
import type { BoardAuthor, BoardOwner, BoardPost, BoardTask } from "@/lib/board/types";
import { profileColor } from "@/lib/profileAvatar";
import { invoke, listen } from "@/lib/transport";

import { BoardComposer } from "./BoardComposer";
import { BoardOwnerContext } from "./BoardOwner";
import { BoardAvatar, BoardPostRow } from "./BoardPostRow";
import TaskDetail from "./tasks/TaskDetail";
import { BoardListRow } from "./views/BoardViewParts";

vi.mock("@/components/atoms/AtomAvatar", () => ({ default: () => <span data-atom-avatar /> }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(async () => []),
  listen: vi.fn(async () => () => {}),
  fileSrc: (path: string) => `asset://localhost${path}`,
}));

// A fictional owner: never the real user's name or photo.
const PHOTO = "data:image/png;base64,iVBORw0KGgo=";
const OWNER: BoardOwner = { handle: "ada", name: "Ada Okafor", avatar: PHOTO };
const BARE: BoardOwner = { ...OWNER, avatar: null };

// Names as the server writes them once a profile name is set.
const ownerAuthor: BoardAuthor = { kind: "owner", id: "ada", name: "Ada Okafor", handle: "@ada" };
const guest: BoardAuthor = { kind: "person", id: "guest-bea", name: "Bea", handle: "@guest-bea" };
const atom: BoardAuthor = { kind: "atom", id: "atom-1", name: "Buildie", handle: "@ada/buildie", via: "Ada Okafor" };

const post = (author: BoardAuthor, text = "Shipped.", extra: Partial<BoardPost> = {}): BoardPost => ({
  id: "p1", channel: "news", text, labels: {}, createdAt: "2026-12-09T17:00:00Z", author,
  replyCount: 0, replyAuthors: [], unread: false, reactions: [], links: [], ...extra,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  localStorage.clear();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.mocked(invoke).mockReset().mockImplementation(async () => []);
  vi.mocked(listen).mockReset().mockImplementation(async () => () => {});
});

async function render(node: ReactNode, owner: BoardOwner | null = OWNER) {
  await act(async () => root.render(<TooltipProvider><BoardOwnerContext value={owner ?? undefined}>{node}</BoardOwnerContext></TooltipProvider>));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
}

const byline = () => host.querySelector(".board-post-byline")?.textContent;

it("draws the owner's post with their photo and display name", async () => {
  await render(<BoardPostRow post={post(ownerAuthor)} />);
  expect(host.querySelector("article")?.getAttribute("aria-label")).toBe("Post by Ada Okafor");
  expect(byline()).toContain("Ada Okafor");
  expect(host.querySelector<HTMLImageElement>("[role=img][aria-label='Ada Okafor'] img")?.src).toBe(PHOTO);
  expect(host.querySelector(".board-person")).toBeNull();
});

it("draws initials on the name's fill when the owner has no photo, as the rail does", async () => {
  await render(<>
    <BoardPostRow post={post(ownerAuthor)} />
    <UserAvatar profile={{ name: BARE.name, avatar: null }} className="rail" />
  </>, BARE);
  const board = host.querySelector<HTMLElement>("article [role=img]")!;
  const rail = host.querySelector<HTMLElement>(".rail")!;
  expect(board.textContent).toBe("AO");
  expect(rail.textContent).toBe("AO");
  expect(board.querySelector("img")).toBeNull();
  // happy-dom drops a `color-mix()` it cannot parse, so compare the two styles rather than reading a colour.
  expect(board.style.backgroundColor).toBe(rail.style.backgroundColor);
  expect(profileColor(BARE.name)).toBe(profileColor("ada okafor"));
});

it("keeps the Atom's own avatar on its post, with the server's via", async () => {
  await render(<BoardPostRow post={post(atom)} />);
  expect(byline()).toContain("Buildie");
  expect(byline()).toContain("via Ada Okafor");
  expect(host.querySelector("[data-atom-avatar]")).not.toBeNull();
});

it("leaves a guest's post as it was", async () => {
  await render(<BoardPostRow post={post(guest)} />);
  expect(byline()).toContain("Bea");
  expect(host.querySelector(".board-person")?.textContent).toBe("B");
  expect(host.querySelector("img")).toBeNull();
});

it("keeps the old look when the server sends no owner", async () => {
  await render(<BoardPostRow post={post({ ...ownerAuthor, name: "ada" })} />, null);
  expect(byline()).toContain("ada");
  expect(host.querySelector(".board-person")?.textContent).toBe("A");
});

it("draws the owner in a thread's reply avatars", async () => {
  await render(<span className="board-reply-avatars">
    {[ownerAuthor, guest].map((author) => <BoardAvatar key={author.id} author={author} size={14} />)}
  </span>);
  const [mine, theirs] = host.querySelectorAll<HTMLElement>(".board-reply-avatars > *");
  expect(mine.querySelector("img")?.src).toBe(PHOTO);
  expect(theirs.textContent).toBe("B");
});

it("keeps the @handle of a mention of the owner and adds their avatar", async () => {
  await render(<BoardPostRow post={post(guest, "Over to @ada and @ada/buildie.")} />);
  const chip = host.querySelector<HTMLElement>(".board-owner-mention")!;
  expect(chip.querySelector(".sr-only")?.textContent).toBe(" (Ada Okafor)");
  expect(chip.textContent).toBe("@ada (Ada Okafor)");
  expect(chip.querySelector("img")?.src).toBe(PHOTO);
  const handle = (m: Element) => [...m.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join("");
  expect([...host.querySelectorAll(".board-link-ink")].map(handle)).toEqual(["@ada", "@ada/buildie"]);
});

it("redraws a mention of the owner when their profile changes", async () => {
  const shown = <BoardPostRow post={post(guest, "Over to @ada.")} />;
  await render(shown);
  await render(shown, { ...BARE, name: "Ada Lin" });
  const chip = host.querySelector<HTMLElement>(".board-owner-mention")!;
  expect(chip.querySelector(".sr-only")?.textContent).toBe(" (Ada Lin)");
  expect(chip.querySelector("img")).toBeNull();
  expect(chip.querySelector("[aria-hidden=true]")?.textContent).toBe("A"); // one letter at 14px
});

it("draws the chip once the owner arrives after the message", async () => {
  const shown = <BoardPostRow post={post(guest, "Over to @ada.")} />;
  await render(shown, null);
  expect(host.querySelector(".board-owner-mention")).toBeNull();
  await render(shown);
  expect(host.querySelector(".board-owner-mention .sr-only")?.textContent).toBe(" (Ada Okafor)");
});

it("lets the keyboard reach the owner mention's display name", async () => {
  await render(<BoardPostRow post={post(guest, "Over to @ada.")} />);
  const chip = host.querySelector<HTMLElement>(".board-owner-mention")!;
  expect(chip.tabIndex).toBe(0);
  expect(chip.hasAttribute("title")).toBe(false);
  // The avatar is decoration beside the handle; the name is in the chip's own text.
  expect(chip.querySelector("[aria-hidden=true]")).not.toBeNull();
  await act(async () => { chip.focus(); });
  expect(document.querySelector("[role=tooltip]")?.textContent).toBe("Ada Okafor");
});

it("draws the owner's avatar in Inbox and Threads rows", async () => {
  await render(<ul><BoardListRow post={post(ownerAuthor)} selected={false} onOpen={() => {}} /></ul>);
  expect(host.querySelector("img")?.src).toBe(PHOTO);
  expect(host.querySelector(".sr-only")?.textContent).toContain("Ada Okafor");
});

it("offers the owner in the mention picker by display name and handle", async () => {
  await render(<BoardComposer placeholder="Message" draftKey="owner-test" mentions={[
    { id: "atom-1", name: "Buildie", handle: "@ada/buildie", role: "Builds", wakes: true },
  ]} onSend={async () => {}} />);
  const box = host.querySelector("textarea")!;
  await act(async () => {
    box.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "@okaf");
    box.setSelectionRange(5, 5);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const options = [...host.querySelectorAll("[role=option]")];
  expect(options.map((o) => o.textContent)).toEqual(["Ada Okafor@ada"]);
  expect(options[0].querySelector("img")?.src).toBe(PHOTO);
  await act(async () => { (options[0] as HTMLElement).click(); });
  expect(box.value).toBe("@ada ");
});

it("draws the owner as a task's creator, claimant and history author", async () => {
  const task: BoardTask = {
    id: "41", channel: "news", state: "claimed", labels: {}, blocks: [], blockedBy: [], title: "Ship it", text: "Ship it",
    claim: { actor: "local:user:ada", name: "Ada Okafor", leaseEndsAt: "2026-12-09T18:30:00Z" },
    createdBy: ownerAuthor, createdAt: "2026-12-09T17:00:00Z",
  };
  const history = [post(ownerAuthor, "Claimed by Ada Okafor · claim 41@1", { id: "42" }), post(atom, "Lease renewed", { id: "43" })];
  await render(<TaskDetail task={task} tasks={new Map()} looks={new Map()} now={Date.parse("2026-12-09T18:00:00Z")}
    history={history} onClose={() => {}} onSelectTask={() => {}} onAction={async () => {}} />);
  const properties = host.querySelector(".board-task-properties")!.textContent!;
  expect(properties).toContain("Claimed byAda Okafor");
  expect(properties).toContain("Ada Okafor ·");
  expect(host.querySelectorAll(".board-task-properties img")).toHaveLength(2);
  const rows = host.querySelectorAll(".board-task-history > li");
  expect(rows[0].querySelector("img")?.src).toBe(PHOTO);
  expect(rows[1].querySelector("img")).toBeNull();
});

it("updates the rail live when another client changes the profile", async () => {
  const handlers = new Map<string, (event: { server: string; payload: unknown }) => void>();
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    handlers.set(name, handler as never);
    return () => {};
  });
  let server = { name: "Ada Okafor", avatar: null as string | null };
  vi.mocked(invoke).mockImplementation(async (cmd) => cmd === "board_owner_profile" ? server : []);
  function Rail() {
    const [profile] = useOwnerProfile();
    return <UserAvatar profile={profile} className="rail" />;
  }
  await render(<Rail />);
  expect(host.querySelector(".rail")?.textContent).toBe("AO");

  server = { name: "Ada Okafor", avatar: PHOTO };
  await act(async () => handlers.get("board_changed")!({ server: "local", payload: { channels: ["news"] } }));
  expect(host.querySelector(".rail img")).toBeNull();
  await act(async () => handlers.get("board_changed")!({ server: "local", payload: { channels: [] } }));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(host.querySelector<HTMLImageElement>(".rail img")?.src).toBe(PHOTO);
});
