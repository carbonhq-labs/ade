import { useContext, useRef, useState, type ReactNode } from "react";

import { invoke, LOCAL, serverOfPath } from "@/lib/transport";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Check, Ellipsis, Eye, Settings, GitPullRequest, GitPullRequestDraft, GitMerge, Link, GitBranch, MessageSquare, Plus, ArrowUpRight,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleSlash,
  Copy,
  ExternalLink,
  MinusCircle,
  X,
} from "lucide-react";

import { PullFields, PullComment, usePullOptions, edit } from "./workspace/PullControls";
import type { Display } from "./workspace/pullDisplayState";
import { PullDiff } from "./workspace/PullDiff";
import { PullSub } from "./workspace/PullDisplayTools";
import { WorkspaceData } from "./workspace/data";
import { PreviewNavigation } from "./WorkspacePreview";
import { openCloudSettings } from "@/lib/workspaceCloud";
import LogoOrb from "./LogoOrb";
import "./workspace/thread-pull-panel.css";
import { PullOverview, PullActivity, PullReview, PullHeading, checkLabel } from "./workspace/PullDetails";
import Avatar from "@/components/Avatar";
import OpenInButton from "@/components/OpenInButton";
import PrStateIcon from "@/components/PrStateIcon";
import { Markdown } from "@/components/chat/Markdown";
import { Button } from "@/components/ui/button";
import Spinner from "@/components/ui/spinner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCopied } from "@/hooks/useCopied";
import type { usePullRequest, PrAction } from "@/hooks/usePullRequest";
import { relativeTime } from "@/lib/format";
import { TERMINAL_OPENER } from "@/lib/openWith";
import {
  firstLine,
  mergeReadiness,
  stripBotMarkers,
  sessionBranch,
  threadLabel,
} from "@/lib/pr";
import { cn } from "@/lib/utils";
import type {
  MergeMethod,
  PrCheck,
  PrComment,
  PrUnavailable,
  PullRequest,
} from "@/types/events";

/// Everything the panel needs, owned by `App` — see [usePullRequest]. The panel
/// draws it and nothing more, because the tab row above it reads the same data
/// to decide whether to exist and where to sit.
type PrData = ReturnType<typeof usePullRequest>;

type PrPanelProps = PrData & {
  select: (number: number) => void;
  newThread: (pr: PullRequest) => void;
  dictation?: (target: string) => ReactNode;
  missing?: { number: number; clear: () => void };
  /// The branch this session's work lands on. Null for a session in a
  /// directory that is not a repo.
  branch: string | null;
  /// Where this session runs, which is the directory a terminal opened from
  /// the missing-CLI state lands in — so the command it was opened to paste
  /// runs against this repo.
  cwd: string;
  /// What a null `branch` says, for a caller that is not a session.
  noBranch?: string;
};

/// What to say when we couldn't ask, in the words of what the reader would do
/// about it. `no_remote` hides the tab outright, so it is here only for the
/// window between a stale render and the tab going away; `no_cli` gets a block
/// of its own below rather than a line, since it is the one of these the reader
/// has never heard of.
const UNAVAILABLE: Record<PrUnavailable["kind"], string> = {
  no_cli: "GitHub CLI (gh) is not installed.",
  not_authenticated: "GitHub CLI is not logged in. Run `gh auth login` to see pull requests here.",
  no_remote: "This directory has no GitHub remote.",
  other: "",
};

/// Homebrew, because this app is macOS only and that is how `gh` arrives here.
/// A reader without it has the command to search for, which is the same place
/// GitHub's own install page would have sent them.
const INSTALL_COMMAND = "brew install gh";
/// On a server, `carbon setup`'s pick-list, which installs `gh` from its release
/// tarball whatever the distribution.
const SERVER_INSTALL_COMMAND = "carbon setup";
const LOGIN_COMMAND = "gh auth login";

