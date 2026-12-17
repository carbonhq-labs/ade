import { useEffect, useState } from "react";
import { ArrowUp, ExternalLink, LoaderCircle } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@/lib/transport";
import type { PullRequest } from "@/types/events";
import Avatar from "../Avatar";
import { Button } from "../ui/button";
import { PullOptions } from "./PullOptions";

type Person = { login: string; avatarUrl: string };
type Label = { name: string; color: string };
type Options = {
  labels: { nodes: Label[] };
  assignableUsers: { nodes: Person[] };
  pullRequest: {
    url: string;
    viewerCanUpdate: boolean;
    labels: { nodes: Label[] };
    reviewRequests: { nodes: { requestedReviewer: Person | null }[] };
  };
};
type Props = { cwd: string; pr: PullRequest; refresh: () => void };

function edit({ cwd, pr }: Props, change: string, value: string) {
  return invoke<void>("edit_pr", { cwd, number: pr.number, url: pr.url, edit: { change, value } });
}

function usePullRead<T>(command: string, { cwd, pr: { number, updatedAt } }: Props) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    setError("");
    invoke<T>(command, { cwd, number }).then(value => {
      if (live) setData(value);
    }, e => {
      if (live) setError(String(e));
    });
    return () => { live = false; };
  }, [command, cwd, number, updatedAt, version]);
  return { data, error, reload: () => setVersion(v => v + 1) };
}

export function PullFields(props: Props) {
  const { pr } = props;
  const { data, error, reload } = usePullRead<Options>("pr_options", props);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  if (error || data && data.pullRequest.url !== pr.url) return <div className="text-muted-foreground">
    Reviewer and label editing unavailable.
    <Button size="sm" variant="ghost" onClick={reload}>Retry</Button>
    <Button size="sm" variant="ghost" onClick={() => void openUrl(pr.url)}>GitHub <ExternalLink/></Button>
  </div>;
  if (!data) return <span role="status" className="text-muted-foreground">Loading reviewers and labels…</span>;
  const readonly = !data.pullRequest.viewerCanUpdate;
  const requested = data.pullRequest.reviewRequests.nodes.flatMap(r =>
    r.requestedReviewer?.login ? [r.requestedReviewer] : []);
  const reviewers = new Map([...requested, ...data.assignableUsers.nodes].filter(p => p.login !== pr.author).map(p => [p.login, p.avatarUrl]));
  const applied = data.pullRequest.labels.nodes;
  const labels = new Map([...applied, ...data.labels.nodes].map(l => [l.name, l.color]));
  async function toggle(change: string, name: string) {
    if (saving) return;
    setSaving(true);
    setFailure("");
    try {
      await edit(props, change, name);
      reload();
      props.refresh();
    } catch (e) {
      setFailure(String(e));
    } finally {
      setSaving(false);
    }
  }
  return <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center justify-items-start gap-x-4 gap-y-1">
    {pr.state === "OPEN" && <>
      <span className="text-muted-foreground">Reviewers</span>
      <PullOptions field="reviewers" busy={saving} disabled={readonly} options={[...reviewers.keys()]} selected={requested.map(p => p.login)}
        mark={login => <Avatar className="size-4 rounded-full" src={reviewers.get(login) ?? null} name={login}/>}
        toggle={login => void toggle(requested.some(p => p.login === login) ? "removeReviewer" : "addReviewer", login)}/>
    </>}
    <span className="text-muted-foreground">Labels</span>
    <PullOptions field="labels" busy={saving} disabled={readonly} options={[...labels.keys()]} selected={applied.map(l => l.name)}
      mark={name => <span className="inline-block size-2 rounded-full" style={{ backgroundColor: "#" + labels.get(name) }}/>}
      toggle={name => void toggle(applied.some(l => l.name === name) ? "removeLabel" : "addLabel", name)}/>
    {readonly && <span className="col-span-2 text-xs text-muted-foreground">Editing unavailable for this account.</span>}
    {failure && <span className="col-span-2 wrap-anywhere text-destructive" role="alert">{failure}</span>}
  </div>;
}

export function PullComment(props: Props) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function send() {
    if (busy || !text.trim()) return;
    setBusy(true);
    setError("");
    try {
      await edit(props, "comment", text);
      setText(current => current === text ? "" : current);
      props.refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return <div className="mx-3 rounded-2xl border bg-card p-2 shadow-sm focus-within:border-ring">
    <textarea rows={2} className="max-h-64 w-full resize-none bg-transparent px-1 text-ui outline-none field-sizing-content"
      aria-label="Leave a comment" placeholder="Leave a comment" value={text} onChange={e => setText(e.target.value)}
      onKeyDown={e => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void send();
        }
      }}/>
    <div className="flex items-center justify-end gap-2">
      {error && <span role="alert" className="text-xs text-destructive wrap-anywhere">{error}</span>}
      <Button type="button" className="shrink-0 rounded-full" disabled={!text.trim() || busy} size="icon-sm"
        aria-label="Post comment to GitHub" onClick={() => void send()}>
        {busy ? <LoaderCircle className="animate-spin"/> : <ArrowUp/>}
      </Button>
    </div>
  </div>;
}

export function PullDiff(props: Props) {
  const { data, error, reload } = usePullRead<string>("pr_diff", props);
  if (error) return <div className="mx-3 text-ui text-muted-foreground">
    Diff unavailable. <Button size="sm" variant="ghost" onClick={reload}>Retry</Button>
    <Button size="sm" variant="outline" onClick={() => void openUrl(props.pr.url + "/files")}>View on GitHub <ExternalLink/></Button>
  </div>;
  if (data === undefined) return <p role="status" className="mx-3 text-ui">Loading diff…</p>;
  if (!data) return <p className="mx-3 text-ui text-muted-foreground">No changes</p>;
  return <div className="mx-3 grid min-w-0 gap-2">
    {data.split(/^diff --git /m).filter(Boolean).map((chunk, index) => {
      const [file, ...lines] = chunk.trimEnd().split("\n");
      return <details key={index} className="min-w-0 rounded-xl border bg-card" open={index === 0}>
        <summary className="cursor-pointer truncate px-3 py-2 text-ui">{file.split(" b/").at(-1)}</summary>
        <pre className="scrollbar-overlay overflow-auto border-t py-2 text-code">{lines.map((line,i) =>
          <span key={i} className={"block min-w-max px-3 " + (line.startsWith("+") ? "bg-green-500/10 text-accent-add" :
            line.startsWith("-") ? "bg-red-500/10 text-destructive" : line.startsWith("@@") ? "text-muted-foreground" : "")}>{line}{"\n"}</span>)}</pre>
      </details>;
    })}
  </div>;
}
