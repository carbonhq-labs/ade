import { TrackerIssues } from "./TrackerSources";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Cloud, FileText, Folder, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { channel } from "@/lib/channel";
import { request, requireCanvasAccess, useCloudAccount, type Workspace } from "@/lib/workspaceCloud";
import type { CanvasFile } from "@/lib/canvasFile";

const CanvasEditor = lazy(() => import("@/components/canvases/sdk/CanvasEditor").then(m => ({ default: m.CanvasEditor })));
type Kind = "space" | "folder" | "canvas" | "page" | "issue";
type Collection = "space" | "folder" | "issue";
type Item = { labels?: string[]; number?: number; id: string; kind: Kind; title: string; parent: string | null; revision: number; creator: string; state: string; assignee: string | null };
type Draft = Partial<Item> & { kind: Kind; body?: string };
const labels = { space: "Spaces", folder: "Design", issue: "All issues" };
const names = { space: "Space", folder: "folder", canvas: "canvas", page: "page", issue: "issue" };
const styles = "text-ui [&_button]:rounded-full [&_button]:transition-colors [&_button:active]:scale-none! [&_button:active]:translate-none!";

type Copy = { file?: CanvasFile; page?: { title: string; body: string }; workspace: string; user: string };
const copyRequested = channel<Copy>();

export function ShareCopy({ file, page }: { file?: CanvasFile; page?: () => Copy["page"] }) {
  const { w, overview } = useCloudAccount();
  if (!w?.plan || !overview) return null;
  return <DropdownMenuItem onSelect={() => copyRequested.emit({ file, page: page?.(), workspace: w.id, user: overview.user.id })}>
    <Cloud />Share a copy with workspace
  </DropdownMenuItem>;
}

export function CopyDialog() {
  const { w, overview } = useCloudAccount();
  const [copy, setCopy] = useState<Copy>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  useEffect(() => copyRequested.subscribe(item => { setCopy(item); setError(""); setDone(false); }), []);
  if (!w?.plan || !copy || copy.workspace !== w.id || copy.user !== overview?.user.id) return null;
  const { page, file, user, workspace } = copy;
  async function share() {
    setBusy(true);
    setError("");
    try {
      if (page) await request("sharedWrite", { workspace, kind: "page", ...page });
      if (file) {
        const { readCanvas } = await import("@/components/canvases/canvasWire");
        const { flushCanvasDocument } = await import("@/components/canvases/useCanvasDocument");
        await flushCanvasDocument(file);
        const body = await readCanvas({ projectPath: file.project, folder: file.folder, name: file.name, archived: false });
        requireCanvasAccess(user, workspace);
        await request("sharedWrite", { workspace, kind: "canvas", title: file.name, body });
      }
      setDone(true);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open) setCopy(undefined); }}>
    <DialogContent aria-describedby={undefined} dismissible={!busy} className={styles}>
      <DialogTitle>{done ? "Shared a copy in " + w.name : "Share a copy with " + w.name + "?"}</DialogTitle>
      <p>Everyone in {w.name} can view and edit the copy. The original stays local.{page && " Attachments stay local too."}</p>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button disabled={busy} variant="ghost" onClick={() => setCopy(undefined)}>{done ? "Done" : "Cancel"}</Button>
        {!done && <Button disabled={busy} onClick={() => void share()}>Share a copy</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}

export function SharedItems({ collection, inline = false, search = "" }: { collection: Collection; inline?: boolean; search?: string }) {
  const { w, overview } = useCloudAccount();
  const [open, setOpen] = useState(false);
  if (!w?.plan || !overview) return null;
  const content = <Library key={w.id} w={w} user={overview.user.id} collection={collection} search={search} />;
  if (inline) return <section className={`my-3 rounded-xl border border-border p-3 ${styles}`}>
    <h2 className="mb-2 truncate font-medium">{w.name} · {labels[collection]}</h2>{content}
  </section>;
  return <Dialog open={open} onOpenChange={setOpen}>
    <Button size="sm" variant="outline" className="rounded-full transition-colors active:translate-none!" onClick={() => setOpen(true)}>
      <Cloud />{collection === "issue" ? "All issues" : "Shared " + labels[collection]}
    </Button>
    <DialogContent aria-describedby={undefined} className={`flex max-h-[92dvh] w-[94vw] max-w-3xl flex-col overflow-y-auto ${styles}`}>
      <DialogTitle className="mr-7 truncate">{w.name} · {labels[collection]}</DialogTitle>
      {content}
    </DialogContent>
  </Dialog>;
}

