import { memo, useRef, useState } from "react";
import { ArrowUpRight, Check, GitPullRequest, RefreshCw } from "lucide-react";
import { Dialog as Primitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input, inputClassName } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { external, request, type Overview } from "@/lib/workspaceCloud";
import { useTaskWorkflow } from "./PrivateWorkflow";

type Delivery = {
  repo: string; base: string; baseSha: string; branch: string; author: string; login: string; head: string;
  number?: number; url?: string; state: "unpublished" | "open" | "closed" | "merged" | "stale"; draft?: boolean;
  checks: { name: string; state: string }[];
  reviews: { author: string; body: string; state: string; comment?: number }[];
  conflict: boolean; mergeable: boolean; hold: boolean; auto: boolean; rounds: number; activity: string[];
  change?: { digest: string; diff: string; files: string[]; openOnly?: boolean };
};
type Action = "deliveryStatus" | "deliveryDiff" | "deliveryPublish" | "deliveryHold" | "deliveryReply" | "deliveryMerge";
type Run = (action: Action, data?: object) => void;
const mergeButton = "bg-accent-merge text-accent-merge-foreground hover:bg-accent-merge-hover";
const passed = (state: string) => state.toLowerCase() === "success";

function mergeBlocker(pr: Delivery) {
  if (pr.hold) return "Publishing is on hold.";
  if (pr.draft) return "Mark this draft ready on GitHub to merge.";
  if (pr.conflict) return "Resolve merge conflicts before merging.";
  if (!pr.checks.length || !pr.checks.every(check => passed(check.state))) return "All checks must pass before merging.";
  if (pr.mergeable !== true || !pr.head) return "GitHub hasn’t cleared this pull request to merge.";
}

