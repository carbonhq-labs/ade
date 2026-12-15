import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Download, Files, History, LockKeyhole, RefreshCw, RotateCcw, Search, Trash2, Upload, Users } from "lucide-react";
import { AlertDialog as Alert, Dialog as Primitive } from "radix-ui";
import FileIcon from "@/components/FileIcon";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { formatBytes, relativeTime, stampTime } from "@/lib/format";
import { saveCloudArtifact } from "@/lib/saveCloudArtifact";
import { request, type Machine, type Overview, type Workspace } from "@/lib/workspaceCloud";
import { ArtifactPreview, ArtifactUpload, type Artifact, type Source } from "./ArtifactUpload";

type Props = { w: Workspace; overview: Overview; m?: Machine };
type Orphaned = { count: number; size: number; token: string };
type Library = { items: Artifact[]; used: number | null; limit: number; orphaned?: Orphaned };
type Version = Pick<Artifact, "version" | "updated" | "size" | "sha256">;
const time = (seconds: number) => new Date(seconds * 1000).toISOString();

export function CloudArtifacts({ w, overview, m }: Props) {
  if (!w.plan || !("artifacts" in overview && overview.artifacts === true) || !overview.workspaces.some(item => item.id === w.id && item.plan)) return null;
  if (m && !w.machines.some(item => item.id === m.id)) return null;
  if (m?.project && !w.projects.some(p => p.id === m.project)) return null;
  return <Dialog key={JSON.stringify([overview.user.id, w.id, m?.id, m?.creator, m?.project])}>
    <Primitive.Trigger asChild>
      <Button type="button" variant="outline" size="sm"><Files />Artifacts</Button>
    </Primitive.Trigger>
    <DialogContent className="flex max-h-[90dvh] w-[94vw] max-w-2xl flex-col gap-3 overflow-y-auto text-ui motion-reduce:animate-none">
      <div className="flex items-center gap-2 pr-7">
        <DialogTitle>Artifacts</DialogTitle>
        <DialogDescription className="wrap-anywhere">{m?.name ?? w.name}</DialogDescription>
      </div>
      <LibraryView w={w} overview={overview} m={m} />
    </DialogContent>
  </Dialog>;
}