function Library({ w, user, collection, search }: { w: Workspace; user: string; collection: Collection; search: string }) {
  const [items, setItems] = useState<Item[]>([]);
  const [parent, setParent] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState<Item>();
  const [canvas, setCanvas] = useState<Item>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const workspace = w.id;
  const refresh = useCallback(async () => {
    const n = ++generation.current;
    const rows = await request<Item[]>("sharedList", { workspace });
    if (n === generation.current) setItems(rows);
  }, [workspace]);
  useEffect(() => {
    const reload = () => { void refresh().catch(e => setError(String(e))); };
    reload();
    const timer = setInterval(reload, 4000);
    return () => { clearInterval(timer); generation.current++; };
  }, [refresh]);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await fn(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  const child = collection === "space" ? "page" : collection === "folder" ? "canvas" : "issue";
  const group = items.find(row => row.id === parent);
  const issueKey = (row: Item) => row.number ? (w.workflow?.prefix ?? "ISS") + "-" + row.number : "";
  const rows = items.filter(row => row.parent === parent && (row.kind === collection || row.kind === child)
    && [row.title, issueKey(row), ...row.labels ?? []].join(" ").toLowerCase().includes(search.toLowerCase()));
  const edit = (row: Item) => run(async () => {
    if (row.kind === "canvas") setCanvas(row);
    else if (row.kind === "space" || row.kind === "folder") setParent(row.id);
    else setDraft(await request<Draft>("sharedRead", { workspace, id: row.id }));
  });
  const create = (kind: Kind) => { setError(""); setDraft({ kind, parent }); };
  return <>
    {error && <p role="alert" className="my-2 text-destructive">{error}</p>}
    {deleting && <Dialog open onOpenChange={open => { if (!open) setDeleting(undefined); }}>
      <DialogContent className={styles} aria-describedby={undefined}>
        <DialogTitle>Delete {deleting.title} for everyone?</DialogTitle>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setDeleting(undefined)}>Cancel</Button>
          <Button variant="destructive" onClick={() => {
            setDeleting(undefined);
            void run(async () => {
              await request("sharedDelete", { workspace, id: deleting.id, revision: deleting.revision });
              await refresh();
            });
          }}>Delete</Button>
        </div>
      </DialogContent>
    </Dialog>}
    {canvas && <LiveCanvas w={w} user={user} item={canvas} close={() => setCanvas(undefined)} />}
    <fieldset disabled={busy} className="min-w-0">
      {draft ? <form className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const values = Object.fromEntries(form);
        void run(async () => {
          const { id } = await request<{ id: string }>("sharedWrite", { ...draft, ...values, labels: form.getAll("labels"), workspace });
          setDraft(undefined);
          await refresh();
          if (draft.kind === "canvas") setCanvas({ ...draft, title: String(values.title), id } as Item);
          if (draft.kind === "folder" || draft.kind === "space") setParent(id);
        });
      }}>
        <Input autoFocus required maxLength={200} aria-label="Title" name="title" defaultValue={draft.title} placeholder={names[draft.kind] + " name"} />
        {(draft.kind === "page" || draft.kind === "issue") && <textarea name="body" aria-label="Content" className="min-h-44 rounded-lg border border-border bg-background p-3 select-text"
          defaultValue={draft.body} placeholder={draft.kind === "issue" ? "Description" : "Write in Markdown…"} />}
        {draft.kind === "issue" && <div className="flex flex-wrap gap-3">
          <select className="rounded-full border border-border bg-background px-3 py-1" name="state" aria-label="Status" defaultValue={draft.state}>
            {(w.workflow?.states ?? ["Open", "In progress", "Done"]).map(state => <option key={state}>{state}</option>)}
          </select>
          <select className="rounded-full border border-border bg-background px-3 py-1" name="assignee" aria-label="Assignee" defaultValue={draft.assignee ?? ""}>
            <option value="">Unassigned</option>{w.members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          {w.workflow?.labels.map(label => <label key={label} className="flex items-center gap-1">
            <input type="checkbox" name="labels" value={label} defaultChecked={draft.labels?.includes(label)} />{label}
          </label>)}
        </div>}
        <p className="text-muted-foreground">Everyone in {w.name} can view and edit this {names[draft.kind]}.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => { setDraft(undefined); setError(""); }}>Cancel</Button>
          <Button>{draft.id ? "Save changes" : "Create " + names[draft.kind]}</Button>
        </div>
      </form> : <>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {parent && <Button variant="ghost" size="sm" onClick={() => setParent(null)}><ArrowLeft />{group?.title ?? labels[collection]}</Button>}
          <span className="mr-auto text-xs text-muted-foreground">Shared with everyone in {w.name}</span>
          {!parent && collection !== "issue" && <Button size="sm" variant="outline" onClick={() => create(collection)}><Folder />New {names[collection]}</Button>}
          <Button size="sm" onClick={() => create(child)}><Plus />New {names[child]}</Button>
        </div>
        <div className="max-h-[48dvh] divide-y divide-border overflow-y-auto">
          {!rows.length && <p className="py-4 text-center text-muted-foreground">No shared {labels[collection].toLowerCase().replace("all ", "")} here.</p>}
          {rows.map(row => <div key={row.id} className="flex items-center gap-2 py-1">
            <Button className="min-w-0 flex-1 justify-start font-normal" variant="ghost" onClick={() => edit(row)}>
              {row.kind === collection && collection !== "issue" ? <Folder /> : <FileText />}
              <span className="truncate">{row.title}</span>
            </Button>
            {row.state && <span className="text-xs text-muted-foreground">{[issueKey(row), ...row.labels ?? [], row.state].filter(Boolean).join(" · ")} · {w.members.find(m => m.id === row.assignee)?.name ?? "Unassigned"}</span>}
            {(w.owner || row.creator === user) && <Button aria-label={"Delete " + row.title} variant="ghost" size="icon-xs" onClick={() => setDeleting(row)}><Trash2 /></Button>}
          </div>)}
        </div>
        {collection === "issue" && w.sources?.map(source => <TrackerIssues key={source.tracker + source.id} source={source} search={search} />)}
      </>}
    </fieldset>
  </>;
}

