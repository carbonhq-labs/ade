import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Camera, ExternalLink, LockKeyhole, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { external, request, type Chat, type Machine, type Overview } from "@/lib/workspaceCloud";
import { useTaskWorkflow } from "./PrivateWorkflow";

type Scope = { workspace: string; id: string };
type Link = { id: string; port: number; shared: boolean; url: string };

export function MachinePreviews({ workspace, id, owner, running, ports, inspect, hosted, handoff }: Scope & {
  owner: boolean; running: boolean; ports: boolean; inspect: boolean; hosted?: Overview; handoff?: Machine["handoff"];
}) {
  const teammate = handoff?.grant ? handoff.email : undefined;
  const [port, setPort] = useState("3000");
  const [path, setPath] = useState("/");
  const [links, setLinks] = useState<Link[]>();
  const [frame, setFrame] = useState<{ png: string; label: string }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState("");
  const [reload, setReload] = useState(0);
  const opening = useRef<Link | undefined>(undefined);
  const listing = useRef(false);
  async function open(url: string, link: Link) {
    if (new URL(url).origin !== link.url || !url.startsWith("https://")) throw Error("Unexpected preview host.");
    await external(url);
  }
  const flow = useTaskWorkflow<Link[] | { url: string }>(hosted, workspace, id, "previews", result => {
    if (Array.isArray(result)) return setLinks(owner ? result : result.filter(link => link.shared));
    if (listing.current) return setError("Couldn’t load previews. Refresh to try again.");
    if (result?.url && opening.current) {
      void open(result.url, opening.current).catch(e => setError(String(e)));
      opening.current = undefined;
    } else setReload(n => n + 1);
  });
  const list = useEffectEvent(() => {
    if (flow.pending) return;
    listing.current = true;
    flow.send("previewList");
  });
  const queued = !!hosted;
  useEffect(() => {
    if (!ports) return;
    if (queued) return list();
    let live = true;
    request<Link[]>("previewList", { workspace, id }).then(list => {
      if (live) setLinks(list);
    }).catch(e => {
      if (live) { setLinks(undefined); setError(String(e)); }
    });
    return () => { live = false; };
  }, [workspace, id, reload, ports, queued]);
  const valid = /^\d+$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535 && !["7317", "7412"].includes(port);
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setConfirm("");
    setNotice("");
    setError("");
    try { await fn(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  function change(action: string, data: object, link?: Link) {
    if (hosted) {
      setConfirm("");
      setError("");
      setNotice("");
      listing.current = false;
      opening.current = link;
      return flow.send(action, data);
    }
    void run(async () => {
      if (link) {
        const { url } = await request<{ url: string }>(action, { workspace, id, ...data });
        return open(url, link);
      }
      await request(action, { workspace, id, ...data });
      setReload(n => n + 1);
    });
  }
  function capture(op: "browser" | "desktop") {
    void run(async () => {
      setFrame(undefined);
      const { png } = await request<{ png: string }>("machineInspect", { workspace, id, op, port: Number(port), path });
      setFrame({ png, label: op === "browser" ? `Browser · :${port}${path}` : "Machine desktop" });
    });
  }
  const panel = <fieldset disabled={busy || flow.pending} className="grid min-w-0 grid-cols-1 gap-4">
    {owner && running && <section className="grid gap-2">
      <h3 className="font-medium">{hosted ? "Create a private preview" : "Inspect a running app"}</h3>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs">Port<Input type="number" min={1024} max={65535} value={port}
          onChange={e => setPort(e.target.value)} className="w-24 tabular-nums" /></label>
        {inspect && <label className="grid min-w-32 flex-1 gap-1 text-xs">Path<Input spellCheck={false} value={path}
          onChange={e => setPath(e.target.value)} /></label>}
        {inspect && <Button variant="outline" disabled={!valid || !/^\/(?!\/)/.test(path)} onClick={() => capture("browser")}><Camera />Browser</Button>}
        {inspect && <Button variant="outline" onClick={() => capture("desktop")}><Camera />Desktop</Button>}
        {ports && <Button disabled={!valid || links?.some(p => p.port === Number(port))} onClick={() => change("previewCreate", { port: Number(port) })}>Create link</Button>}
      </div>
      <p className="text-xs text-muted-foreground">{inspect && "Capture a still image on the machine. "}
        {ports && (hosted ? "Start the app on this port first. Only you can open a new link." :
          "Links open the app at /. Add the port to project startup before launch to restart it on wake.")}</p>
      {frame && <figure className="grid gap-2">
        <figcaption className="text-xs">{frame.label}</figcaption>
        <img alt={frame.label} className="max-h-[46dvh] max-w-full rounded-lg border border-border object-contain" src={`data:image/png;base64,${frame.png}`} />
      </figure>}
    </section>}
    {ports && <section className="grid min-w-0 grid-cols-1 gap-2">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">{owner ? "Preview links" : "Available apps"}</h3>
        <Button size="xs" variant="ghost" onClick={() => { setError(""); setReload(n => n + 1); }}>Refresh</Button>
      </div>
      <p className="text-xs text-muted-foreground">{running ? hosted ? "Open from Carbon to authorize your browser. Requests use workspace minutes." :
        "Open from Carbon to authorize this browser for 30 minutes. Requests keep the machine awake at normal rates." :
        hosted && !owner ? "The owner needs to resume this machine." : "Resume the machine to open these links."}</p>
      {!hosted && !links && !error && <p role="status">Loading previews…</p>}
      {links?.length === 0 && <p className="py-3 text-center text-muted-foreground">{owner ? "No links yet." : "No previews shared with you."}</p>}
      {links?.map(link => <div key={link.id} className="grid gap-2 border-t border-border pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-medium">:{link.port}</span>
          <span className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            {link.shared ? <><Users className="size-3.5" />{hosted ? teammate ?? "Shared with you" : "Machine members"}</> : <><LockKeyhole className="size-3.5" />Only you</>}
          </span>
          {owner && (!hosted || teammate || link.shared) && <Button variant="ghost" size="xs" onClick={() => link.shared
            ? change("previewShare", { preview: link.id, shared: false }) : setConfirm(link.id)}>{link.shared ? "Make private" : "Share"}</Button>}
          {owner && <Button variant="ghost" size="xs" onClick={() => setConfirm(`remove:${link.id}`)}>Revoke</Button>}
          <Button size="xs" variant="outline" onClick={() => run(async () => {
            await navigator.clipboard.writeText(link.url);
            setNotice(`Copied link for port ${link.port}.`);
          })}>Copy link</Button>
          <Button size="xs" disabled={!running} onClick={() => change("previewOpen", { preview: link.id }, link)}>Open<ExternalLink /></Button>
        </div>
        {confirm === link.id && <div className="grid gap-2">
          <p>{teammate ?? "Everyone with machine and project access"} can use this app and see its data. Don’t share admin or debug services.</p>
          <div className="flex gap-2"><Button size="sm" onClick={() => change("previewShare", {
            preview: link.id, shared: true, ...(hosted && { grant: handoff?.grant }),
          })}>
            {hosted ? "Share preview" : "Share with machine members"}</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm("")}>Cancel</Button></div>
        </div>}
        {confirm === `remove:${link.id}` && <div className="flex flex-wrap items-center gap-2">
          <span>This link will stop working for everyone.</span>
          <Button size="sm" variant="destructive" onClick={() => change("previewRevoke", { preview: link.id })}>Revoke link</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirm("")}>Cancel</Button>
        </div>}
      </div>)}
    </section>}
    {busy && <p role="status">Contacting machine…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </fieldset>;
  return <>{panel}{flow.notice}</>;
}

type HistoryPage = { messages: Chat["messages"]; olderBefore: number | null };
type PreviousSession = { session: string; created: number };

export function PreviousChats(scope: Scope) {
  return <ChatHistory key={`${scope.workspace}:${scope.id}`} {...scope} />;
}

function ChatHistory({ workspace, id }: Scope) {
  const [sessions, setSessions] = useState<PreviousSession[]>();
  const [chat, setChat] = useState<HistoryPage & { session: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const latest = useRef(0);
  async function read(session?: string, before?: number) {
    const current = ++latest.current;
    if (before === undefined) setChat(undefined);
    if (!session) setSessions(undefined);
    setBusy(true);
    setError("");
    try {
      if (session) {
        const page = await request<HistoryPage>("handoffHistory", { workspace, id, session, before });
        if (latest.current !== current) return;
        const messages = before !== undefined && chat ? [...page.messages, ...chat.messages] : page.messages;
        setChat({ session, messages, olderBefore: page.olderBefore });
      } else {
        const result = await request<{ sessions: PreviousSession[] }>("handoffHistory", { workspace, id });
        if (latest.current === current) setSessions(result.sessions);
      }
    } catch (e) {
      if (latest.current === current) setError(String(e));
    } finally {
      if (latest.current === current) setBusy(false);
    }
  }
  return <section className="grid gap-2 border-t border-border pt-3">
    <Button size="sm" variant="outline" className="justify-self-start" disabled={busy && !sessions} onClick={() => read()}>Previous Cloud conversations</Button>
    {sessions?.length === 0 && <p>No previous handoffs.</p>}
    {sessions?.map(s => <Button key={s.session} variant="ghost" size="sm" className="justify-self-start"
      aria-expanded={chat?.session === s.session} onClick={() => read(s.session)}>
      Before {new Date(s.created * 1000).toLocaleString()}
    </Button>)}
    {busy && !chat && <p role="status">Loading history…</p>}
    {chat && <div className="grid max-h-60 gap-2 overflow-auto" aria-busy={busy}>
      {chat.olderBefore != null && <Button variant="outline" size="sm" className="justify-self-center" disabled={busy}
        onClick={() => read(chat.session, chat.olderBefore!)}>
        {busy ? "Loading older messages…" : "Load older messages"}
      </Button>}
      {chat.messages.length === 0 && chat.olderBefore == null && <p>No messages.</p>}
      {chat.messages.map((msg, i) =>
        <p className="whitespace-pre-wrap" key={chat.messages.length - i}><strong>{msg.role}</strong> {msg.text}</p>)}
    </div>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>;
}