export default function PrPanel({
  select, newThread, dictation,
  missing,
  branch,
  cwd,
  prs,
  error,
  loading,
  acting,
  act,
  refresh,
  noBranch = "This session is not on a branch, so it has no pull request.",
}: PrPanelProps) {
  if (!branch) {
    return <Empty>{noBranch}</Empty>;
  }

  // An error only takes the pane when there is nothing to take it from. A
  // refresh that failed against rows already on screen is reported under the
  // header instead, where it can't hide what it failed to update.
  if (!prs.length && (error?.kind === "no_cli" || error?.kind === "not_authenticated")) {
    return <MissingCli kind={error.kind} cwd={cwd} loading={loading} refresh={refresh} />;
  }
  if (!prs.length && error) {
    return <Empty tone="error">{UNAVAILABLE[error.kind] || errorText(error)}</Empty>;
  }
  if ((!prs.length || missing) && loading) return <Empty>Looking for a pull request…</Empty>;
  if (missing) {
    const repo = prs[0]?.url.match(/^(https:\/\/[^/]+\/[^/]+\/[^/]+)\/pull\/\d+$/)?.[1];
    return <Empty>
      Pull request #{missing.number} is unavailable in this panel.
      <span className="mt-3 flex flex-wrap justify-center gap-2">
        {repo && <Button size="sm" variant="outline" onClick={() => void openUrl(`${repo}/pull/${missing.number}`)}>Open on GitHub</Button>}
        <Button size="sm" variant="ghost" onClick={missing.clear}>Show recent pull requests</Button>
      </span>
    </Empty>;
  }
  if (!prs.length) {
    return (
      <Empty>
        No pull request for <code className="text-foreground">{branch}</code>.
      </Empty>
    );
  }

  return <>
    {error && <p role="alert" className="px-3 py-2 text-ui text-destructive">{UNAVAILABLE[error.kind] || errorText(error)}</p>}
    <PrRow key={cwd + prs[0].url} {...{cwd, prs, act, acting, refresh, select, newThread, dictation}}/>
  </>;
}

function errorText(error: PrUnavailable): string {
  return error.kind === "other" ? error.detail : "";
}