export function TaskDelivery({ workspace, id, repo, running, hosted, weight }: {
  workspace: string; id: string; repo: string; running: boolean; hosted?: Overview; weight?: number;
}) {
  const [open, setOpen] = useState(false);
  const [pr, setPr] = useState<Delivery>();
  const [pending, setPending] = useState<Action>();
  const [error, setError] = useState("");
  const [review, setReview] = useState(false);
  const superseded = useRef(false);
  function show(result?: Delivery) {
    if (result?.repo?.toLowerCase() !== repo.toLowerCase()) return setError("This task no longer matches the repository.");
    setPr(result);
    setReview(!!result.change);
  }
  const flow = useTaskWorkflow<Delivery>(hosted, workspace, id, "delivery", result => {
    if (!superseded.current) show(result);
  });
  const hold = useTaskWorkflow<Delivery>(hosted, workspace, id, "hold", result => {
    superseded.current = true;
    show(result);
  });
  async function run(action: Action, data?: object) {
    if (pending || hold.pending) return;
    const pause = hosted && action === "deliveryHold" && data && "hold" in data && data.hold === true;
    if (flow.pending && !pause) return;
    setError("");
    if (hosted) {
      setPr(undefined);
      if (pause) return hold.send(action, data);
      superseded.current = false;
      return flow.send(action, data);
    }
    setPending(action);
    try {
      const result = await request<Delivery>(action, { workspace, id, ...data });
      if (result.repo.toLowerCase() !== repo.toLowerCase()) throw new Error("This task no longer matches the repository.");
      setPr(result);
      setReview(action === "deliveryDiff");
    } catch (e) {
      setPr(undefined);
      setError(e instanceof Error ? e.message : "Couldn’t load the pull request.");
    } finally { setPending(undefined); }
  }
  const status = () => run("deliveryStatus");
  const published = pr?.state === "open";
  const writable = published || pr?.state === "unpublished";
  const url = pr?.number && Number.isSafeInteger(pr.number) && pr.number > 0 && /^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(repo)
    ? `https://github.com/${repo}/pull/${pr.number}` : undefined;
  return <Dialog open={open} onOpenChange={next => {
    if (pending) return;
    setOpen(next);
    if (next) void status();
    else { setPr(undefined); setReview(false); }
  }}>
    <Primitive.Trigger asChild>
      <Button size="sm" variant="outline"><GitPullRequest />Pull request</Button>
    </Primitive.Trigger>
    <DialogContent dismissible={!pending} showClose={!pending} className={`flex max-h-[90dvh] w-[94vw] max-w-2xl flex-col gap-4 overflow-y-auto text-ui wrap-anywhere select-text motion-reduce:animate-none ${hosted ? "bg-background" : ""}`}>
      <header className="grid gap-1 pr-8">
        <DialogTitle className="flex flex-wrap items-center gap-2 text-sm">
          <GitPullRequest className="size-4" /><span>{repo}</span>
          {url && url.toLowerCase() === pr?.url?.toLowerCase() && <Button size="xs" variant="outline" onClick={() => void external(url)}>
            #{pr.number} <ArrowUpRight /><span className="sr-only">Open on GitHub</span>
          </Button>}
          {pr && <span className="font-normal text-muted-foreground capitalize">{pr.draft && published ? "Draft" : pr.state}</span>}
        </DialogTitle>
        <DialogDescription>
          {pr ? <><code>{pr.branch}</code> into <code>{pr.base}</code> · Base <code>{pr.baseSha.slice(0, 8)}</code></> : "GitHub pull request"}
        </DialogDescription>
      </header>
      {pending && <p role="status" className="text-muted-foreground">{
        pending === "deliveryDiff" ? "Reading changes…" : pending === "deliveryStatus" ? "Checking GitHub…" : "Updating pull request…"
      }</p>}
      {flow.notice}
      {hold.notice}
      {(error || (hosted && !pr && !hold.pending)) && <>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {!flow.pending && <Button variant="outline" size="sm" onClick={status}>Refresh status</Button>}
          <Button variant="outline" size="sm" onClick={() => run("deliveryHold", { hold: true })}>Hold publishing</Button>
        </div>
      </>}
      {pr && <fieldset disabled={!!pending || flow.pending || hold.pending} className="grid min-w-0 gap-4">
        {review && running && writable && !pr.hold && pr.change?.digest && pr.change.files.length && pr.change.diff ?
          <Publish key={weight} pr={pr} change={pr.change} run={run} hosted={!!hosted} weight={weight} /> : <>
          {pr.state === "stale" && <p role="alert">The branch or base changed outside Carbon. GitHub writes are blocked.</p>}
          {pr.conflict && <p className="text-destructive">This branch has merge conflicts.</p>}
          {writable && <>
            {pr.hold ? <p>Publishing is on hold. Resuming allows manual actions only.</p>
              : <p className="text-muted-foreground">{running ? review ? "No changes to publish." :
                "Check test output in the task chat, then review the diff before pushing." : "Resume the machine to review changes."}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {!pr.hold && running && <Button size="sm" onClick={() => run("deliveryDiff")}>{published ? "Review update" : "Review changes"}</Button>}
              {(published || pr.hold) && <Button size="sm" variant="outline" onClick={() => run("deliveryHold", { hold: !pr.hold })}>
                {pr.hold ? "Resume manually" : "Hold publishing"}
              </Button>}
              <Button className="ml-auto" variant="ghost" size="sm" onClick={status}><RefreshCw />Refresh</Button>
            </div>
          </>}
          {pr.number && <PullRequest key={`${pr.head}-${pr.hold}-${pr.state}`} pr={pr} run={run} />}
          {!!pr.activity.length && <details>
            <summary className="cursor-pointer font-medium">Activity</summary>
            <ul className="mt-2 grid gap-1 text-muted-foreground">{pr.activity.map((entry, i) => <li key={i}>{entry}</li>)}</ul>
          </details>}
        </>}
      </fieldset>}
    </DialogContent>
  </Dialog>;
}

const Patch = memo(function Patch({ change, head }: { change: NonNullable<Delivery["change"]>; head: string }) {
  return <section className="grid min-w-0 gap-2">
    <details>
      <summary className="cursor-pointer font-medium">{change.files.length} {change.files.length === 1 ? "file" : "files"} {change.openOnly ? "already pushed" : "to push"}
        {head && <> {change.openOnly ? "in" : "on"} <code>{head.slice(0, 8)}</code></>}</summary>
      <ul className="mt-1 max-h-28 overflow-auto font-mono text-xs">{change.files.map(file => <li key={file}>{file}</li>)}</ul>
    </details>
    <pre aria-label="Changes to publish" tabIndex={0} className="max-h-[36dvh] overflow-auto rounded-lg border border-border bg-background py-2 font-mono text-ui leading-5">
      {change.diff.split("\n").map((line, i) => <span key={i} className={"block min-h-[1lh] w-max min-w-full px-3 " +
        (line.startsWith("+") ? "bg-accent-add/10 text-accent-add" : line.startsWith("-") ? "bg-destructive/10 text-destructive" :
          line.startsWith("@@") ? "text-muted-foreground" : "")}>{line}</span>)}
    </pre>
  </section>;
});

function Publish({ pr, change, run, hosted, weight }: {
  pr: Delivery; change: NonNullable<Delivery["change"]>; run: Run; hosted: boolean; weight?: number;
}) {
  const creating = pr.state === "unpublished";
  const [title, setTitle] = useState("");
  const [draft, setDraft] = useState(creating || !!pr.draft);
  const [auto, setAuto] = useState(false);
  const [command, setCommand] = useState("");
  return <>
    <Patch change={change} head={pr.head} />
    <label className="grid gap-1.5">{creating ? "Pull request title" : "Commit title"}
      <Input maxLength={160} value={title} onChange={e => setTitle(e.target.value)} placeholder="Summarize the change for reviewers" />
    </label>
    <div className="grid gap-3">
      {creating && <label className="flex items-center justify-between gap-3">Open as draft<Switch checked={draft} onCheckedChange={setDraft} /></label>}
      {(!hosted || !!weight) && pr.rounds < 2 && <div className="grid gap-1">
        <label className="flex items-center justify-between gap-3">Fix feedback automatically<Switch checked={auto} onCheckedChange={setAuto} /></label>
        <p className="text-xs text-muted-foreground">Allow up to two rounds of fixes, tests and pushes. Carbon may resume this machine
          {hosted ? ` at ${weight}× workspace minutes. Anthropic bills your API key separately.` : " at normal rates."}</p>
        {auto && <label className="mt-2 grid gap-1.5">Test command before each automatic push
          <Input value={command} onChange={e => setCommand(e.target.value)} autoComplete="off" className="font-mono" placeholder="pnpm test" />
          <span className="text-xs text-muted-foreground">Tests run untrusted code in the Cloud checkout. Don’t include secrets.</span>
        </label>}
      </div>}
    </div>
    <p>As <strong>@{pr.login}</strong>, you authorize <strong>{pr.author}</strong> to {change.openOnly ? "open a pull request from" : "commit and push to"} <code>{pr.branch}</code>. Anyone with repository access can see these changes.</p>
    <div className="flex flex-wrap justify-end gap-2">
      {!creating && pr.auto && <Button size="sm" className="mr-auto" variant="outline" onClick={() => run("deliveryHold", { hold: true })}>Hold publishing</Button>}
      <Button size="sm" variant="ghost" onClick={() => run("deliveryStatus")}>Cancel</Button>
      <Button size="sm" disabled={!pr.author || !pr.login || !title.trim() || (auto && !command.trim())}
        onClick={() => run("deliveryPublish", { digest: change.digest, head: pr.head, title: title.trim(), draft, auto, ...(auto && { testCommand: command.trim() }) })}>
        {creating ? `${change.openOnly ? "Open" : "Push and open"} ${draft ? "draft" : "ready"} PR` : "Push update"}
      </Button>
    </div>
  </>;
}

function PullRequest({ pr, run }: { pr: Delivery; run: Run }) {
  const [confirm, setConfirm] = useState("");
  const [reply, setReply] = useState<number>();
  const [body, setBody] = useState("");
  const blocker = mergeBlocker(pr);
  const open = pr.state === "open";
  return <>
    <section className="grid gap-2">
      <h3 className="font-medium">Checks <span className="font-normal text-muted-foreground">· {pr.head.slice(0, 8)}</span></h3>
      {!pr.checks.length && <p className="text-muted-foreground">No checks reported.</p>}
      {pr.checks.map((check, i) => <div key={i} className="flex items-center justify-between gap-2">
        {check.name}
        <span className={passed(check.state) ? "flex items-center gap-1 text-accent-add" : "text-muted-foreground"}>
          {passed(check.state) && <Check className="size-3.5" />}{check.state}
        </span>
      </div>)}
    </section>
    <section className="grid gap-2">
      <h3 className="font-medium">Reviews</h3>
      {!pr.reviews.length && <p className="text-muted-foreground">No reviews yet.</p>}
      {pr.reviews.map((review, i) => <article key={review.comment ?? `review-${i}`} className="grid gap-1 border-l-2 border-border pl-3">
        <div className="flex items-center gap-2">
          <strong>@{review.author}</strong><span className="text-muted-foreground">{review.state.toLowerCase().replaceAll("_", " ")}</span>
          {open && !pr.hold && review.comment && <Button size="xs" variant="ghost" className="ml-auto"
            onClick={() => { setBody(""); setReply(reply === review.comment ? undefined : review.comment); }}>
            {reply === review.comment ? "Cancel" : "Reply"}
          </Button>}
        </div>
        <p className="whitespace-pre-wrap">{review.body}</p>
        {open && !pr.hold && reply && reply === review.comment && <>
          <textarea aria-label={`Reply to ${review.author}`} rows={3} className={`${inputClassName} mt-1 h-auto`} value={body} onChange={e => setBody(e.target.value)} />
          <Button size="sm" className="justify-self-end" disabled={!body.trim()} onClick={() => {
            run("deliveryReply", { head: pr.head, comment: reply, body: body.trim() });
            setReply(undefined);
          }}>Post reply on GitHub</Button>
        </>}
      </article>)}
    </section>
    <p className="text-xs text-muted-foreground">Automatic fixes {pr.auto ? "on" : "off"} · {pr.rounds} of 2 rounds used</p>
    {open && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
      {!blocker && confirm === pr.head ? <>
        <p className="w-full">Merge commit <code>{confirm}</code> into <code>{pr.base}</code>?</p>
        <Button variant="ghost" size="sm" onClick={() => setConfirm("")}>Cancel</Button>
        <Button size="sm" className={mergeButton} onClick={() => run("deliveryMerge", { head: confirm, confirm: true })}>Confirm merge</Button>
      </> : <>
        <span className="mr-auto text-muted-foreground">{blocker ?? `Ready to merge into ${pr.base}`}</span>
        <Button size="sm" className={mergeButton} disabled={!!blocker} onClick={() => setConfirm(pr.head)}>Merge</Button>
      </>}
    </div>}
  </>;
}
