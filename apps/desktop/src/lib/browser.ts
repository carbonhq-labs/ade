import { IS_MAC, IS_WINDOWS } from "@/lib/platform";
import { invoke, listen, LOCAL, serverOfSession } from "@/lib/transport";
import { DOING } from "@/lib/browserVerbs";
import { useEffect, useSyncExternalStore, type CSSProperties } from "react";

import { readLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "@/lib/channel";
import { pushClosedTab } from "@/lib/tabOrder";
import type { BrowserVisit } from "@/lib/history";
import type { AnnotationInput, ChromiumStatus } from "@/types/events";
import { zoomLevel } from "@/lib/zoom";

/// The in-app browser's frontend half: tabs per session as the backend
/// reports them, and the one rule about who presents the native view.
///
/// Chromium draws straight into the window above the webview, so React
/// cannot compose it. Two panes can show a session's browser — the Browser
/// tab and the right panel's Live slot — and each *claims* the view with its
/// rect; the highest-priority live claim wins and its rect goes to Rust. No
/// claim, or a modal open, hides the view.

export type BrowserTab = {
  id: number;
  url: string;
  title: string;
  favicon: string;
  loading: boolean;
  active: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /// The main frame's last load failure, from Chromium's own words.
  error: string | null;
  /// The colour at the top of the page, `rgb(r, g, b)`. Absent from the
  /// headless server and until the first page finishes loading.
  background?: string | null;
};

const EMPTY: BrowserTab[] = [];
const tabsBySession = new Map<string, BrowserTab[]>();
const fetched = new Set<string>();
const { emit: notify, subscribe } = channel<void>();
let started = false;

function start() {
  if (started) return;
  started = true;
  // A reloaded frontend knows of no page on screen, but the one the last load
  // placed is still up — and nothing here would ever hide it. Before any
  // claim, so a pane presenting next is laid out after this.
  void invoke("browser_layout", {
    sessionId: "",
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    visible: false,
    hole: null,
  }).catch(() => undefined);
  void listen<{ sessionId: string; tabs: BrowserTab[] }>("browser_tabs", (e) => {
    const { sessionId, tabs } = e.payload;
    // A tab arriving is what the new tab on screen was waiting for, whoever
    // opened it — the URL bar, a link in the chat, a popup. It becomes that
    // page; the other blank tabs stay where they are.
    if (tabs.length > (tabsBySession.get(sessionId)?.length ?? 0)) {
      // The blank that asked for it, where one did: the reader may have moved
      // to another blank while Chromium was making the page.
      const b = blanks.get(sessionId);
      const from = submitted.get(sessionId) ?? b?.active ?? null;
      submitted.delete(sessionId);
      if (b && from !== null && b.ids.includes(from)) {
        drafts.delete(`${sessionId}:blank:${from}`);
        blanks.set(sessionId, {
          ids: b.ids.filter((id) => id !== from),
          active: b.active === from ? null : b.active,
        });
      }
      openErrors.delete(sessionId);
      opening.delete(sessionId);
    }
    const before = activeTabOf(sessionId);
    tabsBySession.set(sessionId, tabs);
    learnIcons(tabs);
    fetched.add(sessionId);
    if (activeTabOf(sessionId) !== before) coverMoved(sessionId);
    notify();
  });
  void listen<{ sessionId: string; annotations: AnnotationInput[] | null }>("browser_annotate", (e) => {
    const { sessionId, annotations } = e.payload;
    if (annotations === null) {
      picking.delete(sessionId);
      notify();
    } else if (annotations.length) {
      annotateHandler?.(sessionId, annotations);
    }
  });
  // A ⌘-chord pressed inside the page that the page left alone, or one the
  // app reserves (cef.rs, `APP_FIRST`). Chromium's view has focus, so the
  // document never saw the key; re-raise it as a synthetic event, which is
  // all `useHotkey` needs. Shifted letters arrive upper-cased, as a real
  // event carries them.
  void listen<{ key: string; code: string; shift: boolean; alt: boolean; ctrl: boolean; meta?: boolean }>("cef_key", (e) => {
    const { key, code, shift, alt, ctrl, meta = IS_MAC } = e.payload;
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: shift && key.length === 1 ? key.toUpperCase() : key,
        code,
        metaKey: meta,
        shiftKey: shift,
        altKey: alt,
        ctrlKey: IS_WINDOWS || ctrl,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  // `carbon browser screenshot` opening and closing its shutter. The view
  // hides for the shot and the page's own still stands in its place, so the
  // reflow the capture needs happens where nobody is looking. Nothing is
  // drawn on top of that still: it is the page pixel for pixel, so the
  // whole shot is invisible, which is the point.
  void listen<{ sessionId: string; tab: number; shooting: boolean; shot: number }>("browser_shooting", (e) => {
    const { sessionId, tab, shooting: on } = e.payload;
    // Keyed by shot, not session: a screenshot of another tab mid-recording
    // must neither close the recording's cover nor be swallowed by it.
    if (on) shooting.set(e.payload.shot, { sessionId, tab });
    else shooting.delete(e.payload.shot);
    // Only an opening names the newest shot. A recording's close can land
    // mid-screenshot, and its older number would be what that hide acks.
    if (on) shot = e.payload.shot;
    const winner = presenter();
    // Nothing of this tab's page is on screen, so there is no reflow to hide
    // and nothing to wait for. Answered before `present`, which in that case
    // does no work and would leave the shot waiting on a hide that is never
    // going to happen.
    if (on && (!shown || winner?.sessionId !== sessionId || activeTabOf(sessionId) !== tab)) shutterReady(shot);
    present();
    notify();
  });
  void listen<{ run: number; tab: number | null; verb: string | null }>("browser_driven", (e) => {
    const { run, tab, verb } = e.payload;
    // Worded after the newest verb still running, so one ending under
    // another hands the tooltip back to the one still going.
    const mark = (id: number, runs: Map<number, string>) => {
      clearTimeout(driven.get(id)?.timer);
      driven.set(id, {
        runs,
        doing: [...runs.values()].at(-1) ?? "Agent is using this tab",
        // A running verb is held until its closing send; the cap is only for
        // one that never arrives, which would otherwise leave the orb forever.
        timer: setTimeout(
          () => {
            driven.delete(id);
            notify();
          },
          runs.size ? RUNNING_CAP : DRIVEN_HOLD,
        ),
      });
    };
    if (verb && tab !== null) {
      mark(tab, new Map(driven.get(tab)?.runs).set(run, `Agent is ${DOING[verb] ?? "using this tab"}`));
    } else {
      // Ends this run's marks wherever they are — a tab it opened that the
      // reader then left included — and nothing another run still holds.
      for (const [id, m] of driven) if (m.runs.delete(run)) mark(id, m.runs);
      if (tab !== null && !driven.get(tab)?.runs.size) mark(tab, new Map());
    }
    notify();
  });
  void listen<{ sessionId: string; tab: number; recording: boolean }>("browser_recording", (e) => {
    const { sessionId, tab, recording: on } = e.payload;
    if (on) recording.set(sessionId, { tab, since: Date.now() });
    else if (recording.get(sessionId)?.tab === tab) recording.delete(sessionId);
    notify();
  });
  // Whether Chromium is on disk yet. The first read fails in a build without
  // the browser, which leaves `null` and both surfaces silent. The listener
  // is *awaited* before the snapshot is asked for, and the snapshot dropped
  // if an event landed meanwhile: a download finishing inside the round trip
  // is otherwise put back to "downloading" by the older answer, with nothing
  // later to correct it.
  void (async () => {
    let events = 0;
    await listen<ChromiumStatus>("chromium_status", (e) => {
      events++;
      setChromium(e.payload);
    });
    const seen = events;
    const status = await invoke<ChromiumStatus>("chromium_status").catch(() => null);
    if (status && events === seen) setChromium(status);
  })();
  // Radix puts `pointer-events: none` on body while a modal is open — a
  // menu as much as a dialog — and the native view would sit over one that
  // lands on it. `childList` is a submenu portalling in later. The judging
  // is deferred two frames, since the popper is placed a moment after the
  // style lands and an unplaced menu measures off-screen.
  new MutationObserver(() => {
    const blocked = document.body.style.pointerEvents === "none";
    if (blocked !== modalOpen) {
      modalOpen = blocked;
      occluded = null;
      present();
    }
    judgeSoon();
  }).observe(document.body, { attributes: true, attributeFilter: ["style"], childList: true });
}

/// Two frames on, so a popper just portalled in has been placed. Called
/// from every change that could put the view under something: the body
/// mutation, and a claim landing or moving while a modal is already up.
function judgeSoon() {
  if (modalOpen && !occluded) requestAnimationFrame(() => requestAnimationFrame(judgeOcclusion));
}

/// What a modal puts on screen: menus in their popper wrapper, dialogs by
/// their full-window overlay. Anything else open is taken to cover the view.
const OPEN_SURFACES = '[data-radix-popper-content-wrapper], [data-slot$="-overlay"]';

/// Hides the view only where something open lands on it, so a menu opened
/// elsewhere leaves the page live and untouched — the swap to a picture is
/// visible on its own. Escalates only: a submenu closing does not bring the
/// view back under the menu that stays.
function judgeOcclusion() {
  if (!modalOpen || occluded) return;
  const view = presenter()?.rect;
  if (!view) return;
  const open = [...document.querySelectorAll(OPEN_SURFACES)];
  occluded =
    open.length === 0 ||
    open.some((el) => {
      const r = el.getBoundingClientRect();
      return r.left < view.right && r.right > view.left && r.top < view.bottom && r.bottom > view.top;
    });
  present();
}

function fetchTabs(sessionId: string) {
  if (fetched.has(sessionId)) return;
  fetched.add(sessionId);
  void invoke<BrowserTab[]>("browser_tabs", { sessionId })
    .then((tabs) => {
      tabsBySession.set(sessionId, tabs);
      learnIcons(tabs);
      notify();
    })
    .catch(() => fetched.delete(sessionId));
}

/// `null` until the session's first read answers, so a caller acting on a
/// tab *appearing* can tell one from the list just being learned.
export function useBrowserTabs(sessionId: string | null): BrowserTab[] | null {
  start();
  if (sessionId) fetchTabs(sessionId);
  return useSyncExternalStore(subscribe, () =>
    sessionId ? (tabsBySession.get(sessionId) ?? null) : EMPTY,
  );
}

/// Why the last open in a session failed, or `null`. Held here rather than
/// in the pane, so every route that opens — the URL bar, a local server
/// row, a link in the chat — reports through one place, and the next open
/// or a dismissed new tab clears it.
const openErrors = new Map<string, string>();

export function useOpenError(sessionId: string): string | null {
  return useSyncExternalStore(subscribe, () => openErrors.get(sessionId) ?? null);
}

/// For a caller that answers a failed open some other way — the link
/// opener falls back to the system browser — so the pane does not later
/// report a failure that was already handled.
export function clearOpenError(sessionId: string) {
  openErrors.delete(sessionId);
  notify();
}

/// `fromBlank` is the blank tab the URL was typed into, which the page
/// replaces when it arrives.
export function openInBrowser(sessionId: string, url: string, newTab = false, fromBlank?: number | null) {
  openErrors.delete(sessionId);
  if (fromBlank != null) submitted.set(sessionId, fromBlank);
  // A page loading into a tab already there draws its address from Rust at
  // once; one that has to be made first has no tab to draw it on yet.
  // Owned by the blank the page will replace, the same pick the tab's arrival makes.
  if (newTab || !tabsBySession.get(sessionId)?.some((t) => t.active)) {
    opening.set(sessionId, { url, blank: fromBlank ?? blanks.get(sessionId)?.active ?? null });
  }
  notify();
  return invoke("browser_open", { sessionId, url, newTab }).catch((e: unknown) => {
    if (submitted.get(sessionId) === fromBlank) submitted.delete(sessionId);
    if (opening.get(sessionId)?.url === url) opening.delete(sessionId);
    openErrors.set(sessionId, String(e));
    notify();
    throw e;
  });
}

/// Opens `url` in a new tab left unlit, as ⌘-click does in a browser. Draws
/// no pending tab, since that stands in for the lit one and would flash over
/// the page the reader stayed on.
export function openInBackground(sessionId: string, url: string) {
  openErrors.delete(sessionId);
  notify();
  return invoke("browser_open", { sessionId, url, newTab: true, background: true }).catch((e: unknown) => {
    openErrors.set(sessionId, String(e));
    notify();
    throw e;
  });
}

/// Marks the tab active here at once, ahead of the event saying so, or a
/// second ⌘⇧→ pressed before it lands steps from the tab it just left.
export function activateTab(sessionId: string, id: number) {
  const held = tabsBySession.get(sessionId);
  if (held?.some((t) => t.id === id)) {
    tabsBySession.set(sessionId, held.map((t) => ({ ...t, active: t.id === id })));
    notify();
  }
  // Activated first: a shot it releases must find its tab already out of the
  // pane, and both calls run on the main thread in the order sent.
  const done = invoke("browser_activate", { sessionId, id });
  coverMoved(sessionId);
  return done;
}

/// The session's active tab as this side holds it, ahead of Rust on a switch.
function activeTabOf(sessionId: string): number | undefined {
  return tabsBySession.get(sessionId)?.find((t) => t.active)?.id;
}

/// The active tab moved in a session with a tab under a shutter, so the
/// view may need hiding behind a still, or showing again. Only then: tab
/// lists arrive on every title and load change.
function coverMoved(sessionId: string) {
  const shots = [...shooting].filter(([, s]) => s.sessionId === sessionId);
  if (!shots.length) return;
  const tab = activeTabOf(sessionId);
  // The tab left's still is the wrong picture over a covered one.
  if (snapshot?.sessionId === sessionId && snapshot.tab !== tab && hiding()) {
    snapshot = null;
    notify();
  }
  present();
  // A shot whose tab just left the screen has no hide left to wait for, and
  // Rust keeps a covered tab out of the pane, so it may go now.
  for (const [n, s] of shots) if (s.tab !== tab) shutterReady(n);
}

/// Moves a tab to place `to` in its session's strip.
///
/// The reply's *order* is applied before this resolves, since the strip drops
/// its drawn order then and the `browser_tabs` event saying the same thing can
/// land after the reply. Order alone, over the tabs already held: which tabs
/// exist is the events' to say, since the reply may be older or newer than the
/// last one to land. A held tab the reply lacks goes last until one does.
export function moveTab(sessionId: string, id: number, to: number) {
  return invoke<BrowserTab[]>("browser_move", { sessionId, id, to }).then((reply) => {
    const place = new Map(reply.map((t, i) => [t.id, i]));
    const held = tabsBySession.get(sessionId) ?? [];
    const rank = (t: BrowserTab) => place.get(t.id) ?? reply.length;
    tabsBySession.set(sessionId, [...held].sort((a, b) => rank(a) - rank(b)));
    notify();
  });
}

export function closeTab(sessionId: string, id: number) {
  const page = tabsBySession.get(sessionId)?.find((t) => t.id === id);
  pushClosedTab(sessionId, {
    key: `page:${id}`,
    page: page?.url ? { url: page.url, title: page.title, favicon: page.favicon } : undefined,
  });
  return invoke("browser_close", { sessionId, id });
}

export function navigate(sessionId: string, action: "back" | "forward" | "reload" | "stop" | "hard_reload") {
  return invoke("browser_nav", { sessionId, action });
}

export function openDevTools(sessionId: string) {
  return invoke("browser_devtools", { sessionId });
}

// --- Annotating with Ask ----------------------------------------------------

const picking = new Set<string>();
let annotateHandler: ((sessionId: string, annotations: AnnotationInput[]) => void) | null = null;

/// `App` installs the one handler, since what a Send *does* — land in the
/// composer — needs the composer.
export function setAnnotateHandler(fn: typeof annotateHandler) {
  annotateHandler = fn;
}

/// The tab `carbon browser record` is filming in each session, as
/// `browser_recording` says. One tab: the rest of the session's browser
/// stays the reader's.
/// `since` is when this side heard it start, so the notice's clock survives
/// the reader leaving the tab and coming back.
const recording = new Map<string, { tab: number; since: number }>();

/// When the recording of `tab` started, so the pane draws the notice over
/// it; `null` for any other tab, which is live.
export function useRecordedSince(sessionId: string, tab: number | undefined): number | null {
  return useSyncExternalStore(subscribe, () => {
    const r = recording.get(sessionId);
    return tab !== undefined && r?.tab === tab ? r.since : null;
  });
}

/// Tabs a `carbon browser` verb touched within `DRIVEN_HOLD`, keyed by tab id,
/// which is unique across sessions. Held past the verb because the agent
/// thinks between verbs, and a mark that blinks off meanwhile tells the
/// reader the tab is theirs again a moment before the next click lands.
/// `runs` are the verbs still running on the tab — `run` id to its sentence.
const driven = new Map<
  number,
  { runs: Map<number, string>; timer: ReturnType<typeof setTimeout>; doing: string }
>();
const DRIVEN_HOLD = 8000;
/// Past the longest a verb runs: `wait` sleeps 30s at most, a navigation 20s.
const RUNNING_CAP = 60_000;

/// The sentence for a tab the agent is driving, or null where it is not.
export function useDriven(tab: number | undefined): string | null {
  return useSyncExternalStore(subscribe, () => (tab === undefined ? null : (driven.get(tab)?.doing ?? null)));
}

export function useAnnotating(sessionId: string): boolean {
  return useSyncExternalStore(subscribe, () => picking.has(sessionId));
}

/// Starts Ask on the active tab or pauses it without discarding annotations.
export function annotate(sessionId: string, on: boolean) {
  openErrors.delete(sessionId);
  if (on) picking.add(sessionId);
  else picking.delete(sessionId);
  notify();
  return invoke("browser_annotate", { sessionId, start: on }).catch((error) => {
    picking.delete(sessionId);
    openErrors.set(sessionId, String(error));
    notify();
  });
}

// --- The pending new tab -----------------------------------------------------

/// A new tab is nothing until it has a URL: no Chromium browser is made for
/// it, so the pane can draw its own empty state where the page would be
/// (the page is a native view the DOM cannot draw over). As many per session
/// as the reader opens, kept until closed, as a browser keeps them; the one on
/// screen turns into a real tab the moment one arrives.
export type BlankTabs = { ids: number[]; active: number | null };
const NO_BLANKS: BlankTabs = { ids: [], active: null };
const blanks = new Map<string, BlankTabs>();
let nextBlank = 1;
/// The blank whose URL is on its way to being a page, per session.
const submitted = new Map<string, number>();
/// The address of a tab Chromium is still making, per session, so the URL bar
/// shows it from the click rather than from the tab's arrival.
const opening = new Map<string, { url: string; blank: number | null }>();

/// Only on the blank that asked for it, so another blank stays empty.
export function useOpeningUrl(sessionId: string): string | null {
  return useSyncExternalStore(subscribe, () => {
    const held = opening.get(sessionId);
    return held && held.blank === (blanks.get(sessionId)?.active ?? null) ? held.url : null;
  });
}

/// What is typed into each tab's URL field, keyed `<session>:blank:<id>` or
/// `<session>:page:<id>`. Here rather than in the pane, since the panel and the
/// full view each draw a field and the reader moves between them.
const drafts = new Map<string, string>();

export function useUrlDraft(key: string): string | null {
  return useSyncExternalStore(subscribe, () => drafts.get(key) ?? null);
}

export function setUrlDraft(key: string, value: string | null) {
  if (value === null) drafts.delete(key);
  else drafts.set(key, value);
  notify();
}

function putBlanks(sessionId: string, next: BlankTabs) {
  blanks.set(sessionId, next);
  notify();
}

export function useBlankTabs(sessionId: string): BlankTabs {
  return useSyncExternalStore(subscribe, () => blanks.get(sessionId) ?? NO_BLANKS);
}

/// Whether a blank tab is the one on screen.
export function usePendingTab(sessionId: string): boolean {
  return useSyncExternalStore(subscribe, () => (blanks.get(sessionId)?.active ?? null) !== null);
}

/// On opens another blank tab and shows it; off leaves the blank tabs where
/// they are, for a page to be shown instead.
export function setPendingTab(sessionId: string, on: boolean) {
  const b = blanks.get(sessionId) ?? NO_BLANKS;
  if (on) return putBlanks(sessionId, { ids: [...b.ids, nextBlank], active: nextBlank++ });
  openErrors.delete(sessionId);
  putBlanks(sessionId, { ...b, active: null });
}

/// Adds a blank tab without showing it — or, given a page, a reopened page held
/// unloaded until picked, as a browser restores a tab. Answers its id.
export function addBlankTab(sessionId: string, page?: ParkedPage): number {
  const b = blanks.get(sessionId) ?? NO_BLANKS;
  const id = nextBlank++;
  if (page) setParked(sessionId, id, page);
  putBlanks(sessionId, { ids: [...b.ids, id], active: b.active });
  return id;
}

/// Reopened pages not yet loaded, per session, keyed by the blank holding them.
export type ParkedPage = { url: string; title: string; favicon: string };
const NO_PARKED: Record<number, ParkedPage> = {};
const parked = new Map<string, Record<number, ParkedPage>>();

function setParked(sessionId: string, id: number, page: ParkedPage | null) {
  const { [id]: _, ...rest } = parked.get(sessionId) ?? NO_PARKED;
  parked.set(sessionId, page ? { ...rest, [id]: page } : rest);
}

/// Drops a deleted session's parked pages.
export function forgetParkedTabs(sessionId: string) {
  parked.delete(sessionId);
}

export function useParkedTabs(sessionId: string): Record<number, ParkedPage> {
  return useSyncExternalStore(subscribe, () => parked.get(sessionId) ?? NO_PARKED);
}

export function activateBlankTab(sessionId: string, id: number) {
  const b = blanks.get(sessionId) ?? NO_BLANKS;
  openErrors.delete(sessionId);
  putBlanks(sessionId, { ...b, active: id });
  // Picking a parked page is what loads it, into the blank it sits in.
  const page = parked.get(sessionId)?.[id];
  if (page) {
    setParked(sessionId, id, null);
    void openInBrowser(sessionId, page.url, true, id).catch(() => undefined);
  }
}

export function closeBlankTab(sessionId: string, id: number) {
  const b = blanks.get(sessionId) ?? NO_BLANKS;
  const page = parked.get(sessionId)?.[id];
  pushClosedTab(sessionId, { key: `blank:${id}`, page });
  if (page) setParked(sessionId, id, null);
  drafts.delete(`${sessionId}:blank:${id}`);
  if (b.active === id) openErrors.delete(sessionId);
  putBlanks(sessionId, { ids: b.ids.filter((i) => i !== id), active: b.active === id ? null : b.active });
}

// --- Chromium itself ---------------------------------------------------------

/// The framework is downloaded after install, not shipped; until it lands the
/// browser has nothing to draw pages with. `null` is a build with no browser.
let chromium: ChromiumStatus | null = null;

function setChromium(next: ChromiumStatus) {
  chromium = next;
  notify();
}

export function useChromium(): ChromiumStatus | null {
  start();
  return useSyncExternalStore(subscribe, () => chromium);
}

/// Starts the download, or retries a failed one. The status event answers.
export function downloadChromium() {
  return invoke("chromium_download");
}

export function removeChromium() {
  return invoke("chromium_remove");
}

// --- Local servers -----------------------------------------------------------

/// `share` is the server's public link, where somebody shared it.
export type LocalServer = { port: number; process: string; mine: boolean; share: string | null };

/// Asked of the session's own server, so a remote session lists what runs there.
export function listLocalServers(sessionId: string) {
  return invoke<LocalServer[]>("list_local_servers", { sessionId });
}

/// A public link to one of the session's dev servers, made where it runs. A
/// refusal reports where a failed open does.
export function shareServer(sessionId: string, port: number) {
  openErrors.delete(sessionId);
  notify();
  return invoke<string>("share_port", { sessionId, port }).catch((e: unknown) => {
    openErrors.set(sessionId, String(e));
    notify();
    throw e;
  });
}

/** False where the first share sets up its tunnel first, asked of the session's own machine. */
export function shareReady(sessionId: string) {
  return invoke<boolean>("share_ready", {}, serverOfSession(sessionId)).catch(() => true);
}

export function stopShare(sessionId: string, port: number) {
  return invoke("stop_share", { sessionId, port });
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]);

/// `url` as this Mac can reach it. The browser is this Mac's, so a remote
/// session's loopback URL names a port on its server, reached through one
/// forwarded over that server's SSH login; anything else is returned as is.
export async function reachableUrl(sessionId: string, url: string): Promise<string> {
  const server = serverOfSession(sessionId);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (server === LOCAL || !LOOPBACK.has(u.hostname) || !/^https?:$/.test(u.protocol)) return url;
  const port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
  const local = await invoke<number>("forward_port", { server, port }, LOCAL);
  u.hostname = "localhost";
  u.port = String(local);
  return u.toString();
}

/// One of the session's dev servers, opened in this Mac's browser. A failed
/// forward reports where a failed open does.
export function openServer(sessionId: string, port: number) {
  openErrors.delete(sessionId);
  notify();
  return reachableUrl(sessionId, `http://localhost:${port}`).then(
    (url) => openInBrowser(sessionId, url, true),
    (e: unknown) => {
      openErrors.set(sessionId, String(e));
      notify();
      throw e;
    },
  );
}

// --- Device viewport ---------------------------------------------------------

/// `preset` is a device id, a built-in one or a saved one.
export type Viewport = { preset: string; width: number; height: number };

export type Device = { id: string; label: string; width: number; height: number };

/// The MacBook Pro sizes are macOS's default scaled resolution, the one a
/// page actually lays out at, not the panel's pixel count.
export const VIEWPORT_PRESETS: readonly Device[] = [
  { id: "iphone-se", label: "iPhone SE", width: 375, height: 667 },
  { id: "iphone-15", label: "iPhone 15", width: 393, height: 852 },
  { id: "pixel-8", label: "Pixel 8", width: 412, height: 915 },
  { id: "ipad-mini", label: "iPad Mini", width: 768, height: 1024 },
  { id: "ipad-air", label: "iPad Air", width: 820, height: 1180 },
  { id: "laptop", label: "Laptop", width: 1280, height: 800 },
  { id: "desktop", label: "Desktop", width: 1440, height: 900 },
  { id: "macbook-pro-14", label: "MacBook Pro 14", width: 1512, height: 982 },
  { id: "macbook-pro-16", label: "MacBook Pro 16", width: 1728, height: 1117 },
  { id: "1080p", label: "1080p", width: 1920, height: 1080 },
  { id: "4k", label: "4K", width: 3840, height: 2160 },
];

/// The reader's saved sizes. A module store rather than `useLocalStorage`,
/// since the panel and the full view each mount the pane and a per-component
/// copy would miss a size saved in the other.
const DEVICES_KEY = "ade.browserDevices";
let customDevices: Device[] = readLocalStorage<Device[]>(DEVICES_KEY, []);

function storeDevices(next: Device[]) {
  customDevices = next;
  localStorage.setItem(DEVICES_KEY, JSON.stringify(next));
  notify();
}

export function useCustomDevices(): Device[] {
  return useSyncExternalStore(subscribe, () => customDevices);
}

/// A blank name saves under its size.
export function saveCustomDevice(name: string, width: number, height: number): Device {
  const device = {
    id: `custom-${crypto.randomUUID()}`,
    label: name.trim() || `${width} × ${height}`,
    width,
    height,
  };
  storeDevices([...customDevices, device]);
  return device;
}

export function removeCustomDevice(id: string) {
  // Another session may still be on it, which would leave a size the menu cannot name.
  for (const [session, v] of viewportBySession) if (v.preset === id) viewportBySession.delete(session);
  storeDevices(customDevices.filter((d) => d.id !== id));
}

const viewportBySession = new Map<string, Viewport>();

export function useViewport(sessionId: string): Viewport | null {
  return useSyncExternalStore(subscribe, () => viewportBySession.get(sessionId) ?? null);
}

/// `null` is the default: the page fills the pane. Any pick leaves
/// responsive mode, which is a pick of its own.
export function setViewport(sessionId: string, viewport: Viewport | null) {
  if (viewport) viewportBySession.set(sessionId, viewport);
  else viewportBySession.delete(sessionId);
  responsiveSessions.delete(sessionId);
  notify();
}

/// Responsive mode: the page fills the pane as it does by default, with the
/// bar up showing its live size so it can be saved as a device.
const responsiveSessions = new Set<string>();

export function useResponsive(sessionId: string): boolean {
  return useSyncExternalStore(subscribe, () => responsiveSessions.has(sessionId));
}

export function setResponsive(sessionId: string) {
  viewportBySession.delete(sessionId);
  responsiveSessions.add(sessionId);
  notify();
}

// --- Presenting the native view ---------------------------------------------

type Claim = { priority: number; sessionId: string; rect: DOMRectReadOnly };
const claims = new Map<string, Claim>();
let modalOpen = false;
/// Something open lands on the view: `null` until judged for this modal,
/// cleared with it, so this alone says whether the view hides. A view not
/// yet on screen waits for the judgement; one already up stays up, since
/// hiding it and bringing it back is the flash this exists to remove.
let occluded: boolean | null = null;
let shown = false;
let lastSession: string | null = null;

/// A picture of the page drawn in the native view's place while a modal has
/// it hidden, or the pane is a hole for as long as a menu is open. `url` is
/// `null` where the capture failed: the view still hides, over nothing.
/// One object per capture, and callbacks compare against it: two menus in
/// a row over an unchanged page capture the same URL, so a URL cannot tell
/// the first capture's late fallback from the second's image.
export type Snapshot = { sessionId: string; tab: number | null; url: string | null };
let snapshot: Snapshot | null = null;
let capturing = false;

/// The tabs `carbon browser screenshot` or `record` is laying out at another
/// size, by shot. On the tab the reader is watching that is a visible
/// reflow — so the view hides and the page's own still is drawn in its
/// place. The still is what makes it a cover rather than a hole: the shutter
/// opens *before* the override lands, so what is photographed is the page as
/// the reader last saw it, and the swap is invisible. Any other tab is left
/// alone: the reader keeps using it while the agent films its own.
const shooting = new Map<number, { sessionId: string; tab: number }>();
/// The newest shot, as `browser_shooting` numbered it.
let shot = 0;

/// Whether the native view is off screen: a modal landed on it, or a shot
/// is under way on the session presenting it. One predicate, because the
/// still, the paint callback and the layout call must all agree about it —
/// they each asked `occluded` separately before, which left a shot drawing
/// a still nothing would hide behind.
/// The URL bar's suggestion list is open. It drops over the page, and no
/// Radix modal lock is behind it to judge by — the field has to keep taking
/// keys — so it hides the view outright, behind the same picture a menu gets.
let suggesting = false;

export function setSuggesting(on: boolean) {
  if (on === suggesting) return;
  suggesting = on;
  present();
}

/// The pages a session's browser visited, newest first; empty where the
/// read fails or this build has no browser.
export function browserHistory(sessionId: string): Promise<BrowserVisit[]> {
  return invoke<BrowserVisit[]>("browser_history", { sessionId }).catch(() => []);
}

/// The icon each site declared, by origin, as Chromium reported it on a tab
/// or kept it in a session's history. A site's `<link rel="icon">` can name
/// any path, and only a loaded page says which; Carbon never fetches a page
/// to find out, so a site it has not shown has no entry here.
/// Live tabs and history are kept apart: a tab is the site's icon now, and a
/// history read resolving after it must never put an older icon back.
const icons = new Map<string, string>();
const historyIcons = new Map<string, string>();
const iconHistories = new Set<string>();

function originOf(url: string): string | null {
  try {
    const { protocol, origin } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? origin : null;
  } catch {
    return null;
  }
}

function declared(page: { url: string; favicon: string }): [string, string] | null {
  const origin = originOf(page.url);
  return origin && page.favicon && !/^data:[^,]*,$/.test(page.favicon) ? [origin, page.favicon] : null;
}

/// Open tabs, so the newest report of a site sets its icon.
function learnIcons(pages: readonly { url: string; favicon: string }[]) {
  for (const page of pages) {
    const icon = declared(page);
    if (icon) icons.set(...icon);
  }
}

/// A history read, newest first, so a site's newest visit sets its icon.
function learnHistoryIcons(visits: readonly { url: string; favicon: string }[]) {
  for (const visit of visits) {
    const icon = declared(visit);
    if (icon && !historyIcons.has(icon[0])) historyIcons.set(...icon);
  }
}

/// The icon `url`'s site declared in Carbon's browser, or `null`. Reads
/// `historySession`'s history once, so a page opened and closed in an
/// earlier run still counts.
export function useKnownFavicon(url: string, historySession?: string): string | null {
  start();
  useEffect(() => {
    if (!historySession || iconHistories.has(historySession)) return;
    iconHistories.add(historySession);
    void browserHistory(historySession).then((visits) => {
      learnHistoryIcons(visits);
      notify();
    });
  }, [historySession]);
  const origin = originOf(url);
  return useSyncExternalStore(subscribe, () => (origin ? icons.get(origin) ?? historyIcons.get(origin) ?? null : null));
}

/// Test seam: what open tabs taught, and nothing else.
export function resetKnownFavicons(tabs: readonly { url: string; favicon: string }[] = []) {
  icons.clear();
  historyIcons.clear();
  iconHistories.clear();
  learnIcons(tabs);
  notify();
}

type Hole = {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  orb: { x: number; y: number; diameter: number } | null;
};
let hole: Hole | null = null;
let holeFrame = 0;

/// Where the floating composer sits over the page, in CSS pixels, or `null`
/// once it is gone. The native view draws over every DOM element, so the page
/// is cut away there instead. One layout a frame, since a resize drag moves
/// it on every pointer event.
export function setBrowserHole(next: Hole | null) {
  const nextOrb = next?.orb;
  const currentOrb = hole?.orb;
  const sameOrb = nextOrb === currentOrb || (!!nextOrb && !!currentOrb &&
    nextOrb.x === currentOrb.x && nextOrb.y === currentOrb.y && nextOrb.diameter === currentOrb.diameter);
  const same =
    next === hole ||
    (!!next && !!hole && next.x === hole.x && next.y === hole.y && next.width === hole.width &&
      next.height === hole.height && next.radius === hole.radius && sameOrb);
  if (same) return;
  hole = next;
  cancelAnimationFrame(holeFrame);
  holeFrame = requestAnimationFrame(present);
}

type Cut = { x: number; y: number; width: number; height: number; radius: number };
const cuts = new Map<object, Cut>();

/// Where a surface from outside the pane sits over the page, in CSS pixels,
/// or `null` once it closes. Cut away like the composer, so the page stays
/// live under it instead of freezing behind a still the way a modal does.
/// Keyed by its owner, since a stack of notices and the usage card can all
/// be up at once.
export function setBrowserCut(owner: object, next: Cut | null) {
  const cut = cuts.get(owner);
  const same =
    next === cut ||
    (!!next && !!cut && next.x === cut.x && next.y === cut.y && next.width === cut.width &&
      next.height === cut.height && next.radius === cut.radius);
  if (same) return;
  if (next) cuts.set(owner, next);
  else cuts.delete(owner);
  cancelAnimationFrame(holeFrame);
  holeFrame = requestAnimationFrame(present);
}

let sidebarRect: DOMRectReadOnly | null = null;

export function setBrowserSidebarRect(rect: DOMRectReadOnly | null) {
  sidebarRect = rect;
  present();
}

function hiding(): boolean {
  if (occluded || suggesting) return true;
  const winner = presenter();
  if (!winner) return false;
  const view = winner.rect;
  const tab = activeTabOf(winner.sessionId);
  const covered = [...shooting.values()].some((s) => s.sessionId === winner.sessionId && s.tab === tab);
  return covered || !!(sidebarRect && sidebarRect.left < view.right &&
    sidebarRect.right > view.left && sidebarRect.top < view.bottom && sidebarRect.bottom > view.top);
}

export function useBrowserSnapshot(sessionId: string): Snapshot | null {
  return useSyncExternalStore(subscribe, () => (snapshot?.sessionId === sessionId ? snapshot : null));
}

/// Captured *before* the view hides, so the pane never blanks; a menu over
/// the page lands a few frames late instead. Capped so a stuck capture
/// cannot leave that menu under the view. WebKit keeps no decoded cache for
/// a data URL, so the hide waits on the mounted `<img>` itself, with a
/// fallback clock for a pane that never mounts one.
function captureSnapshot(sessionId: string) {
  capturing = true;
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), 400));
  const tab = activeTabOf(sessionId) ?? null;
  void Promise.race([invoke<string>("browser_snapshot", { sessionId, tab }), timeout])
    .catch(() => null)
    .then((url) => {
      capturing = false;
      if (!hiding()) return;
      // The reader moved to another tab meanwhile: take that one instead.
      if ((activeTabOf(sessionId) ?? null) !== tab) return present();
      const taken: Snapshot = { sessionId, tab, url };
      snapshot = taken;
      notify();
      if (url) setTimeout(() => snapshotPainted(taken), 500);
      else present();
    });
}