/// The two states the reader can install or log their way out of, and the only
/// place in the app that says what `gh` is for.
///
/// Muted, not the error tone: nothing failed. They are in a GitHub repo — the
/// backend answers `no_remote` and hides the tab where they are not — and have
/// simply never set up the thing this pane runs on, which nobody could guess.
/// So the pane spends its space on the cure rather than on a complaint.
///
/// **Copied, never run**, which is the whole shape of the two controls. macOS
/// lets no app put text on another's prompt without an Accessibility grant, so
/// the honest offers are "here is the command" and "here is somewhere to paste
/// it" — and a button that ran an install on the reader's behalf would be this
/// app deciding what to execute in their shell. The copy sits *on* the command
/// because that is the thing being taken; the terminal opens at the session's
/// own directory, so what they paste runs against this repo.
///
/// **Recheck rather than "restart Carbon"**: `recheck_gh` throws away the cached
/// absence, so an install made on this pane's say-so is found from this pane.
/// It says when it still finds nothing, since a button that redraws the same
/// screen reads as a broken button — the one thing a pane asking for an install
/// cannot afford to look like. The logged-in half has no such answer to give
/// (`gh` is right there; only GitHub knows whether the login took), so it
/// leans on `loading` instead, which is the same promise made quieter.
///
/// `cwd` also names the machine: on a server the command is that server's to
/// run, the recheck asks its `gh`, and no Mac terminal is offered.
export function MissingCli({
  kind,
  cwd,
  loading,
  refresh,
  lead,
}: {
  kind: "no_cli" | "not_authenticated";
  cwd: string;
  loading: boolean;
  refresh: () => void;
  /// The sentence over the command; the PR panel's by default.
  lead?: ReactNode;
}) {
  const [copied, copy] = useCopied();
  const [checking, setChecking] = useState(false);
  const [stillMissing, setStillMissing] = useState(false);

  const server = serverOfPath(cwd);
  const command =
    kind === "not_authenticated" ? LOGIN_COMMAND : server === LOCAL ? INSTALL_COMMAND : SERVER_INSTALL_COMMAND;

  const recheck = async () => {
    // Logging in changes nothing about where `gh` is, so that half only asks
    // GitHub again.
    if (kind !== "no_cli") return refresh();

    setChecking(true);
    setStillMissing(false);
    try {
      // A rejection is the bridge failing, which is no answer about `gh` — but
      // it leaves the reader on this same pane either way, so it reads as the
      // miss it is indistinguishable from.
      if (await invoke<boolean>("recheck_gh", {}, server)) refresh();
      else setStillMissing(true);
    } catch {
      setStillMissing(true);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6">
      <p className="max-w-64 text-balance text-center text-ui text-muted-foreground">
        {lead ??
          (kind === "no_cli"
            ? "This branch's pull requests belong here. Carbon reads them through GitHub's CLI."
            : "GitHub's CLI is here but not logged in.")}
      </p>

      {/* The copy rides the command rather than sitting with the buttons
          below: it acts on this string and nothing else, where the row under
          it is about where to put it. `pr-1` against `pl-2` — the button
          carries its own padding on the side the text doesn't. */}
      <div className="flex items-center gap-1 rounded-md border border-border py-1 pr-1 pl-2 dark:border-input">
        <code className="font-mono text-code text-foreground">{command}</code>
        <button
          type="button"
          aria-label={`Copy ${command}`}
          onClick={() => void copy(command)}
          className="flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </button>
      </div>

      <div className="flex items-center gap-1.5">
        {/* Opens a terminal and nothing else — see [TERMINAL_OPENER]. Draws
            nothing where no terminal was detected, which on a mac cannot
            happen. */}
        <OpenInButton path={cwd} opener={TERMINAL_OPENER} />
        <Button
          variant="ghost"
          size="sm"
          className="h-6"
          disabled={checking || loading}
          onClick={() => void recheck()}
        >
          {checking || loading ? "Looking…" : "Recheck"}
        </Button>
      </div>

      {stillMissing && (
        <p className="max-w-64 text-balance text-center text-ui text-muted-foreground">
          Still no <code className="text-foreground">gh</code> — Carbon looks where your login shell
          looks.
        </p>
      )}
    </div>
  );
}

type View = "Overview" | "Guide" | "Diff";

function PrRow({ cwd, prs, refresh, select, newThread, dictation, act, acting }: Pick<PrPanelProps,
  "cwd" | "prs" | "refresh" | "select" | "newThread" | "dictation" | "act" | "acting">) {
  const pr = prs[0];
  const controls = { cwd, pr, refresh };
  const options = usePullOptions(controls);
  const info = options.data?.pullRequest;
  const workspace = useContext(WorkspaceData);
  const thread = workspace?.items.find(t => t.sessionId === workspace.pullOwner);
  const open = useContext(PreviewNavigation);
  const [displays] = useState(() => new Map<string, Display>());
  const [view, setView] = useState<View>("Overview");
  const [filter, setFilter] = useState("All");
  const [copied, copy, failed] = useCopied();
  const [confirm, setConfirm] = useState<MergeMethod | "close" | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const checks = useRef<HTMLDetailsElement>(null);
  const review = useRef<HTMLDivElement>(null);
  const busy = acting || saving;
  const readiness = mergeReadiness(pr);
  const editable = info?.viewerCanUpdate && !options.error;
  const canMerge = pr.state === "OPEN" && !pr.isDraft && readiness.tone === "ready";
  function switchTo(tab: View) {
    setConfirm(null);
    setView(tab);
    scroll.current?.scrollTo(0, 0);
  }
  function showReview() {
    switchTo("Overview");
    requestAnimationFrame(() => {
      const section = review.current?.querySelector("details");
      if (section) section.open = true;
      review.current?.scrollIntoView({ block: "center" });
    });
  }
  async function change(kind: "draft" | "close") {
    if (busy || !editable) return;
    setFailure("");
    setSaving(true);
    try {
      await edit(controls, kind);
      refresh();
    } catch (e) { setFailure(String(e)); }
    finally { setSaving(false); }
  }
  const statusItems = pr.isDraft ?
    <DropdownMenuItem disabled={busy} onSelect={() => void act(pr.number, { kind: "ready" })}><GitPullRequest/>Mark ready for review</DropdownMenuItem> :
    <DropdownMenuItem disabled={busy || !editable} onSelect={() => void change("draft")}><GitPullRequestDraft/>Convert to draft</DropdownMenuItem>;
  const status = pr.state === "OPEN" ? <DropdownMenu>
    <DropdownMenuTrigger><PrStateIcon pr={pr}/>{pr.isDraft ? "Draft" : readiness.label}<ChevronDown/></DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="pull-menu">{statusItems}</DropdownMenuContent>
  </DropdownMenu> : <><PrStateIcon pr={pr}/>{pr.state === "MERGED" ? "Merged" : "Closed"}</>;
  const heading = <PullHeading pr={pr} info={info}/>;
  const toolbar = (tools: ReactNode) => <>
    <div className="pull-toolbar">
      {(["Overview", "Guide", "Diff"] as const).map(tab =>
        <button key={tab} className="pull-control" aria-pressed={tab === view} onClick={() => switchTo(tab)}>{tab}</button>)}
      <span className="flex-1"/>
      {tools}
      {view === "Guide" && pr.state === "OPEN" && <DropdownMenu>
        <DropdownMenuTrigger className="pull-control guide-review" aria-label="Carbon Review">
          <LogoOrb state="idle" size={14}/><span>Carbon Review</span><ChevronDown/>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="pull-menu">
          <DropdownMenuItem onSelect={showReview}><Eye/>View review</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openCloudSettings.emit("workspaceReviews")}><Settings/>Review settings</DropdownMenuItem>
          <DropdownMenuItem disabled>Per-review depth unavailable</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>}
      {pr.state === "OPEN" && <DropdownMenu>
        <DropdownMenuTrigger disabled={busy} className="pull-control" aria-label="Merge">
          {busy ? <Spinner/> : <GitPullRequest/>}<span>Merge</span><ChevronDown/>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="pull-menu w-72" align="end">
          <DropdownMenuLabel>Merge into {pr.baseRefName}</DropdownMenuLabel>
          {!canMerge && <p className="px-2 py-1 text-xs text-muted-foreground">{readiness.label} {readiness.detail}</p>}
          {(["squash","merge","rebase"] as const).map(method => <DropdownMenuItem key={method}
            disabled={!canMerge} onSelect={() => setConfirm(method)}>
            <div>{METHOD_LABEL[method]}<p className="text-xs text-muted-foreground">{METHOD_DETAIL[method]}</p></div>
          </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>}
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="Pull request options"><Ellipsis/></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="pull-menu min-w-52 max-w-80">
          <DropdownMenuItem onSelect={() => void openUrl(pr.url)}><ExternalLink/>Open in GitHub</DropdownMenuItem>
          <PullSub label="Copy" icon={<Copy/>}>
            <DropdownMenuItem disabled><Link/>Copy link to guide · Unavailable</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void copy(pr.url)}><Link/>Copy GitHub link</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void copy(pr.headRefName)}><GitBranch/>Copy branch name</DropdownMenuItem>
          </PullSub>
          <PullSub label="Threads" icon={<MessageSquare/>}>
            {thread && workspace?.items.filter(t => t.sessionId === thread.sessionId ||
              t.projectPath === thread.projectPath && sessionBranch(t) === pr.headRefName).map(t =>
              <DropdownMenuItem className="max-w-64" key={t.sessionId} onSelect={() => open(t.sessionId)}>
                <MessageSquare/><span className="truncate">{t.title || t.branch}</span>
              </DropdownMenuItem>)}
            <DropdownMenuSeparator/>
            <DropdownMenuItem onSelect={() => newThread(pr)}><Plus/>New thread with PR</DropdownMenuItem>
          </PullSub>
          {pr.state !== "MERGED" && <DropdownMenuSeparator/>}
          {pr.state === "OPEN" && <>
            {statusItems}
            <DropdownMenuItem disabled={!canMerge || busy} onSelect={() => setConfirm("squash")}><GitMerge/>Merge pull request</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" disabled={busy || !editable} onSelect={() => setConfirm("close")}><X/>Close pull request</DropdownMenuItem>
          </>}
          {pr.state === "CLOSED" && <DropdownMenuItem disabled={busy} onSelect={() => void act(pr.number, {kind:"reopen"})}>
            <GitPullRequest/>Reopen pull request
          </DropdownMenuItem>}
          {prs.length > 1 && <>
            <DropdownMenuSeparator/><DropdownMenuLabel>On this branch</DropdownMenuLabel>
            {prs.map(p => <DropdownMenuItem key={p.url} onSelect={() => select(p.number)}>
              <PrStateIcon pr={p}/>#{p.number}<span className="truncate">{p.title}</span>{p === pr && <Check className="ml-auto"/>}
            </DropdownMenuItem>)}
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {confirm && <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-ui">
      <span className="mr-auto wrap-anywhere">{confirm === "close" ? "Close #" + pr.number : METHOD_LABEL[confirm] + " #" + pr.number + " into " + pr.baseRefName}?</span>
      <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>Cancel</Button>
      <Button size="sm" disabled={busy || (confirm === "close" ? !editable : !canMerge)}
        variant={confirm === "close" ? "destructive" : "default"}
        onClick={() => {
          setConfirm(null);
          if (confirm === "close") void change("close");
          else void act(pr.number, {kind: "merge", method: confirm});
        }}>{confirm === "close" ? "Confirm close" : "Confirm merge"}</Button>
    </div>}
    {failure && <p role="alert" className="px-3 py-1 text-destructive">{failure}</p>}
    {(copied || failed) && <span role="status" className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full border bg-popover px-3 py-1 shadow">{failed ? "Copy failed" : "Copied"}</span>}
  </>;

  return <section className="pull-panel relative" data-view={view}>
    {view === "Overview" && toolbar(null)}
    {view !== "Overview" && <PullDiff {...controls} displays={displays} guide={view === "Guide"} info={info} heading={heading} toolbar={toolbar} copy={copy}/>}
    <div ref={scroll} className="pull-scroll scrollbar-overlay" hidden={view !== "Overview"}>
      <PullOverview pr={pr} info={info} copy={copy} onDiff={() => switchTo("Diff")} status={status}
        onChecks={() => {
          if (!checks.current) return;
          checks.current.open = true;
          checks.current.scrollIntoView({block: "center"});
        }}>
        <PullFields {...controls} options={options}/>
      </PullOverview>
      {pr.state !== "OPEN" && pr.headRefExists && !pr.isCrossRepository && <BranchCleanup pr={pr} acting={busy} act={act}/>}
      {!!pr.checks.length && <details open className="pull-section" ref={checks}>
        <summary>Checks <ChevronDown/><span className="ml-auto">{checkLabel(pr)}</span></summary>
        {pr.checks.map((check,i) => <CheckRow key={check.name + i} check={check}/>)}
      </details>}
      <div ref={review}><PullReview pr={pr}/></div>
      <PullActivity pr={pr} info={info} filter={filter} setFilter={setFilter} render={comment => <CommentCard comment={comment}/>}/>
      <PullComment {...controls} dictation={dictation} sent={() => {
        if (filter === "Agents & bots") setFilter("Comments");
        requestAnimationFrame(() => scroll.current?.scrollTo(0,scroll.current.scrollHeight));
      }}/>
    </div>
  </section>;
}

/// Kept clickable-looking while a write is in flight.
///
/// `disabled` is still set — the guard against a second click is the point —
/// but its 50% fade is dropped. A button that dims and keeps its label says
/// only "not now"; one that spins and renames itself to the verb in progress
/// says what it is doing, which is the question during the two seconds a merge
/// takes. The base sets `disabled:pointer-events-none`, so the cursor already
/// stops promising a click without any help here.
const BUSY = "disabled:opacity-100";

/// The verb, while it is happening.
function busyLabel(kind: PrAction["kind"]): string {
  return {
    merge: "Merging…",
    reopen: "Reopening…",
    ready: "Marking ready…",
    delete_branch: "Deleting…",
  }[kind];
}

/// The head branch, and the one button that removes it.
///
/// Only ever drawn where the branch is still on the remote (`headRefExists`),
/// because deleting a ref twice is a 422 rather than a no-op — so the guard is
/// the row existing, not the call being safe to repeat. And never for a fork's
/// branch, which is not this repo's to delete; the backend refuses those too,
/// so this decides whether to *offer* rather than whether it is allowed.
///
/// The branch is named here and nowhere else on the pane: the header carries
/// the *session's* branch, which for a PR opened from another checkout is a
/// different string, and this is the one action where deleting the wrong one
/// cannot be undone from this window.
function BranchCleanup({
  pr,
  acting,
  act,
}: {
  pr: PullRequest;
  acting: boolean;
  act: (number: number, action: PrAction) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);

  return (
    <section className="flex min-h-7 items-center gap-2 px-3">
      <p className="min-w-0 truncate text-ui text-muted-foreground" title={pr.headRefName}>
        <span className="text-muted-foreground/50">branch</span> {pr.headRefName}
      </p>

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {confirming ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              className={BUSY}
              disabled={acting}
              onClick={() => {
                setConfirming(false);
                void act(pr.number, { kind: "delete_branch" });
              }}
            >
              {acting && <Spinner />}
              {acting ? busyLabel("delete_branch") : "Delete branch"}
            </Button>
          </>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className={BUSY}
            disabled={acting}
            onClick={() => setConfirming(true)}
          >
            Delete branch
          </Button>
        )}
      </div>
    </section>
  );
}

const METHOD_LABEL: Record<MergeMethod, string> = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
};

