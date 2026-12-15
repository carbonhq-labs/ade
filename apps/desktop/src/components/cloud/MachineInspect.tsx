import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, FileDiff, Folder, FolderOpen, RefreshCw, Terminal } from "lucide-react";
import FileIcon from "@/components/FileIcon";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import { request } from "@/lib/workspaceCloud";
import { usePresence } from "./ChatControls";

type Machine = { workspace: string; id: string };
type Entry = { name: string; directory: boolean; size: number };
type Snapshot = { entries: Entry[]; truncated: boolean } | { text: string } | { diff: string };
type Page = { op: "list" | "file" | "diff"; path?: string };
type Frame = { id: string; output: string; offset: number; truncated: boolean; closed: boolean };

const views = [
  { label: "Files", icon: FolderOpen, op: "list" },
  { label: "Diff", icon: FileDiff, op: "diff" },
  { label: "Terminal", icon: Terminal, op: "open" },
] as const;

export function MachineInspect({ workspace, id }: Machine) {
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const disconnect = () => setOffline(true);
    const reconnect = () => setOffline(false);
    window.addEventListener("offline", disconnect);
    window.addEventListener("online", reconnect);
    return () => {
      window.removeEventListener("offline", disconnect);
      window.removeEventListener("online", reconnect);
    };
  }, []);
  return offline ? <p role="status" className="text-muted-foreground">Reconnect to inspect this machine.</p>
    : <Inspector key={JSON.stringify([workspace, id])} workspace={workspace} id={id} />;
}

function Inspector({ workspace, id }: Machine) {
  const [page, setPage] = useState<Page | { op: "open" }>();
  const [refresh, setRefresh] = useState(0);
  const selected = page?.op === "file" ? "list" : page?.op;
  return <section className="grid min-w-0 gap-2 border-t border-border pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">Inspect</h3>
      <div role="group" aria-label="Inspect machine" className="flex rounded-lg bg-surface-well p-0.5">
        {views.map(({ label, icon: Icon, op }) => <Button key={op} type="button" size="sm" variant="ghost"
          aria-expanded={op === selected}
          className="gap-1.5 text-muted-foreground aria-expanded:bg-surface-thumb aria-expanded:text-foreground aria-expanded:shadow-(--shadow-button)"
          onClick={() => setPage(op === selected ? undefined : { op })}>
          <Icon />{label}
        </Button>)}
      </div>
    </div>
    {page && <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-background">
      {page.op === "open"
        ? <Shell key={refresh} workspace={workspace} id={id} reconnect={() => setRefresh(n => n + 1)} />
        : <Preview key={JSON.stringify([page, refresh])} workspace={workspace} id={id} page={page}
            navigate={setPage} refresh={() => setRefresh(n => n + 1)} />}
    </div>}
  </section>;
}