/// The pane's image is decoded: two frames on so it has painted, then hide.
export function snapshotPainted(of: Snapshot) {
  if (snapshot !== of || !hiding()) return;
  requestAnimationFrame(() => requestAnimationFrame(present));
}

/// Withdraws a pane's claim once the frame replacing it has painted. The view
/// is native, so hiding it is instant while the DOM taking its place can take
/// a few hundred milliseconds to lay out — a long transcript coming back from
/// `display: none` — and the page area sat blank under the URL row meanwhile.
/// A claim made again in between (the same pane re-running its effect) is
/// newer than the one held here, and is left alone.
export function releaseAfterPaint(key: string) {
  const held = claims.get(key);
  if (!held) return;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (claims.get(key) === held) claimPresenter(key, null);
    }),
  );
}

/// A pane says "I am showing this session's browser here". `null` withdraws.
export function claimPresenter(key: string, claim: Claim | null) {
  if (claim) claims.set(key, claim);
  else claims.delete(key);
  present();
  judgeSoon();
}

function presenter(): Claim | null {
  let winner: Claim | null = null;
  for (const c of claims.values()) {
    if (c.rect.width > 0 && c.rect.height > 0 && (!winner || c.priority > winner.priority)) winner = c;
  }
  return winner;
}

function present() {
  const winner = presenter();
  if (winner && modalOpen && occluded === null && !shown) return;
  // A shot hides the view the same way a modal does, and only for the
  // session being photographed: another session's page is not reflowing.
  const hidden = hiding();
  if (winner && !hidden) {
    shown = true;
    lastSession = winner.sessionId;
    const r = winner.rect;
    // The picture stays until the view is back over it, or the pane is a
    // hole for the round trip.
    const held = snapshot;
    // DOM rects are CSS pixels and the native view is placed in window points.
    const z = zoomLevel();
    void invoke("browser_layout", {
      sessionId: winner.sessionId,
      x: r.left * z,
      y: r.top * z,
      width: r.width * z,
      height: r.height * z,
      visible: true,
      hole: hole && {
        x: hole.x * z,
        y: hole.y * z,
        width: hole.width * z,
        height: hole.height * z,
        radius: hole.radius * z,
        orb: hole.orb && { x: hole.orb.x * z, y: hole.orb.y * z, diameter: hole.orb.diameter * z },
      },
      cuts: [...cuts.values()].map((c) => ({
        x: c.x * z, y: c.y * z, width: c.width * z, height: c.height * z, radius: c.radius * z,
      })),
    })
      .catch(() => undefined)
      .then(() => {
        if (held && snapshot === held && !hiding()) {
          snapshot = null;
          notify();
        }
      });
  } else if (lastSession) {
    // Read now, not when the hide answers: by then the shot this hide is
    // for may be over and `shot` may name the next one.
    const covering = shot;
    // Hold the view up until its picture is in; the capture calls back here.
    if (hidden && winner && !snapshot) {
      if (!capturing) captureSnapshot(winner.sessionId);
      return;
    }
    shown = false;
    // Nothing claims the view, so nothing is drawing the still either — the
    // pane that was is gone. Dropped here because the only other place that
    // clears one is the view coming *back*, which for a withdrawn pane
    // never happens: the picture would sit in memory until the next shot
    // replaced it. Never where a winner remains, since there the still is
    // what is on screen.
    if (!winner && snapshot) {
      snapshot = null;
      notify();
    }
    void invoke("browser_layout", {
      sessionId: lastSession,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      visible: false,
    })
      .catch(() => undefined)
      // The shot is held until here, so it photographs a page the reader
      // is no longer looking at. Answered after the hide lands, never
      // before: the whole point is that the reflow happens off screen.
      .then(() => shutterReady(covering));
  }
}