/// What each one does to the base branch's history, in the one line that
/// actually distinguishes them. Spelled out in the menu rather than left to be
/// known: this is the only irreversible choice on the pane.
const METHOD_DETAIL: Record<MergeMethod, string> = {
  squash: "All commits become one new commit on the base.",
  merge: "Every commit is kept, plus a merge commit joining the two histories.",
  rebase: "Each commit is replayed onto the base. Linear history, new SHAs.",
};

const CHECK_ICON: Record<PrCheck["state"], { Icon: typeof Check; tone: string }> = {
  success: { Icon: Check, tone: "text-accent-add" },
  failure: { Icon: X, tone: "text-destructive" },
  // Spins, because a running check is the one row on this pane that is going to
  // change on its own — and the poll that changes it is invisible otherwise.
  pending: { Icon: CircleDashed, tone: "text-accent-command animate-spin [animation-duration:3s]" },
  skipped: { Icon: MinusCircle, tone: "text-muted-foreground" },
  cancelled: { Icon: CircleSlash, tone: "text-muted-foreground" },
  neutral: { Icon: MinusCircle, tone: "text-muted-foreground" },
};

function CheckRow({ check }: { check: PrCheck }) {
  const { Icon, tone } = CHECK_ICON[check.state];

  return <details className="pull-check">
    <summary><Icon className={tone}/><span className="min-w-0 truncate">{check.name}</span>
      {check.url && <button className="ml-auto" aria-label={"Open log for " + check.name} onClick={e => {
        e.preventDefault();
        void openUrl(check.url!);
      }}><ArrowUpRight/></button>}
    </summary>
    <span className="inline-flex items-center gap-1.5"><Avatar src={check.avatar} name={check.name}/>
      {check.workflow && check.workflow + " · "}{check.state}</span>
  </details>;
}

