import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { cloudProviders, type CloudProvider } from "@/lib/cloudAccounts";
import { isRemotePath } from "@/lib/paths";
import { invoke, LOCAL } from "@/lib/transport";
import { loadOverview, request, type Chat } from "@/lib/workspaceCloud";
import type { AgentEvent, Project, SessionIndexItem, SessionSnapshot } from "@/types/events";

type Props = { workspace: string; id: string; repo: string; harness: string };
type Change = { path: string; original: string | null; content: string | null };
type Checkpoint = Pick<SessionIndexItem, "title" | "harness" | "model" | "effort" | "fast"> & {
  head: string;
  changes: Change[];
  history: AgentEvent[];
};
type Preview = { checkpoint: Checkpoint; files: Change[]; expectedSession?: string; reviewed: boolean };

async function checkouts(repo: string) {
  const projects = await invoke<Project[]>("list_projects", {}, LOCAL);
  return projects.filter(p => !isRemotePath(p.path) && p.remote?.toLowerCase() === `github.com/${repo.toLowerCase()}`);
}

function fileText(encoded: string | null) {
  if (encoded === null) return null;
  try {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    if (bytes.includes(0)) throw new Error();
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Only UTF-8 text files can be copied.");
  }
}

function Review({ checkpoint: { title, history, head }, files }: Preview) {
  return <div className="grid min-w-0 gap-2 text-xs">
    <p className="font-medium">{title} · <code title={head}>{head.slice(0, 12)}</code> · {files.length} {files.length === 1 ? "file" : "files"}</p>
    <div className="max-h-60 divide-y divide-border overflow-auto rounded-lg border border-border">
      <details className="p-2">
        <summary className="cursor-pointer font-medium">Conversation · {history.length} {history.length === 1 ? "message" : "messages"}</summary>
        {history.map(({ payload }, i) => <div key={i} className="mt-2 whitespace-pre-wrap wrap-anywhere">
          {payload.type === "user_message" || payload.type === "assistant_text" ? <>
            <p className="font-medium text-muted-foreground">{payload.type === "user_message" ? "You" : "Assistant"}</p>
            {payload.text}
          </> : JSON.stringify(payload)}
        </div>)}
      </details>
      {!files.length && <p className="p-2 text-muted-foreground">No file changes</p>}
      {files.map(({ path, original, content }) => <details key={path} className="p-2">
        <summary className="cursor-pointer wrap-anywhere">
          <code>{path}</code> <span className="text-muted-foreground">{original === null ? "Added" : content === null ? "Deleted" : "Modified"}</span>
        </summary>
        {original !== null && <><p className="mt-2 text-muted-foreground">Before</p>
          <pre className="whitespace-pre-wrap wrap-anywhere">{original || "(empty file)"}</pre></>}
        {content !== null && <><p className="mt-2 text-muted-foreground">After</p>
          <pre className="whitespace-pre-wrap wrap-anywhere">{content || "(empty file)"}</pre></>}
      </details>)}
    </div>
    <p>Carbon copies the conversation and all changed files, including originals. Ignored files, attachments and running processes stay behind. The source stays unchanged.</p>
  </div>;
}

export function ManagedHandoff(props: Props) {
  return <Handoff key={JSON.stringify([props.workspace, props.id, props.repo, props.harness])} {...props} />;
}

