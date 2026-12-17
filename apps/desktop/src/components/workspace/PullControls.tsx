import { useEffect, useState, type ReactNode } from "react";
import { ArrowUp, ExternalLink, LoaderCircle, Tag, UserRound, Plus } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@/lib/transport";
import type { PullRequest } from "@/types/events";
import { readDraft, useDraft } from "@/hooks/useDraft";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import Avatar from "../Avatar";
import { Button } from "../ui/button";
import { PullOptions } from "./PullOptions";

type Person = { login: string; avatarUrl: string };
type Label = { name: string; color: string };
export type PullCommit = { oid: string; messageHeadline: string; committedDate: string; author: { name: string; user: Person | null } | null };
type Options = {
  labels: { nodes: Label[] };
  assignableUsers: { nodes: Person[] };
  pullRequest: {
    url: string;
    viewerCanUpdate: boolean;
    body?: string;
    headRefOid?: string;
    baseRefOid?: string;
    createdAt?: string;
    mergedAt?: string | null;
    closedAt?: string | null;
    author?: { avatarUrl: string } | null;
    files?: { totalCount: number; nodes: { path: string; additions: number; deletions: number }[] };
    closingIssuesReferences?: { nodes: { number: number; title: string; url: string }[] };
    commits?: { totalCount: number; nodes: { commit: PullCommit }[] };
    labels: { nodes: Label[] };
    reviewRequests: { nodes: { requestedReviewer: Person | null }[] };
  };
};
export type PullProps = { cwd: string; pr: PullRequest; refresh: () => void };

export function edit({ cwd, pr }: PullProps, change: string, value?: string) {
  return invoke<void>("edit_pr", { cwd, number: pr.number, url: pr.url, edit: { change, value } });
}

export function usePullOptions({ cwd, pr: { number, updatedAt, url } }: PullProps) {
  const [data, setData] = useState<Options>();
  const [error, setError] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    setError(false);
    invoke<Options>("pr_options", { cwd, number }).then(value => {
      if (!live) return;
      if (value?.pullRequest?.url === url) setData(value);
      else { setData(undefined); setError(true); }
    }, () => { if (live) { setData(undefined); setError(true); } });
    return () => { live = false; };
  }, [cwd, number, updatedAt, url, version]);
  return { data: data?.pullRequest.url === url ? data : undefined, error, reload: () => setVersion(v => v + 1) };
}
export type PullInfo = Options["pullRequest"];

export function PullFields(props: PullProps & { options: ReturnType<typeof usePullOptions> }) {
  const { pr, options: { data, error, reload } } = props;
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  if (error) return <div className="col-span-2 text-muted-foreground">
    Reviewer and label editing unavailable.
    <Button size="sm" variant="ghost" onClick={reload}>Retry</Button>
    <Button size="sm" variant="ghost" onClick={() => void openUrl(pr.url)}>GitHub <ExternalLink/></Button>
  </div>;
  if (!data) return <span role="status" className="col-span-2 text-muted-foreground">Loading reviewers and labels…</span>;
  const readonly = !data.pullRequest.viewerCanUpdate;
  const requested = data.pullRequest.reviewRequests.nodes.flatMap(r =>
    r.requestedReviewer?.login ? [r.requestedReviewer] : []);
  const reviewers = new Map([...requested, ...data.assignableUsers.nodes].filter(p => p.login !== pr.author).map(p => [p.login, p.avatarUrl]));
  const reviewed = new Map(pr.comments.filter(c => c.kind !== "comment" && !requested.some(p => p.login === c.author))
    .map(c => [c.author, c.avatar]));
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
  return <>
    {(pr.state === "OPEN" || reviewed.size > 0) && <>
      <span><UserRound/>Reviewers</span>
      <div className="flex-wrap">
        {[...reviewed].map(([login, src]) => <Tooltip key={login}>
          <TooltipTrigger asChild><span tabIndex={0}><Avatar className="size-4 rounded-full" src={src} name={login}/></span></TooltipTrigger>
          <TooltipContent>{login} reviewed</TooltipContent>
        </Tooltip>)}
        {pr.state === "OPEN" && <PullOptions field="reviewers" busy={saving} disabled={readonly} options={[...reviewers.keys()]} selected={requested.map(p => p.login)}
        mark={login => <Avatar className="size-4 rounded-full" src={reviewers.get(login) ?? null} name={login}/>}
        toggle={login => void toggle(requested.some(p => p.login === login) ? "removeReviewer" : "addReviewer", login)}/>}
      </div>
    </>}
    <span><Tag/>Labels</span>
    <div><PullOptions field="labels" busy={saving} disabled={readonly} options={[...labels.keys()]} selected={applied.map(l => l.name)}
      mark={name => <span className="inline-block size-2 rounded-full" style={{ backgroundColor: "#" + labels.get(name) }}/>}
      toggle={name => void toggle(applied.some(l => l.name === name) ? "removeLabel" : "addLabel", name)}/></div>
    {readonly && <span className="col-span-2 text-xs text-muted-foreground">Editing unavailable for this account.</span>}
    {failure && <span className="col-span-2 wrap-anywhere text-destructive" role="alert">{failure}</span>}
  </>;
}

export function PullComment(props: PullProps & { dictation?: (target: string) => ReactNode; sent?: () => void }) {
  const key = "pr-comment:" + props.pr.url;
  const [text, setText] = useDraft(key);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function send() {
    if (busy || !text.trim()) return;
    setBusy(true);
    setError("");
    try {
      await edit(props, "comment", text);
      if (readDraft(key) === text) setText("");
      props.sent?.();
      props.refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return <div className="pull-comment conversation-composer mt-4">
    <form className="composer-card" onSubmit={event => { event.preventDefault(); void send(); }}>
      <div className="composer-input-row flex flex-wrap gap-1">
        <textarea rows={1} aria-label="Leave a comment" placeholder="Leave a comment"
          className="scrollbar-overlay field-sizing-content min-w-0 max-w-full resize-none px-1 py-1 text-foreground outline-none placeholder:text-muted-foreground/75"
          style={{ flex: text.includes("\n") ? "1 1 100%" : "1 1 max-content" }}
          value={text} onChange={e => setText(e.target.value)} onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              void send();
            }
          }}/>
        <div className="ml-auto flex shrink-0 items-center gap-1" data-composer-actions data-mic-primary={!text.trim() || undefined}>
          <Tooltip>
            <TooltipTrigger asChild><span tabIndex={0} aria-label="File uploads unavailable" className="grid size-7 place-items-center text-muted-foreground/60"><Plus/></span></TooltipTrigger>
            <TooltipContent>File uploads are only available on GitHub</TooltipContent>
          </Tooltip>
          {props.dictation?.(key)}
          {(!!text.trim() || !props.dictation) && <Button type="submit" disabled={!text.trim() || busy} size="icon-sm"
            aria-label="Post comment to GitHub">{busy ? <LoaderCircle className="animate-spin"/> : <ArrowUp/>}</Button>}
        </div>
      </div>
    </form>
    {error && <p role="alert" className="mt-2 text-xs text-destructive wrap-anywhere">{error}</p>}
  </div>;
}