/// What a review's verdict is called, in the words GitHub uses. A plain comment
/// gets none — "commented" beside a comment is the row saying its own type.
const VERDICT: Record<PrComment["kind"], { word?: string; tone?: string }> = {
  comment: {},
  approved: { word: "approved", tone: "text-accent-add" },
  changes_requested: { word: "requested changes", tone: "text-destructive" },
  reviewed: { word: "reviewed", tone: "text-muted-foreground" },
};

/// One entry on the timeline, collapsed until opened.
///
/// All of them, including reviews: a list where some rows are open and some are
/// closed reads as an accident rather than a rule, and the first line each one
/// shows is enough to decide which is worth the click. The verdict — approved,
/// requested changes — is carried by a coloured word in the closed row, so the
/// one thing worth knowing without opening anything is already there.
///
/// The author's picture stands in for the icon that used to sit here. It says
/// who in the same space, and a column of identical speech bubbles said nothing
/// at all.
///
/// A review opens onto what it said and every file comment it left, so the
/// timeline stays a list of things people did rather than one of every sentence
/// they wrote. A row that only holds file comments has no body at all, and is
/// then the only thing naming who left them.
function CommentCard({ comment }: { comment: PrComment }) {
  const { word, tone } = VERDICT[comment.kind];
  const body = stripBotMarkers(comment.body);
  const replies = comment.replies;

  const [open, setOpen] = useState(false);
  const expandable = Boolean(body) || replies.length > 0;
  const preview = !open && Boolean(body);
  const count = !open && replies.length > 0;

  return (
    <article className="mt-3 px-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={!expandable}
        className="flex w-full cursor-pointer items-center gap-1.5 py-0.5 text-left text-ui disabled:cursor-default"
      >
        <ChevronRight
          className={cn(
            "size-3 shrink-0 text-muted-foreground/60 transition-transform",
            open && "rotate-90",
            !expandable && "invisible",
          )}
        />
        {/^carbon(?:-bot|\[bot\])?$/i.test(comment.author) ? <LogoOrb state="idle" size={13}/> : <Avatar src={comment.avatar} name={comment.author} />}
        <span className="shrink-0 text-sidebar-foreground">{comment.author}</span>
        {word && <span className={cn("shrink-0", tone)}>{word}</span>}

        {/* Where the note hangs, which for an inline comment is most of what it
            is about. It keeps its width where the preview gives way, since a
            half-clipped filename names nothing. */}
        {comment.path && (
          <span className="shrink-0 font-mono text-muted-foreground" title={comment.path}>
            {threadLabel(comment.path)}
          </span>
        )}
        {comment.resolved && <span className="shrink-0 text-muted-foreground/60">resolved</span>}

        {/* Closed, the first line stands in for the body — a row that says only
            who wrote it makes the reader open every one to find the one that
            matters. */}
        {preview && (
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{firstLine(body)}</span>
        )}

        {/* The preview is the only thing here that flexes, so whatever comes
            first after it takes the push to the right edge in its place. */}
        {count && (
          <span className={cn("shrink-0 text-muted-foreground", !preview && "ml-auto")}>
            {replies.length} {replies.length === 1 ? "reply" : "replies"}
          </span>
        )}

        <span className={cn("shrink-0 text-muted-foreground", !preview && !count && "ml-auto")}>
          {relativeTime(comment.createdAt)}
        </span>
      </button>

      {open && (
        <div className="mb-1 mt-1 flex flex-col gap-2 pl-6">
          {/* Bot comments carry tables, badges and preview links, so this is
              real markdown rather than text — a Vercel comment rendered flat is
              a wall of pipe characters. */}
          {body && <Markdown className="text-ui">{body}</Markdown>}

          <Nest comments={replies} />
          <button className="pull-blue w-fit" onClick={() => void openUrl(comment.url)}>View on GitHub <ExternalLink/></button>
        </div>
      )}
    </article>
  );
}