function Handoff({ workspace, id, repo, harness }: Props) {
  const [direction, setDirection] = useState<"local" | "cloud">();
  const [projects, setProjects] = useState<Project[]>([]);
  const [sessions, setSessions] = useState<SessionIndexItem[]>([]);
  const [cwd, setCwd] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const toCloud = direction === "cloud";
  const choices = sessions.filter(s => s.projectPath === cwd);
  const selected = choices.find(s => s.sessionId === sessionId);
  const eligible = (s: SessionIndexItem) => s.harness === harness && !s.hidden && !s.worktreeRemoved &&
    !s.archived && !isRemotePath(s.cwd) && s.status !== "in_progress";

  async function run(label: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    setError("");
    setSuccess("");
    try { await action(); }
    catch (e) {
      setPreview(undefined);
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(""); }
  }

  function start(target: "local" | "cloud") {
    void run("Finding local checkouts…", async () => {
      const matches = await checkouts(repo);
      if (!matches.length) throw new Error(`Add a local checkout of ${repo} to Carbon first.`);
      if (target === "cloud") {
        const items = await invoke<SessionIndexItem[]>("list_session_index_items", { archived: false }, LOCAL);
        setSessions(items.filter(eligible));
      }
      setCwd(matches.length === 1 ? matches[0].path : "");
      setSessionId("");
      setProjects(matches);
      setDirection(target);
    });
  }

  async function verifyCheckout() {
    const matches = await checkouts(repo);
    if (!matches.some(p => p.path === cwd)) throw new Error(`The selected checkout no longer matches ${repo}.`);
  }

  async function capture() {
    let expectedSession: string | undefined;
    let checkpoint: Checkpoint;
    if (toCloud) {
      if (!selected) return;
      await verifyCheckout();
      const current = await invoke<SessionIndexItem | null>("session_index_item", { sessionId }, LOCAL);
      if (!current || !eligible(current) || current.projectPath !== cwd || current.cwd !== selected.cwd) {
        throw new Error("The local session changed. Cancel and select an idle session.");
      }
      const slug = await invoke<string | null>("github_repo", { cwd: selected.cwd }, LOCAL);
      if (slug?.toLowerCase() !== repo.toLowerCase()) throw new Error(`This session no longer matches ${repo}.`);
      const chat = await request<Chat & { session: string }>("read", { workspace, id });
      if (!chat.session) throw new Error("Couldn’t identify the Cloud session. Refresh the task and try again.");
      if (chat.working || chat.asks?.length || chat.queued?.length) throw new Error("Wait for the Cloud task to finish before replacing its conversation.");
      expectedSession = chat.session;
      checkpoint = await invoke<Checkpoint>("managed_capture", { sessionId }, LOCAL);
    } else {
      checkpoint = await request<Checkpoint>("handoffCapture", { workspace, id });
    }
    if (checkpoint.harness !== harness) throw new Error("Both sessions must use the same agent.");
    const files = checkpoint.changes.map(({ path, original, content }) =>
      ({ path, original: fileText(original), content: fileText(content) }));
    setPreview({ checkpoint, files, expectedSession, reviewed: false });
  }

  async function transfer() {
    if (!preview?.reviewed) return;
    await verifyCheckout();
    const { checkpoint, expectedSession } = preview;
    if (toCloud) {
      await request<{ session: string }>("handoffRestore", { workspace, id, checkpoint, expectedSession });
      setSuccess("Copied to Cloud. Continue in this task’s new session.");
    } else {
      const snapshot = await invoke<SessionSnapshot>("managed_restore", { cwd, checkpoint, inPlace: false }, LOCAL);
      setSuccess(`Open “${snapshot.title}” in Tasks. Its new worktree is at ${snapshot.cwd}.`);
    }
    setPreview(undefined);
    setDirection(undefined);
    void loadOverview().catch(() => {});
  }

  return <fieldset disabled={!!busy} className="grid min-w-0 gap-2 border-t border-border pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">{direction ? toCloud ? "Local to Cloud" : "Cloud to local" : "Session handoff"}</h3>
      {direction ? <span className="text-xs text-muted-foreground">{repo}</span> : <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => start("local")}>Cloud to local</Button>
        <Button size="sm" variant="outline" onClick={() => start("cloud")}>Local to Cloud</Button>
      </div>}
    </div>
    {direction && <>
      <p className="text-xs text-muted-foreground">{toCloud
        ? "The Cloud checkout must be clean and on the exact same commit. A new session will replace this task’s conversation."
        : "The local checkout must have the exact same commit. Carbon creates a new session in a separate worktree."}</p>
      {preview ? <>
        <p className="text-xs wrap-anywhere">{selected?.cwd ?? cwd}</p>
        <Review {...preview} />
        {toCloud && <p className="text-xs">The previous Cloud conversation stays read-only. This pauses automatic publishing and revokes preview links.</p>}
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={preview.reviewed}
            onChange={e => setPreview({ ...preview, reviewed: e.target.checked })} />
          I checked the conversation and files for secrets.
        </label>
      </> : <>
        <p className="text-xs text-muted-foreground">Up to 100 text files and 200 KB, including originals and the diff.</p>
        <SelectField label="Local checkout" placeholder="Choose a local checkout" value={cwd || null} options={projects.map(p => ({ value: p.path, label: p.path }))}
          onChange={path => { setCwd(path); setSessionId(""); setError(""); }} />
        {toCloud && cwd && (choices.length ?
          <SelectField label="Local session" placeholder="Choose a local session" value={sessionId || null}
            options={choices.map(s => ({ value: s.sessionId, label: s.title, description: `${s.branch ?? s.cwd} · ${s.sessionId.slice(0, 8)}` }))}
            onChange={value => { setSessionId(value); setError(""); }} /> :
          <p className="text-xs text-muted-foreground">No available local sessions for {cloudProviders[harness as CloudProvider]?.name ?? harness}. Wait for the agent to finish or choose another checkout.</p>)}
      </>}
    </>}
    {busy && <p role="status" className="text-xs text-muted-foreground">{busy}</p>}
    {success && <p role="status">{success}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {direction && <div className="flex flex-wrap justify-end gap-2">
      <Button size="sm" variant="ghost" onClick={() => { setDirection(undefined); setPreview(undefined); setError(""); }}>Cancel</Button>
      {preview ? <Button size="sm" disabled={!preview.reviewed} variant={toCloud ? "destructive" : "default"} onClick={() => run("Copying checkpoint…", transfer)}>
        {toCloud ? "Replace Cloud conversation" : "Create local session"}
      </Button> : <Button size="sm" disabled={!cwd || (toCloud && !selected)} onClick={() => run("Preparing checkpoint…", capture)}>Review checkpoint</Button>}
    </div>}
  </fieldset>;
}