function Preview({ workspace, id, page, navigate, refresh }: Machine & {
  page: Page; navigate: (page: Page) => void; refresh: () => void;
}) {
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    request<Snapshot>("machineInspect", { workspace, id, ...page })
      .then(value => { if (live) setData(value); })
      .catch(e => { if (live) setError(e.message || "Couldn’t load this view."); });
    return () => { live = false; };
  }, [workspace, id, page]);
  const { path, op } = page;
  const parent = path?.split("/").slice(0, -1).join("/");
  return <>
    <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-2 py-1">
      {path && <Button type="button" size="icon-xs" variant="ghost" aria-label="Back to parent folder"
        onClick={() => navigate(parent ? { op: "list", path: parent } : { op: "list" })}><ArrowLeft /></Button>}
      <span className="mr-auto truncate px-1 text-xs font-medium" title={data && path}>
        {op === "diff" ? "Working tree" : data && path ? path : "Project folder"}
      </span>
      <Button type="button" size="xs" variant="ghost" onClick={refresh} disabled={!data && !error}>
        <RefreshCw />Refresh
      </Button>
    </div>
    <div className="max-h-[min(40dvh,22rem)] overflow-auto overscroll-contain">
      {error ? <p role="alert" className="p-3 text-destructive">{error}</p>
        : !data ? <p role="status" className="p-3 text-muted-foreground">Loading…</p>
        : "entries" in data ? <div className="grid min-w-0 gap-px p-1">
          {data.entries.map(entry => <Button key={entry.name} type="button" size="sm" variant="ghost"
            aria-label={entry.name} className="min-w-0 justify-start gap-2 px-2 font-normal"
            onClick={() => navigate({ op: entry.directory ? "list" : "file", path: path ? `${path}/${entry.name}` : entry.name })}>
            {entry.directory ? <Folder className="size-4 text-muted-foreground" strokeWidth={1.5} /> : <FileIcon path={entry.name} />}
            <span className="mr-auto truncate" title={entry.name}>{entry.name}</span>
            {entry.directory ? <ChevronRight className="text-muted-foreground" /> :
              <span className="text-xs text-muted-foreground tabular-nums">{formatBytes(entry.size)}</span>}
          </Button>)}
          {!data.entries.length && <p className="p-2 text-muted-foreground">This folder is empty.</p>}
          {data.truncated && <p className="p-2 text-xs text-muted-foreground">Listing truncated. Use Terminal to see the full folder.</p>}
        </div>
        : "diff" in data ? <Diff text={data.diff} />
        : data.text ? <pre className="p-3 text-xs leading-5 select-text">{data.text}</pre>
        : <p className="p-3 text-muted-foreground">This file is empty.</p>}
    </div>
  </>;
}

function Diff({ text }: { text: string }) {
  if (!text) return <p className="p-3 text-muted-foreground">No changes.</p>;
  const lines = text.split("\n", 5001);
  if (lines.length > 5000) return <pre className="p-3 text-xs leading-5 select-text">{text}</pre>;
  return <pre className="w-max min-w-full py-2 text-xs leading-5 select-text">
    {lines.map((line, i) => {
      const color = /^(diff |--- |\+\+\+ )/.test(line) ? "font-semibold"
        : line.startsWith("+") ? "bg-accent-add/10 text-accent-add"
        : line.startsWith("-") ? "bg-destructive/10 text-destructive"
        : line.startsWith("@@") ? "bg-muted/60 text-muted-foreground" : "";
      return <span key={i} className={`block px-3 ${color}`}>{line}{i < lines.length - 1 && "\n"}</span>;
    })}
  </pre>;
}