/// What is folded inside a row: a review's file comments, or a file comment's
/// replies.
///
/// Indented and hung off a rule. Space alone was not enough — anything drawn at
/// the body's own margin reads as another comment, and this pane is already a
/// stack of comments — so the rule is what says these belong to the row above
/// rather than to the PR. Nothing here collapses: it is already behind one
/// disclosure, and a second click to read a two-line reply is a click to find
/// out there was nothing to find.
function Nest({ comments }: { comments: PrComment[] }) {
  if (!comments.length) return null;

  return (
    <div className="flex flex-col gap-3 border-l border-border pl-3">
      {comments.map((comment, i) => (
        <Nested key={`${comment.author}-${comment.createdAt}-${i}`} comment={comment} />
      ))}
    </div>
  );
}

/// One of them, with whatever is folded inside it.
///
/// It names its author for the reason the timeline row does — a thread is two
/// people talking, and a wall of bodies says nothing about who is answering
/// whom — but at a smaller mark and a muted name, so what was said and what it
/// was said *to* are told apart before either is read. A file comment leads
/// with the file, which is what makes one worth opening at all.
function Nested({ comment }: { comment: PrComment }) {
  const body = stripBotMarkers(comment.body);

  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-1.5 text-ui">
        {comment.path && (
          <span className="min-w-0 truncate font-mono text-sidebar-foreground" title={comment.path}>
            {threadLabel(comment.path)}
          </span>
        )}
        <Avatar src={comment.avatar} name={comment.author} className="size-3.5 text-[8px]" />
        <span className="shrink-0 text-muted-foreground">{comment.author}</span>
        {comment.resolved && <span className="shrink-0 text-muted-foreground/60">resolved</span>}
        <span className="shrink-0 text-muted-foreground/60">
          {relativeTime(comment.createdAt)}
        </span>
      </div>
      {body && <Markdown className="text-ui">{body}</Markdown>}
      <Nest comments={comment.replies} />
    </div>
  );
}

function Empty({
  children,
  tone = "muted",
}: {
  children: React.ReactNode;
  tone?: "muted" | "error";
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <p
        className={cn(
          "max-w-72 text-balance text-center text-ui",
          tone === "error" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {children}
      </p>
    </div>
  );
}