function LiveCanvas({ w, user, item, close }: { w: Workspace; user: string; item: Item; close: () => void }) {
  const atoms = w.machines.filter(m => m.kind === "atom" && m.state === "running");
  const [atom, select] = useState(atoms[0]?.id ?? "");
  const [jobs, setJobs] = useState<Record<string, string>>({});
  const file = { project: `carbon-cloud://${user}/${w.id}/${item.id}`, folder: "", name: item.title };
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent aria-describedby={undefined} className="flex h-[96dvh] w-[97vw] max-w-none flex-col gap-0 overflow-hidden bg-background p-0">
      <DialogTitle className="truncate px-5 py-4 pr-12">{item.title} · {w.name}</DialogTitle>
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <Suspense fallback={<p>Loading canvas…</p>}><CanvasEditor file={file} collapsed={false} projects={[]} /></Suspense>
      </div>
      <div className={`border-t border-border p-3 ${styles}`}>
        {atoms.length ? <form className="flex items-center gap-2" onSubmit={e => {
          e.preventDefault();
          const prompt = String(new FormData(e.currentTarget).get("prompt"));
          e.currentTarget.reset();
          const tracking = (text: string) => setJobs(previous => ({ ...previous, [atom]: text }));
          tracking("Editing…");
          void import("@/components/canvases/useCanvasDocument").then(async ({ flushCanvasDocument }) => {
            await flushCanvasDocument(file);
            await request("canvasAgent", { workspace: w.id, id: item.id, atom, prompt });
            tracking("Saved");
          }).catch(e => tracking(String(e)));
        }}>
          <SelectField label="Cloud Atom" value={atom} onChange={select} options={atoms.map(m => ({ value: m.id, label: m.name }))} />
          <Input name="prompt" required maxLength={2000} placeholder="Ask an Atom to edit this canvas" />
          <Button disabled={!atom || jobs[atom] === "Editing…"}>Send</Button>
        </form> : <p className="text-muted-foreground">Start a Cloud Atom to edit this canvas together.</p>}
        {Object.entries(jobs).map(([id, status]) => <p role="status" key={id}>{atoms.find(m => m.id === id)?.name} · {status}</p>)}
      </div>
    </DialogContent>
  </Dialog>;
}