/// Tells shot `of` the page is covered. Also the answer when there is
/// nothing to cover — no pane presenting this session, so no reflow anybody
/// can see — since otherwise every screenshot taken with the browser tab
/// shut would sit out the full timeout for a cover it never needed.
///
/// **Which shot is named, and it has to be.** One shot is answered twice
/// where the pane has nothing to cover: once here, and again when the hide
/// it asked for lands. Unnumbered, that spare answer released the *next*
/// shot before its own still was painted — the reflow, back on screen every
/// other capture. The number is captured where the answer is promised, not
/// read when it arrives, so a hide finishing after its shot is over names
/// the shot it belonged to and releases nothing.
function shutterReady(of: number) {
  void invoke("browser_shutter_ready", { shot: of }).catch(() => undefined);
}

/// What the URL bar opens. A scheme is taken as written; `host:port` looks
/// like a scheme, so a scheme wants its `//`. Loopback hosts read as `http`,
/// since that is what a dev server speaks. Anything that is not a host —
/// a space in it, or no dot — is a search.
export function normalizeUrl(input: string): string {
  const s = input.trim();
  if (!s) return s;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(about|data|mailto|blob|chrome):/i.test(s)) return s;
  const host = s.split(/[/?#]/)[0] ?? "";
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?$/i.test(host);
  if (loopback) return `http://${s}`;
  if (/\s/.test(s) || !host.includes(".")) {
    return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
  }
  return `https://${s}`;
}

/// What a page the reader opened is, for `browser_open`: `localhost` for a dev
/// server — loopback, `.localhost`, `.local` and the private LAN ranges —
/// `site` for any other http(s) page, and `null` for what is no web page at
/// all. Takes a URL as opened, so the URL bar's input goes through
/// [`normalizeUrl`] first.
export function browserTarget(url: string): "localhost" | "site" | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname;
  const dev =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    /^(127|10)\.\d+\.\d+\.\d+$/.test(host) ||
    /^192\.168\.\d+\.\d+$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host);
  return dev ? "localhost" : "site";
}