function Shell({ workspace, id, reconnect }: Machine & { reconnect: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"connecting" | "ready" | "exited" | "closing" | "closed">("connecting");
  const [error, setError] = useState("");
  const [truncated, setTruncated] = useState(false);
  const end = useRef<() => void>(null);
  usePresence(host, workspace, id, status === "ready" && !error, true);

  useEffect(() => {
    let live = true;
    const focus = document.activeElement;
    const polling = new AbortController();
    let timer: number;
    let dispose: (() => void) | undefined;
    function detach() {
      live = false;
      polling.abort();
      clearTimeout(timer);
      end.current = null;
    }
    function stop() {
      detach();
      dispose?.();
      dispose = undefined;
    }
    function fail(e: Error) {
      if (!live) return;
      stop();
      setError(e.message || "Terminal disconnected.");
    }
    async function connect() {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/xterm/css/xterm.css"),
      ]);
      if (!live) return;
      const el = host.current!;
      const term = new Terminal({
        cursorBlink: true, disableStdin: true, fontSize: 13, minimumContrastRatio: 4.5,
        fontFamily: getComputedStyle(el).getPropertyValue("--font-mono").trim() || "monospace",
      });
      const fit = new FitAddon();
      const resize = new ResizeObserver(() => fit.fit());
      function theme() {
        const style = getComputedStyle(el);
        term.options.theme = { background: style.backgroundColor, foreground: style.color, cursor: style.color };
      }
      const colors = new MutationObserver(theme);
      dispose = () => { colors.disconnect(); resize.disconnect(); term.dispose(); };
      term.loadAddon(fit);
      term.open(el);
      theme();
      colors.observe(document.documentElement, { attributes: true });
      fit.fit();
      const first = await request<Frame>("machineInspect", { workspace, id, op: "open", cols: term.cols, rows: term.rows });
      if (!live) return;
      const scope = { workspace, id, terminal: first.id };
      let offset = 0;
      let reading = false;
      const active = () => document.hasFocus() && !document.hidden;
      function schedule(ms: number) {
        clearTimeout(timer);
        if (!live || reading || !active()) return;
        timer = window.setTimeout(() => void read().catch(fail), ms);
      }
      async function read(frame?: Frame) {
        if (!frame && !active()) return;
        reading = true;
        frame ??= await request<Frame>("machineInspect", { ...scope, op: "read", offset });
        if (!live) return;
        if (frame.id !== scope.terminal) throw new Error("Terminal disconnected.");
        if (frame.truncated) {
          term.reset();
          setTruncated(true);
        }
        if (frame.closed) {
          detach();
          term.options.disableStdin = true;
          term.options.cursorBlink = false;
          setStatus("exited");
        }
        if (frame.output) {
          const bytes = Uint8Array.from(atob(frame.output), c => c.charCodeAt(0));
          await new Promise<void>(done => term.write(bytes, done));
        }
        if (!live) return;
        offset = frame.offset;
        reading = false;
        schedule(frame.output ? 100 : 650);
      }
      await read(first);
      if (!live) return;
      const sync = () => schedule(0);
      window.addEventListener("focus", sync, { signal: polling.signal });
      window.addEventListener("blur", sync, { signal: polling.signal });
      document.addEventListener("visibilitychange", sync, { signal: polling.signal });
      let pending = "";
      let writing = false;
      async function input(data: string) {
        pending += data;
        if (writing) return;
        writing = true;
        while (live && pending) {
          const size = /[\uD800-\uDBFF]/.test(pending.charAt(1023)) ? 1023 : 1024;
          const input = pending.slice(0, size);
          pending = pending.slice(size);
          await request("machineInspect", { ...scope, op: "input", input });
          schedule(0);
        }
        writing = false;
      }
      term.onData(data => void input(data).catch(fail));
      let resizing = false;
      async function sendSize() {
        if (resizing) return;
        resizing = true;
        while (live) {
          const { cols, rows } = term;
          await request("machineInspect", { ...scope, op: "resize", cols, rows });
          if (cols === term.cols && rows === term.rows) break;
        }
        resizing = false;
      }
      term.onResize(() => void sendSize().catch(fail));
      resize.observe(el);
      term.options.disableStdin = false;
      if (focus === document.activeElement) term.focus();
      setStatus("ready");
      end.current = () => {
        stop();
        setStatus("closing");
        request("machineInspect", { ...scope, op: "close" }).then(() => setStatus("closed"))
          .catch(() => setError("Couldn’t confirm the shell closed. Reconnect to check."));
      };
    }
    void connect().catch(fail);
    return stop;
  }, [workspace, id]);

  if (error || status === "closed") return <div className="flex items-center justify-between gap-2 p-3">
    {error ? <p role="alert" className="text-destructive">{error}</p> : <p role="status">Shell closed.</p>}
    <Button type="button" size="sm" variant="outline" onClick={reconnect}>{error ? "Reconnect" : "Open shell"}</Button>
  </div>;
  if (status === "closing") return <p role="status" className="p-3 text-muted-foreground">Closing shell…</p>;
  return <>
    <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-1 text-xs text-muted-foreground">
      <span role="status">{status === "connecting" ? "Connecting…" : status === "exited" ? "Shell closed."
        : truncated ? "Earlier output was truncated." : "Switching views leaves the shell open."}</span>
      {status === "exited"
        ? <Button type="button" size="xs" variant="ghost" onClick={reconnect}>Open shell</Button>
        : <Button type="button" size="xs" variant="ghost" disabled={status !== "ready"} onClick={() => end.current?.()}>Close shell</Button>}
    </div>
    <div className="h-[clamp(12rem,36dvh,22rem)] p-2">
      <div ref={host} onKeyDown={e => { if (!e.metaKey) e.stopPropagation(); }}
        className="h-full overflow-hidden bg-background text-foreground" />
    </div>
  </>;
}