function LibraryView({ w, overview, m }: Props) {
  const workspace = w.id;
  const machine = m?.id;
  const user = overview.user.id;
  const [data, setData] = useState<Library>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState<{ id?: string }>();
  const sequence = useRef(0);
  const refresh = useCallback(async (event?: Event) => {
    const n = ++sequence.current;
    function fail(message: string) {
      if (n !== sequence.current) return;
      sequence.current++;
      setData(undefined);
      setPage(undefined);
      setError(message);
    }
    if (event?.type === "offline" || !navigator.onLine) return fail("Reconnect to view artifacts.");
    if (document.hidden) return setChecking(true);
    const deadline = window.setTimeout(() => fail("Couldn’t verify artifact access. Try again."), 12000);
    try {
      const next = await request<Library>("artifactList", { workspace, machine });
      if (n !== sequence.current) return;
      setChecking(false);
      setData(next);
      setPage(p => p?.id && !next.items.some(a => a.id === p.id) ? undefined : p);
      setError("");
    } catch (e) {
      fail(e instanceof Error ? e.message : "Couldn’t load artifacts.");
    } finally { clearTimeout(deadline); }
  }, [workspace, machine]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    const events = ["focus", "online", "offline"];
    events.forEach(event => window.addEventListener(event, refresh));
    document.addEventListener("visibilitychange", refresh);
    return () => {
      sequence.current++;
      clearInterval(timer);
      events.forEach(event => window.removeEventListener(event, refresh));
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refresh]);

  function back(message = "") {
    setPage(undefined);
    setNotice(message);
    if (message) {
      setData(undefined);
      void refresh();
    }
  }
  function changed(item?: Artifact) {
    setData(undefined);
    setPage(item && { id: item.id });
    void refresh();
  }
  if (!data) return error ? <div className="flex items-center justify-between gap-2">
    <p className="text-destructive" role="alert">{error}</p>
    <Button size="sm" variant="outline" onClick={() => refresh()}><RefreshCw />Retry</Button>
  </div> : <p role="status" className="py-8 text-center text-muted-foreground">Loading artifacts…</p>;

  const projects = new Map(w.projects.map(p => [p.id, p.name || p.repo]));
  const machines = new Map(w.machines.map(item => [item.id, item.name]));
  const location = (a: Artifact) => a.machine ? machines.get(a.machine) : a.project ? projects.get(a.project) : "Workspace";
  const author = (a: Artifact) => a.creator === user ? "You" : w.members.find(p => p.id === a.creator)?.name || "Member";
  const canUpload = !m || m.creator === user;
  const capture = !!(m?.project && canUpload && m.state === "running" && overview.compute &&
    !overview.local && !overview.demo && !overview.preview && "artifactCapture" in overview && overview.artifactCapture === true);
  const visible = data.items.filter(a => (!a.project || projects.has(a.project)) &&
    (!a.machine || machines.has(a.machine)) && (!m || a.machine === machine));
  const file = visible.find(a => a.id === page?.id);
  const rows = visible.filter(a => (!filter || (filter === "mine" ? a.creator === user : filter === "shared" ? a.shared
    : filter === "workspace" ? !a.project && !a.machine : `project:${a.project}` === filter))
    && [a.name, location(a), author(a)].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  const used = w.owner ? data.used : null;
  const remaining = data.limit - (used ?? 0);
  return <div className={checking ? "hidden" : "contents"}>
    {file ? <Details key={`${file.id}:${file.revision}:${!!file.nameUnavailable}`} file={file} workspace={workspace} owner={file.creator === user}
      location={location(file) || w.name} author={author(file)} checking={checking}
      capture={capture} remaining={remaining} back={back} changed={changed} />
      : page && !page.id && canUpload ? <ArtifactUpload w={w} m={m} capture={capture} remaining={remaining}
        cancel={() => back()} done={changed} revalidate={refresh} />
      : <>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-44 flex-1">
            <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" strokeWidth={1.5} />
            <Input type="search" aria-label="Search artifacts" placeholder="Search artifacts" value={search} className="pl-8"
              onChange={e => setSearch(e.target.value)} />
          </div>
          <SelectField label="Filter artifacts" value={filter} onChange={setFilter} className="max-w-48" options={[
            { value: "", label: "All files" }, { value: "mine", label: "My files" }, { value: "shared", label: "Shared" },
            ...m ? [] : [{ value: "workspace", label: "Workspace only" },
              ...w.projects.map(p => ({ value: `project:${p.id}`, label: p.name || p.repo }))],
          ]} />
          {canUpload && <Button onClick={() => { setNotice(""); setPage({}); }}><Upload />Upload</Button>}
        </div>
        {notice && <p role="alert" className="text-destructive">{notice}</p>}
        <div className="max-h-[54dvh] min-h-24 overflow-y-auto overscroll-contain rounded-xl border border-border bg-card p-1">
          {rows.map(a => <button key={a.id} type="button" aria-label={a.name}
            className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-sidebar-accent/50 focus-visible:outline-ring"
            onClick={() => setPage({ id: a.id })}>
            <FileIcon path={a.name} className="size-5" />
            <span className="mr-auto grid min-w-0">
              <span className="font-medium wrap-anywhere">{a.name}</span>
              <span className="truncate text-xs text-muted-foreground">{location(a)} · {author(a)} · v{a.version}</span>
            </span>
            <Access shared={a.shared} />
            <span className="hidden w-16 shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:block">{formatBytes(a.size)}</span>
            <span className="hidden w-14 shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:block">{relativeTime(time(a.updated))}</span>
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100" />
          </button>)}
          {!rows.length && <div className="grid justify-items-center gap-1 py-8 text-center text-muted-foreground">
            <Files className="mb-1 size-6" strokeWidth={1.5} />
            <p className="font-medium text-foreground">{visible.length ? "No matching files" : "No artifacts yet"}</p>
            <p>{visible.length ? "Try a different search or filter." : canUpload
              ? "Upload a file to keep its versions here. New files are private." : "Files shared with this machine will appear here."}</p>
          </div>}
        </div>
      </>}
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
      {used === null ? `8 MiB per file · ${data.limit / 1048576} MiB per workspace` : <>
        <div aria-hidden className="h-1.5 w-20 overflow-hidden rounded-md bg-muted">
          <div className="h-full rounded-md bg-muted-foreground" style={{ width: `${100 * used / data.limit}%` }} />
        </div>
        Workspace storage · {used < 1048576 ? formatBytes(used) : `${(used / 1048576).toFixed(1)} MiB`} of {data.limit / 1048576} MiB, including history
      </>}
      {!checking && !page && !m && w.owner && data.orphaned && <FreeSpace key={data.orphaned.token}
        workspace={workspace} orphaned={data.orphaned} done={message => { setNotice(message); changed(); }} />}
    </div>
  </div>;
}

function FreeSpace({ workspace, orphaned, done }: { workspace: string; orphaned: Orphaned; done: (message: string) => void }) {
  const [pending, setPending] = useState(false);
  const { count, size, token } = orphaned;
  async function purge() {
    setPending(true);
    try {
      await request("artifactPurge", { workspace, token });
      done("");
    } catch (e) { done(e instanceof Error ? e.message : "Couldn’t free space. Review the updated total and try again."); }
    finally { setPending(false); }
  }
  return <AlertDialog>
    <Alert.Trigger asChild>
      <Button size="xs" variant="outline" className="ml-auto" disabled={pending}>{pending ? "Deleting…" : "Free space"}</Button>
    </Alert.Trigger>
    <AlertDialogContent className="w-[94vw] motion-reduce:animate-none">
      <AlertDialogTitle>Free workspace storage?</AlertDialogTitle>
      <AlertDialogDescription>
        Permanently delete {count === 1 ? "1 artifact whose author no longer has" : `all ${count} artifacts whose authors no longer have`} access to this workspace or project? This removes all versions ({formatBytes(size)}) and can’t be undone.
      </AlertDialogDescription>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction destructive onClick={purge}>Delete permanently</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

function Access({ shared }: { shared: boolean }) {
  const Icon = shared ? Users : LockKeyhole;
  return <span className="flex w-16 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
    <Icon className="size-3.5" strokeWidth={1.5} />{shared ? "Shared" : "Private"}
  </span>;
}

function integrityError(e: unknown): e is Error {
  return e instanceof Error && "status" in e && e.status === 409;
}

function Details({ file, workspace, location, author, checking, owner, capture, remaining, changed, back }: {
  file: Artifact; workspace: string; location: string; author: string; checking: boolean; owner: boolean; capture: boolean; remaining: number;
  changed: (item?: Artifact) => void; back: (error?: string) => void;
}) {
  const { id, revision, shared } = file;
  const [versions, setVersions] = useState<Version[]>();
  const [selected, setSelected] = useState<Version>(file);
  const [pending, setPending] = useState("");
  const [replace, setReplace] = useState(false);
  const [confirm, setConfirm] = useState<"Share" | "Make private" | "Delete" | "Restore">();
  const [error, setError] = useState("");
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const fail = (e: unknown) => back(e instanceof Error ? e.message : "This file is no longer available.");
  useEffect(() => {
    let live = true;
    request<{ versions: Version[] }>("artifactHistory", { workspace, id }).then(result => {
      if (live) setVersions(result.versions);
    }).catch(e => { if (live) fail(e); });
    return () => { live = false; };
  }, [workspace, id]);

  async function save() {
    setPending("Saving…");
    setError("");
    const scope = { workspace, id, revision };
    try {
      const result = confirm === "Delete" ? await request("artifactDelete", scope).then(() => undefined)
        : confirm === "Restore" ? await request<Artifact>("artifactRestore", { ...scope, version: selected.version })
        : await request<Artifact>("artifactShare", { ...scope, shared: !shared });
      if (active.current) changed(result);
    } catch (e) { if (active.current) fail(e); }
  }
  async function download() {
    setPending("Downloading…");
    setError("");
    try {
      const source = await request<Source>("artifactRead", { workspace, id, version: selected.version });
      if (!active.current || document.hidden) return;
      try { await saveCloudArtifact(source.name, source.content); }
      catch (e) { setError(e instanceof Error ? e.message : "Couldn’t save this file."); }
    } catch (e) {
      if (active.current) {
        if (integrityError(e)) setError(e.message);
        else fail(e);
      }
    } finally { setPending(""); }
  }
  const audience = file.machine ? `the “${location}” machine${file.project ? " and its project" : ""}`
    : file.project ? `the “${location}” project` : "this workspace";
  const sharing = `Anyone with access to ${audience}, now or in the future, can read and download every version.`;
  const full = file.version >= 20;
  const previous = selected.version !== file.version;
  return <fieldset disabled={!!pending} className="grid min-w-0 grid-cols-1 gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="icon-sm" variant="ghost" aria-label="Back to artifacts" onClick={() => back()}><ArrowLeft className="rtl:-scale-x-100" /></Button>
      <FileIcon path={file.name} className="size-5" />
      <div className="mr-auto grid min-w-28 flex-1">
        <h3 className="font-medium wrap-anywhere">{file.name}</h3>
        <span className="text-xs wrap-anywhere text-muted-foreground">{location} · {author}</span>
      </div>
      <Access shared={shared} />
      {owner && !replace && <div className="flex gap-1">
        {(!file.nameUnavailable || shared) && <Button size="sm" variant="outline" onClick={() => setConfirm(shared ? "Make private" : "Share")}>{shared ? "Make private" : "Share"}</Button>}
        {!file.nameUnavailable && <Button size="sm" variant="outline" disabled={full} onClick={() => setReplace(true)}>Replace</Button>}
        <Button size="icon-sm" variant="ghost" className="text-destructive" aria-label="Delete" onClick={() => setConfirm("Delete")}><Trash2 /></Button>
      </div>}
    </div>
    {file.nameUnavailable && <p role="alert">Couldn’t verify the original file name. Download a verified version to recover it under a new name.</p>}
    {replace ? <ArtifactUpload file={file} sharing={sharing} capture={capture} remaining={remaining} workspace={workspace}
      cancel={() => setReplace(false)} done={changed} failed={fail} /> : <>
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[9rem_minmax(0,1fr)]">
        <section className="grid content-start gap-1.5">
          <h4 className="flex items-center gap-1.5 px-1 text-xs font-medium"><History className="size-3.5" />Version history</h4>
          <div className="flex max-h-72 gap-1 overflow-auto overscroll-contain sm:flex-col">
            {!versions && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}
            {versions?.map(v => <button type="button" key={v.version} aria-pressed={v.version === selected.version}
              className="grid shrink-0 cursor-pointer rounded-lg px-2 py-1.5 text-left text-xs hover:bg-sidebar-accent/50 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-sidebar-accent"
              onClick={() => { setSelected(v); setError(""); }}>
              <span className="font-medium">v{v.version}{v.version === file.version && " · Current"}</span>
              <span className="text-muted-foreground">{stampTime(time(v.updated))}</span>
            </button>)}
          </div>
        </section>
        <div className="grid min-w-0 grid-cols-1 content-start gap-2">
          {!checking && <ReadPreview key={selected.version} workspace={workspace} id={id} version={selected.version} failed={fail} />}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-auto text-xs text-muted-foreground">v{selected.version} · {formatBytes(selected.size)}</span>
            {previous && owner && !file.nameUnavailable && <Button size="sm" variant="outline" disabled={full || selected.size > remaining} onClick={() => setConfirm("Restore")}><RotateCcw />Restore</Button>}
            <Button size="sm" onClick={download}><Download />Download</Button>
          </div>
          {pending && <p role="status">{pending}</p>}
          {error && <p role="alert" className="text-destructive">{error}</p>}
          {owner && (full || previous && selected.size > remaining) && <p className="text-xs text-muted-foreground">
            {full ? "This file has reached its limit of 20 versions." : "Not enough workspace storage to restore this version."}
          </p>}
        </div>
      </div>
      {confirm && !checking && <AlertDialog open onOpenChange={open => { if (!open) setConfirm(undefined); }}>
        <AlertDialogContent className="max-h-[90dvh] w-[94vw] overflow-auto wrap-anywhere motion-reduce:animate-none">
          <AlertDialogTitle className="wrap-anywhere">{confirm === "Restore" ? `Restore v${selected.version} of ${file.name}`
            : confirm === "Make private" ? `Make ${file.name} private` : `${confirm} ${file.name}`}?</AlertDialogTitle>
          <AlertDialogDescription>
            {confirm === "Delete" ? "This permanently deletes every version. You can’t undo this."
              : confirm === "Make private" ? "Only you will have access to any version. This won’t remove copies people already downloaded."
              : confirm === "Restore" ? `This adds a new version and keeps the current one. ${shared ? sharing : ""}` : sharing}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction destructive={confirm === "Delete"} onClick={save}>{confirm === "Delete" ? "Delete permanently" : confirm}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
    </>}
  </fieldset>;
}

function ReadPreview({ workspace, id, version, failed }: {
  workspace: string; id: string; version: number; failed: (e: unknown) => void;
}) {
  const [source, setSource] = useState<Source>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    request<Source>("artifactRead", { workspace, id, version }).then(data => {
      if (live) setSource(data);
    }).catch(e => {
      if (!live) return;
      if (integrityError(e)) setError(e.message);
      else failed(e);
    });
    return () => { live = false; };
  }, [workspace, id, version]);
  if (error) return <p role="alert" className="text-destructive">{error}</p>;
  return source ? <ArtifactPreview source={source} /> : <p role="status" className="p-3 text-muted-foreground">Loading preview…</p>;
}