/// Reports a page the reader opened, by [`browserTarget`] alone — never the
/// URL. Only the reader's own entry points call this; an agent's `carbon
/// browser` and a page's own navigation go nowhere near it.
export function trackBrowserOpen(url: string) {
  const target = browserTarget(url);
  if (target) void invoke("track_feature", { feature: "browser_open", target }).catch(() => {});
}

/// The URL row painted in the page's colour, with the ink tokens flipped to
/// suit it — a black page in light mode would otherwise draw grey on black.
///
/// Neutral pages only: black, white and the greys between. A coloured page
/// keeps the card, so the toolbar stays chrome rather than turning brand
/// orange under the reader's controls.
export function tint(background: string | null | undefined): CSSProperties | undefined {
  if (!background) return undefined;
  const [r, g, b] = background.match(/\d+/g)?.map(Number) ?? [];
  if (r === undefined || g === undefined || b === undefined) return undefined;
  if (Math.max(r, g, b) - Math.min(r, g, b) > NEUTRAL_SPREAD) return undefined;
  const dark = 0.2126 * r + 0.7152 * g + 0.0722 * b < 140;
  return {
    background,
    ["--card" as string]: background,
    ["--foreground" as string]: dark ? "white" : "black",
    ["--muted-foreground" as string]: dark ? "rgb(255 255 255 / 0.6)" : "rgb(0 0 0 / 0.55)",
  };
}

/// How far apart a colour's channels may sit and still read as grey. Wide
/// enough for warm or cool off-whites and near-blacks, which pages use as
/// their neutral; narrow enough that any brand colour misses.
const NEUTRAL_SPREAD = 24;
