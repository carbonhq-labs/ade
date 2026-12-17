import type { ReactNode } from "react";
import { useState } from "react";
import { ChevronDown, ExternalLink, GitBranch, UserRound, FileDiff, CircleCheck } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useCloudAccount, hasPrivateWorkflows } from "@/lib/workspaceCloud";
import { mergeReadiness, summarizeChecks } from "@/lib/pr";
import type { PullRequest } from "@/types/events";
import Avatar from "../Avatar";
import { Button } from "../ui/button";
import { ReviewForm } from "../settings/Reviews";
import LogoOrb from "../LogoOrb";

export function PullOverview({ pr, children }: { pr: PullRequest; children: ReactNode }) {
  const { w, overview, ready } = useCloudAccount();
  const [expanded, setExpanded] = useState(false);
  const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+\/?$/.exec(pr.url)?.[1];
  const project = ready && w && overview && repo && !overview.preview && !overview.local && !overview.demo &&
    (!overview.hosted || hasPrivateWorkflows(overview)) && w.projects.find(p =>
      p.repo.toLowerCase() === repo.toLowerCase() && p.creator === overview.user.id && !p.archived &&
      (!overview.hosted || p.audience === "private"));
  const reviewers = [...new Map(pr.comments.filter(c => c.kind !== "comment").map(c => [c.author, c])).values()];
  return <div className="mx-3 grid min-w-0 gap-2 text-ui">
    <div className="flex items-center gap-2 text-muted-foreground"><UserRound size={13}/>{pr.author}
      <span className="ml-auto">{mergeReadiness(pr).label}</span>
    </div>
    <div className="flex min-w-0 items-center gap-2"><GitBranch className="size-3.5 shrink-0 text-muted-foreground"/>
      <span className="truncate">{pr.headRefName}</span> → <span className="truncate">{pr.baseRefName}</span>
    </div>
    {!!reviewers.length && <details>
      <summary className="flex w-fit cursor-pointer items-center gap-2 rounded-full py-1 pr-2 hover:bg-muted">
        <span className="flex -space-x-1">{reviewers.slice(0,5).map(c =>
          <Avatar key={c.author} src={c.avatar} name={c.author} className="size-5 ring-2 ring-background"/>)}</span>
        {reviewers.length === 1 ? reviewers[0].author : reviewers.length + " reviewers"}
        <ChevronDown size={12}/>
      </summary>
      {reviewers.map(c => <p key={c.author} className="py-1">{c.author} · {c.kind.replace("_", " ")}</p>)}
    </details>}
    {children}
    {pr.state === "OPEN" && <>
      <Button variant="outline" size="sm" className="w-full rounded-full" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}><LogoOrb state="idle" size={14}/>Carbon review <ChevronDown/></Button>
      {expanded && (project && w && overview
        ? <ReviewForm key={w.id + "/" + project.id} w={w} overview={overview} project={project} pull={pr.number}/>
        : <span className="text-muted-foreground">Carbon review unavailable for this repository.</span>)}
    </>}
  </div>;
}

export function PullGuide({ pr }: { pr: PullRequest }) {
  const status = mergeReadiness(pr);
  const checks = summarizeChecks(pr.checks);
  const threads = pr.comments.filter(c => c.path && !c.resolved);
  return <section className="grid gap-3 px-3 text-ui">
    <h3 className="text-base font-medium">{pr.title}</h3>
    <p>{status.label}{status.detail && " · " + status.detail}</p>
    <button className="flex items-center gap-2 rounded-lg bg-muted/60 p-3 text-left hover:bg-muted" onClick={() => void openUrl(pr.url + "/files")}>
      <FileDiff size={14}/>{pr.changedFiles} changed {pr.changedFiles === 1 ? "file" : "files"} <ExternalLink size={12}/>
    </button>
    <p className="flex gap-2"><CircleCheck size={14}/>{checks.total ? checks.passed + " of " + checks.total + " checks passed" : "No checks reported"}</p>
    {pr.checks.filter(c => c.state === "failure" || c.state === "pending").map((c,i) =>
      <button key={i} className="text-left text-muted-foreground enabled:hover:underline" disabled={!c.url}
        onClick={() => c.url && void openUrl(c.url)}>{c.name} · {c.state}</button>)}
    {!!threads.length && <h4>Unresolved review comments</h4>}
    {threads.map(c => <button key={c.url} className="truncate text-left hover:underline"
      onClick={() => void openUrl(c.url)}>{c.path} · {c.body}</button>)}
  </section>;
}
