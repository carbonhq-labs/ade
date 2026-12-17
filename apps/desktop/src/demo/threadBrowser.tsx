import { ForgePreview } from "./ForgePreview";
import { handoff } from "./handoff";
import { emit } from "@tauri-apps/api/event";
import { createRoot } from "react-dom/client";
import type { BrowserTab } from "@/lib/browser";
import type { SessionIndexItem } from "@/types/events";
import { welcomeUrl } from "./threadChats";
import { welcomeImage } from "./threadWelcome";
import type { Workspace } from "./threadWorkspace";

type Tab = BrowserTab & { history: string[]; at: number };
type Args = Record<string, unknown>;
const sessions = new Map<string, Tab[]>();
let nextId = 0;
const host = document.createElement("div");
host.className = "fixed z-10 overflow-auto rounded-sm bg-white text-zinc-900";
host.hidden = true;
document.body.append(host);
const root = createRoot(host);

function Preview({ item, repo, url, open }: {
  item: SessionIndexItem; repo: Workspace; url: string; open: (url: string) => void;
}) {
  if (url === handoff.url) return <ForgePreview />;
  const local = url.startsWith("http://localhost:5173/");
  const files = url.endsWith("/files");
  const name = item.projectPath.split("/").at(-1);
  return <article className="mx-auto max-w-3xl select-text px-6 py-5 text-sm">
    <header className="flex items-center gap-3 border-b border-zinc-200 pb-4">
      <span className="mr-auto text-base font-semibold">{name}</span>
      {["Overview", "Files"].map(page => <button key={page} className="cursor-pointer hover:underline"
        onClick={() => open("http://localhost:5173/" + page.toLowerCase())}>{page}</button>)}
    </header>
    {url === welcomeUrl && <img className="mt-5 w-full rounded-lg" src={welcomeImage} alt="Forge welcome screen" />}
    <div className="pt-10 pb-6">
      <p className="mb-3 text-xs text-zinc-500">Local preview · {item.branch}</p>
      <h1 className="text-2xl font-semibold tracking-tight">{!local ? "Offline demo" : files ? "Project files" : item.title}</h1>
    </div>
    {!local ? <p className="leading-6 break-words">This preview keeps browsing local. Open Overview to return to the project.</p>
      : files ? [...repo.files].map(([path, text]) => <details key={path} className="border-t border-zinc-200 py-3">
        <summary className="cursor-pointer break-all">{path}</summary>
        <pre className="mt-3 rounded-md bg-zinc-100 p-3 text-xs break-words whitespace-pre-wrap">{text}</pre>
      </details>) : <>
        <p className="mb-3 font-medium">Workspace changes</p>
        {repo.changes.map(f => <div key={f.path} className="flex gap-2 border-t border-zinc-200 py-3">
          <span className="mr-auto break-all">{f.path}</span>
          <span className="text-emerald-700">+{f.added}</span><span className="text-red-600">−{f.removed}</span>
        </div>)}
        <button className="mt-5 cursor-pointer rounded-lg bg-zinc-900 px-4 py-2 text-white"
          onClick={() => open("http://localhost:5173/files")}>Browse files</button>
      </>}
  </article>;
}

function tab(url: string, title: string): Tab {
  return { id: ++nextId, title, url, history: [url], at: 0, active: true, favicon: "", loading: false,
    canGoBack: false, canGoForward: false, error: null };
}

export function browserCommand(cmd: string, args: Args, item?: SessionIndexItem, repo?: Workspace) {
  if (cmd === "browser_layout" && !args.visible) {
    host.hidden = true;
    return null;
  }
  const sessionId = String(args.sessionId);
  const tabs = sessions.get(sessionId) ?? [];
  if (!sessions.has(sessionId)) {
    if (item?.branch === handoff.branch) tabs.push(tab(handoff.url, "Forge · Private preview"));
    else if (item && repo) tabs.push(tab(item.branch === "welcome-first-project" ? welcomeUrl : "http://localhost:5173/overview", item.title));
    sessions.set(sessionId, tabs);
  }
  const current = tabs.find(t => t.active);
  function paint() {
    const active = tabs.find(t => t.active);
    if (!active || !item || !repo) return root.render(null);
    root.render(<Preview item={item} repo={repo} url={active.url}
      open={url => browserCommand("browser_open", { sessionId, url }, item, repo)} />);
  }
  switch (cmd) {
    case "browser_layout":
      host.hidden = false;
      host.dataset.session = sessionId;
      for (const [field, key] of [["left", "x"], ["top", "y"], ["height", "height"], ["width", "width"]] as const) {
        host.style[field] = args[key] + "px";
      }
      paint();
      return null;
    case "browser_tabs": return tabs;
    case "browser_open": {
      const url = String(args.url);
      if (args.newTab || !current) {
        const next = tab(url, url);
        if (current && args.background) next.active = false;
        else if (current) current.active = false;
        tabs.push(next);
      } else {
        current.history.splice(current.at + 1, Infinity, url);
        current.at++;
      }
      break;
    }
    case "browser_activate":
      tabs.forEach(t => { t.active = t.id === args.id; });
      break;
    case "browser_close": {
      const i = tabs.findIndex(t => t.id === args.id);
      if (i >= 0 && tabs.splice(i, 1)[0].active && tabs.length) tabs[Math.min(i, tabs.length - 1)].active = true;
      break;
    }
    case "browser_move": {
      const at = tabs.findIndex(t => t.id === args.id);
      if (at >= 0) tabs.splice(Number(args.to), 0, ...tabs.splice(at, 1));
      break;
    }
    case "browser_nav":
      if (current && args.action === "back" && current.canGoBack) current.at--;
      if (current && args.action === "forward" && current.canGoForward) current.at++;
      break;
    default: return [];
  }
  for (const t of tabs) {
    t.url = t.history[t.at];
    t.title = t.url === handoff.url ? "Forge · Private preview" : t.url.endsWith("/files") ? "Project files" : t.url.endsWith("/overview") ? item?.title ?? t.url : t.url;
    t.canGoBack = t.at > 0;
    t.canGoForward = t.at < t.history.length - 1;
  }
  void emit("browser_tabs", { sessionId, tabs: structuredClone(tabs) });
  if (host.dataset.session === sessionId) paint();
  return cmd === "browser_move" ? tabs : null;
}
