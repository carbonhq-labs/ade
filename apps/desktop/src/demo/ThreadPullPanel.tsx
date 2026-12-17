import { handoff } from "./handoff";
import { checkNames } from "./threadWorkspace";
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUp, ArrowUpRight, Check, ChevronDown, ChevronRight, CircleCheck, CircleDashed,
  Copy, Ellipsis, Eye, FileText, Folder, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest,
  Link, MessageSquare, Plus, Settings, Tag, UserRound, X } from "lucide-react";
import { AddContext } from "@/components/composer/ComposerToolbar";
import DictateControl from "@/components/composer/DictateControl";
import { Button } from "@/components/ui/button";
import { IS_MAC } from "@/lib/platform";
import { PreviewNavigation } from "@/components/WorkspacePreview";
import GitHubIcon from "@/components/GitHubIcon";
import LogoOrb from "@/components/LogoOrb";
import { PullChanges } from "./PullChanges";
import { DisplayTools, PullSub } from "@/components/workspace/PullDisplayTools";
import { PullPicker } from "./PullPicker";
import PrStateIcon from "@/components/PrStateIcon";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openIssue } from "@/lib/issue";
import { basename } from "@/lib/format";
import { question, threadActions } from "./ThreadActions";
import { ThreadActivity } from "@/components/workspace/ThreadActivity";
import { WorkspaceLogo } from "@/components/workspace/ThreadHero";
import type { Team } from "./threadTeam";
import { defaultReviewDepth, type Details, type PullPreview, type PullState } from "./pullPreview";
import author from "./pullAuthor.jpg";
import "@/components/workspace/thread-pull-panel.css";

type View = "Overview" | "Guide" | "Diff";
const views: View[] = ["Overview", "Guide", "Diff"];
const filters = ["All", "Comments", "Agents & bots"];
const events = { opened: GitPullRequest, merged: GitMerge, commit: GitCommitHorizontal, comment: MessageSquare,
  review: () => <LogoOrb state="idle" size={12} />, update: CircleDashed };

function Menu({ label, trigger, children, align, style }: {
  label: string; trigger: ReactNode; children: ReactNode; align?: "start" | "end"; style?: string;
}) {
  return <DropdownMenu>
    <DropdownMenuTrigger className={style} aria-label={label}>{trigger}</DropdownMenuTrigger>
    <DropdownMenuContent align={align} className="pull-menu min-w-44 max-w-sm">{children}</DropdownMenuContent>
  </DropdownMenu>;
}

function BranchStats({ data }: { data: Details }) {
  const { pr, repo } = data;
  const tests = repo.changes.filter(file => /(?:test|spec)\./.test(file.path));
  const added = tests.reduce((n, f) => n + f.added, 0);
  const removed = tests.reduce((n, f) => n + f.removed, 0);
  return <Tooltip>
    <TooltipTrigger asChild>
      <span tabIndex={0} className="pull-stats"><span>+{pr.additions}</span> <span>−{pr.deletions}</span></span>
    </TooltipTrigger>
    <TooltipContent side="bottom" className="grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-1 text-xs">
      <span>Code</span><span className="text-accent-add">+{pr.additions - added}</span><span className="text-destructive">−{pr.deletions - removed}</span>
      <span>Tests · {tests.length} files</span><span>+{added}</span><span>−{removed}</span>
    </TooltipContent>
  </Tooltip>;
}

function Description({ data, diff }: { data: Details; diff: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const { pr, thread } = data;
  const path = (label: string, folder = false) => <button onClick={diff}>{folder ? <Folder /> : <FileText />}{label}</button>;
  return <section className="pull-description">
    {pr.number === 66 ? <>
      <p>The Repo layout section left out two of the apps in {path("apps/", true)}. This adds {path("apps/cloud")} and {path("apps/cli")} and fixes the intro line. The pnpm workspace has four apps (desktop, web, docs, cloud). The Rust CLI (a Cargo crate) and the iOS app sit outside it.</p>
      <p>{path("apps/island")} is left out on purpose because it is being removed from Carbon.</p>
      <p><code>AGENTS.md</code> is a symlink to <code>CLAUDE.md</code>, so only <code>CLAUDE.md</code> changes. This is housekeeping, so there is no issue.</p>
    </> : <>
      {pr.number === handoff.number && thread.issues.map(issue => <p key={issue.id}>
        {pr.state === "MERGED" ? "Closed" : "Closes"} <button onClick={() => openIssue(issue)}>{issue.identifier}</button>
      </p>)}
      <p>{pr.number === 49 ? "The welcome screen now opens with a project picker and a shorter path to the first task." :
        pr.number === 48 ? "Cloud workspaces can resume a conversation after the machine goes to sleep. The handoff keeps the same branch and message history." :
        pr.number === 52 ? "Run a preview on a private Cloud machine before sharing it with anyone." :
        pr.number === 56 ? "Only the owner can view a private preview by default." : handoff.description}</p>
      {expanded && <><p>See the <button onClick={diff}>file changes</button> for the exact patch on <code>{thread.branch}</code>.</p>
        <details><summary>Agent notes</summary>Checked the working tree and ran the focused tests before opening the pull request.</details></>}
      <button className="pull-secondary" onClick={() => setExpanded(!expanded)}>Show {expanded ? "less" : "more"} <ChevronDown className={expanded ? "rotate-180" : ""} /></button>
    </>}
  </section>;
}

function ReviewMenu({ state, refresh, trigger, align = "end", children }: {
  state: PullState; refresh: () => void; trigger: ReactNode; align?: "start" | "end"; children?: ReactNode;
}) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
    <DropdownMenuContent align={align} collisionPadding={8} className="w-56 rounded-2xl p-1.5 shadow-lg">
      {children && <>{children}<DropdownMenuSeparator className="mx-1" /></>}
      <DropdownMenuLabel className="px-2.5 text-xs font-normal">Review depth</DropdownMenuLabel>
      <DropdownMenuRadioGroup aria-label="Review depth" value={state.level} onValueChange={level => {
        state.level = level;
        refresh();
      }}>
        {["Low", "Medium", "High"].map((level, index) => (
          <DropdownMenuRadioItem key={level} value={level}
            className="h-7 gap-2 rounded-full pl-2.5 text-ui focus:bg-foreground/[0.075]">
            <svg aria-hidden viewBox="0 0 14 14" className="size-3.5 fill-current text-muted-foreground">
              {[5, 8, 11].map((height, i) => <rect key={height} x={1 + i * 4.5} y={12.5 - height}
                width="3" height={height} rx="1" opacity={i <= index ? 1 : .24} />)}
            </svg>
            {level}
            {level === defaultReviewDepth && <span className="text-xs text-muted-foreground">Default</span>}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function Review({ data, demo, refresh }: { data: Details; demo: PullPreview; refresh: () => void }) {
  const { state, pr } = data;
  const busy = state.review === "Reviewing changes…";
  return <details className="pull-section" open>
    <summary>Carbon Review <ChevronDown /></summary>
    <div className="pull-review">
      <span role="status">{state.review}</span>
      <ReviewMenu state={state} refresh={refresh} align="start"
        trigger={<button className="pull-blue"><Settings />Review settings</button>} />
      {pr.state !== "MERGED" && !state.closed && <>
        <div className="pull-control">
          <button disabled={busy} onClick={() => demo.review(data)}>{busy ? <ThreadActivity /> : <WorkspaceLogo size={15} />}{busy ? "Reviewing…" : "Run Carbon review"}</button>
          <ReviewMenu state={state} refresh={refresh} trigger={<button aria-label="Review depth"><ChevronDown /></button>} />
        </div>
        <span className="text-center">{state.level === defaultReviewDepth ? "Organization default" : "Review depth"} · {state.level}</span>
      </>}
    </div>
  </details>;
}

function Activity({ state, filter, setFilter }: { state: PullState; filter: string; setFilter: (filter: string) => void }) {
  const rows = state.activity.filter(a => filter === "All" || a.kind === (filter === "Comments" ? "comment" : "review"));
  return <section className="pull-section">
    <div className="pull-filters"><span>Activity</span>
      {filters.map(f => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}
    </div>
    {rows.map(({ kind, text, age }, i) => {
      const Icon = events[kind];
      return <div className="pull-event" key={i}><Icon /><span>{text} <span>· &nbsp;{age}</span></span></div>;
    })}
    {!rows.length && <p className="py-4 text-center">{filter === "Comments" ? "No comments yet" : "No agent activity yet"}</p>}
  </section>;
}

function Comment({ state, demo, sent }: { state: PullState; demo: PullPreview; sent: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [recording, setRecording] = useState(false);
  const [text, setText] = useState(state.comment);
  const [files, setFiles] = useState(state.attachments);
  const canPost = !!text.trim() || files.length > 0;
  const update = (value: string) => { state.comment = value; setText(value); };
  const attach = (names: string[]) => { state.attachments = names; setFiles(names); };
  useEffect(() => {
    const form = editor.current?.form;
    if (!form) return;
    const observer = new ResizeObserver(() => {
      if (form.matches(":focus-within")) form.scrollIntoView({ block: "nearest" });
    });
    observer.observe(form);
    return () => observer.disconnect();
  }, []);
  const send = () => {
    if (!canPost || recording) return;
    demo.record(state, "comment", "matthieu-pm commented · " + [text.trim(), ...files].filter(Boolean).join(" · "));
    update("");
    attach([]);
    editor.current?.focus();
    sent();
  };
  return <div className="pull-comment conversation-composer mt-4">
    <form className="composer-card" onSubmit={e => { e.preventDefault(); send(); }}
      onKeyDown={e => {
        if (e.key === "Escape" && recording) {
          e.stopPropagation();
          setRecording(false);
          editor.current?.focus();
        }
      }}>
      <input type="file" ref={input} hidden multiple onChange={e => {
        attach([...new Set([...files, ...Array.from(e.target.files ?? [], f => f.name)])]);
        e.target.value = "";
        editor.current?.focus();
      }} />
      {!!files.length && <div className="flex flex-wrap gap-1 px-3 pt-2">
        {files.map(file => <button type="button" key={file} aria-label={"Remove " + file}
          className="max-w-full rounded-full! bg-foreground/5 px-2 py-1 text-xs"
          onClick={() => { attach(files.filter(f => f !== file)); editor.current?.focus(); }}>
          <FileText /><span className="truncate">{file}</span><X />
        </button>)}
      </div>}
      <div className="composer-input-row flex flex-wrap gap-1">
        <textarea ref={editor} rows={1} aria-label="Leave a comment" placeholder="Leave a comment" value={text}
          className="scrollbar-overlay field-sizing-content min-w-0 max-w-full resize-none px-1 py-1 text-foreground outline-none placeholder:text-muted-foreground/75"
          style={{ flex: text.includes("\n") ? "1 1 100%" : "1 1 max-content" }}
          onChange={e => update(e.target.value)} onKeyDown={e => {
            if (!e.nativeEvent.isComposing && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.stopPropagation();
              send();
            }
          }} />
        <div className="ml-auto flex shrink-0 items-center gap-1" data-composer-actions data-mic-primary={!canPost || undefined}>
          <AddContext onAttach={() => input.current?.click()} />
          <DictateControl state={recording ? "recording" : "idle"} level={recording ? 0.45 : 0} savedAudio={null}
            onStart={() => setRecording(true)} onCancel={() => setRecording(false)}
            onStop={() => {
              setRecording(false);
              update([text, "Looks good to me."].filter(Boolean).join(" "));
              editor.current?.focus();
            }}
            onRetry={() => setRecording(true)} onReveal={() => {}} />
          {canPost && !recording && <Tooltip>
            <TooltipTrigger asChild>
              <Button type="submit" size="icon-sm" aria-label="Post comment"><ArrowUp /></Button>
            </TooltipTrigger>
            <TooltipContent side="top">Post comment <kbd>{IS_MAC ? "⌘" : "Ctrl+"}↵</kbd></TooltipContent>
          </Tooltip>}
        </div>
      </div>
    </form>
  </div>;
}

function Panel({ data, demo, team }: { data: Details; demo: PullPreview; team: Team }) {
  const { thread, pr, pulls, state } = data;
  const [view, setView] = useState<View>(() => {
    const params = new URLSearchParams(location.search);
    return Number(params.get("pr")) === pr.number ? views.find(tab => tab.toLowerCase() === params.get("view")) ?? "Overview" : "Overview";
  });
  const [filter, setFilter] = useState("All");
  const scroll = useRef<HTMLDivElement>(null);
  const open = useContext(PreviewNavigation);
  const merged = pr.state === "MERGED";
  const checking = pr.checksState === "RUNNING";
  const checks = checkNames(pr.number);
  const result = !checks.length ? "No checks yet" : checking ? "2 passed, 1 running" : "3 passed";
  const disabled = pr.isDraft || pr.checksState !== "CLEAR" || state.closed;
  const status = merged ? "Merged" : pr.isDraft ? "Draft" : "Ready for review";
  const Machine = team.machine(thread.sessionId).icon;
  const repo = basename(thread.projectPath);
  const switchTo = (tab: View) => { setView(tab); scroll.current?.scrollTo(0, 0); };
  useLayoutEffect(() => {
    if (!state.reveal) return;
    switchTo(state.reveal);
    state.reveal = undefined;
  });
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      team.notify(thread, "Copied", "ready");
    } catch {
      team.notify(thread, "Couldn’t copy to clipboard", "warning");
    }
  };
  const link = location.origin + location.pathname + "?pr=" + pr.number;
  const owner = team.atomFor(thread.parentSessionId) ?? team.atoms[0];
  const project = team.projects.find(p => p.path === thread.projectPath);
  const heading = <>
    <h2>{pr.title}</h2>
    <div className="pull-by"><img alt="" src={author} />{pr.author}<span>{repo}#{pr.number}</span><span>{state.age}</span></div>
  </>;
  return <section className="pull-panel" data-view={view}>
    <div className="pull-toolbar">
      {views.map(tab => <button key={tab} aria-pressed={view === tab} className="pull-control" onClick={() => switchTo(tab)}>{tab}</button>)}
      <span className="flex-1" />
      {view === "Guide" && <>
        <DisplayTools files={data.repo.changes} display={data.state.display} refresh={team.refresh} />
        {!merged && !state.closed && <ReviewMenu state={state} refresh={team.refresh}
          trigger={<button className="pull-control guide-review" aria-label="Carbon Review">
            <WorkspaceLogo size={14} /><span>Carbon Review</span><ChevronDown />
          </button>}>
          <DropdownMenuItem className="h-7 gap-2 rounded-full px-2.5 text-ui" disabled={state.review === "Reviewing changes…"} onSelect={() => demo.review(data)}>
            {state.review === "Reviewing changes…" ? <><ThreadActivity />Reviewing…</> : <><WorkspaceLogo size={14} />Run Carbon review</>}
          </DropdownMenuItem>
          <DropdownMenuItem className="h-7 gap-2 rounded-full px-2.5 text-ui" onSelect={() => { switchTo("Overview"); requestAnimationFrame(() =>
            scroll.current?.querySelector(".pull-review")?.scrollIntoView({ block: "center" })); }}>
            <Eye className="size-3.5 text-muted-foreground" />View review
          </DropdownMenuItem>
        </ReviewMenu>}
      </>}
      {!merged && !state.closed && <Menu style="pull-control" align="end" label="Merge" trigger={<><GitPullRequest /><span>Merge</span><ChevronDown /></>}>
        <DropdownMenuItem disabled={disabled} onSelect={() => demo.change(thread, pr.number, "merge")}><GitMerge />Merge into main</DropdownMenuItem>
        {disabled && <div className="p-2 text-xs text-muted-foreground">{checking ? "Waiting for checks" : "Mark ready for review first"}</div>}
      </Menu>}
      <Menu label="Pull request options" align="end" trigger={<Ellipsis />}>
        <DropdownMenuItem disabled><GitHubIcon />Open in GitHub</DropdownMenuItem>
        <PullSub label="Copy" icon={<Copy />}>
          <DropdownMenuItem onSelect={() => void copy(link)}><Link />Copy link</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void copy(link + "&view=guide")}><Link />Copy link to guide</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void copy("https://github.com/carbonhq-labs/" + repo + "/pull/" + pr.number)}><GitHubIcon />Copy GitHub link</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void copy(pr.headRefName)}><GitBranch />Copy branch name</DropdownMenuItem>
        </PullSub>
        <PullSub label="Threads" icon={<MessageSquare />}>
          {[thread.sessionId, ...state.linked].map(id => {
            const t = team.byId(id);
            const Device = team.machine(id).icon;
            return t && <DropdownMenuItem key={id} className="w-60" onSelect={() => open(id)}>
              <Device /><span className="truncate">{t.title}</span>
              <span className="ml-auto text-muted-foreground">{team.code(t)}</span>
            </DropdownMenuItem>;
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!owner || !project} onSelect={() => {
            if (!owner || !project) return;
            const child = team.start(owner, project, "Review " + repo + "#" + pr.number + " · " + pr.title);
            state.linked.push(child.sessionId);
            open(child.sessionId);
          }}><Plus />New thread with PR</DropdownMenuItem>
        </PullSub>
        {!merged && <>
          <DropdownMenuSeparator />
          {!state.closed && <>
            <DropdownMenuItem onSelect={() => demo.change(thread, pr.number, pr.isDraft ? "ready" : "draft")}>
              <GitPullRequest />{pr.isDraft ? "Mark ready for review" : "Convert to draft"}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={disabled} onSelect={() => demo.change(thread, pr.number, "merge")}><GitMerge />Merge pull request</DropdownMenuItem>
            <DropdownMenuSeparator />
          </>}
          <DropdownMenuItem variant={state.closed ? "default" : "destructive"} onSelect={() => demo.change(thread, pr.number, state.closed ? "reopen" : "close")}>
            {state.closed ? <GitPullRequest /> : <X />}{state.closed ? "Reopen pull request" : "Close pull request"}
          </DropdownMenuItem>
        </>}
        {pulls.length > 1 && <div className="mt-1 border-t px-2 pt-2 text-xs text-muted-foreground">On this branch</div>}
        {pulls.length > 1 && pulls.map(p => <DropdownMenuItem key={p.number} onSelect={() => demo.choose(thread.sessionId, p.number)}>
          <PrStateIcon pr={p} />#{p.number} <span className="truncate">{p.title}</span>{p.number === pr.number && <Check className="ml-auto" />}</DropdownMenuItem>)}
      </Menu>
    </div>
    <div ref={scroll} className="pull-scroll scrollbar-overlay">
      {view !== "Overview" ? <PullChanges data={data} refresh={team.refresh} guide={view === "Guide"} header={heading} copy={copy} /> : <>
        {heading}
        <div className="pull-grid">
          <span><GitPullRequest />Status</span>
          <div>{state.closed ? <><X className="text-destructive" />Closed</> : merged ? <><PrStateIcon pr={pr} />Merged</> :
            <Menu label={status} trigger={<><PrStateIcon pr={pr} />{status}<ChevronDown /></>}>
              <DropdownMenuItem onSelect={() => demo.change(thread, pr.number, pr.isDraft ? "ready" : "draft")}>
                {pr.isDraft ? "Mark ready for review" : "Convert to draft"}</DropdownMenuItem>
            </Menu>}</div>
          <span><CircleCheck />Checks</span>
          <div>{!checks.length ? <span className="pull-secondary">{result}</span> :
            <button onClick={() => scroll.current?.querySelector("details.pull-section")?.scrollIntoView({ block: "center" })}>
              {checking ? <ThreadActivity /> : <Check className="text-accent-add" />}{result}</button>}</div>
          <span><GitBranch />Branch</span>
          <div><button className="min-w-0" onClick={() => void copy(pr.headRefName)}><span className="truncate">{pr.headRefName}</span></button>
            <ChevronRight className="pull-secondary" />main <BranchStats data={data} /></div>
          <span><UserRound />Reviewers</span><div><PullPicker field="reviewers" state={state} refresh={team.refresh} /></div>
          <span><Tag />Labels</span><div><PullPicker field="labels" state={state} refresh={team.refresh} /></div>
          <span><MessageSquare />Thread</span>
          <div><button className="min-w-0" onClick={() => open(thread.sessionId)}>
            <Machine className="pull-secondary" /><span className="pull-secondary shrink-0">{team.code(thread)}</span>
            <span className="truncate">{thread.title}</span>{team.busy(thread) && <ThreadActivity sessionId={thread.sessionId} />}
          </button></div>
          <span><CircleDashed />Issue</span><div className="pull-secondary">
            {thread.issues.length ? thread.issues.map(issue =>
              <button key={issue.id} onClick={() => openIssue(issue)}>{issue.identifier}</button>) : "No issues"}
          </div>
        </div>
        <Description data={data} diff={() => switchTo("Diff")} />
        {!!checks.length && <details open className="pull-section">
          <summary>Checks <ChevronDown /><span className="ml-auto">{result}</span></summary>
          {checks.map((name, i) => <details className="pull-check" key={name}>
            <summary>{checking && i === 2 ? <ThreadActivity /> : <Check className="text-accent-add" />}{name}<ArrowUpRight className="ml-auto" /></summary>
            <span>CI · {checking && i === 2 ? "Running" : "Passed"} on {pr.headRefName}</span></details>)}
        </details>}
        <Review data={data} demo={demo} refresh={team.refresh} />
        <Activity state={state} filter={filter} setFilter={setFilter} />
        <Comment state={state} demo={demo} sent={() => {
          if (filter === "Agents & bots") setFilter("Comments");
          requestAnimationFrame(() => scroll.current?.scrollTo(0, scroll.current.scrollHeight));
        }} />
      </>}
    </div>
  </section>;
}

// The chat anchors the top turn. While the dock resizes, anchor the clicked row within that turn instead.
function holdAction(row: HTMLElement) {
  const scroll = row.closest<HTMLElement>(".chat-scroll");
  if (!scroll) return;
  const offset = () => row.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  let width = scroll.clientWidth;
  let top = offset();
  const remember = () => {
    if (width === scroll.clientWidth) top = offset();
  };
  const resize = new ResizeObserver(() => {
    if (width === scroll.clientWidth) return;
    width = scroll.clientWidth;
    if (top >= 0 && top < scroll.clientHeight && scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1) {
      scroll.scrollTop += offset() - top;
    }
    remember();
  });
  resize.observe(scroll);
  scroll.addEventListener("scroll", remember);
  return () => {
    resize.disconnect();
    scroll.removeEventListener("scroll", remember);
  };
}

export function threadPullPanel(team: Team, demo: PullPreview) {
  function PullAction({ sessionId, number }: { sessionId: string; number: number }) {
    const open = useContext(PreviewNavigation);
    useSyncExternalStore(team.subscribe, team.version);
    const release = useRef<(() => void) | undefined>(undefined);
    useEffect(() => () => release.current?.(), []);
    const data = demo.read(sessionId, number);
    if (!data) return null;
    const { thread, pr, state } = data;
    const name = basename(thread.projectPath) + "#" + pr.number;
    const pending = !state.closed && !pr.isDraft && pr.state === "OPEN" && pr.checksState === "RUNNING";
    return <div className="thread-pull">
      <div className="px-3 py-2 text-xs leading-4 text-muted-foreground">{state.closed ? "Closed" : pr.state === "MERGED" ? "Merged" : "Opened"} {name}</div>
      <button type="button" className="flex h-9 w-full items-center gap-2 rounded-md px-3 text-left"
        onClick={event => {
          release.current?.();
          release.current = holdAction(event.currentTarget);
          demo.reveal(data);
          open(sessionId, "pr");
        }}>
        <PrStateIcon pr={state.closed ? { ...pr, state: "CLOSED" } : pr}
          className={pending ? "size-3.5 text-accent-command" : "size-3.5"} />
        <span className="shrink-0 text-muted-foreground/75">{name}</span>
        <span className="min-w-0 flex-1 truncate">{pr.title}</span>
        <span className="flex shrink-0 gap-1 font-mono text-xs">
          <span className="text-accent-add">+{pr.additions}</span>
          <span className="text-destructive">−{pr.deletions}</span>
        </span>
      </button>
    </div>;
  }
  function PullPanel({ sessionId }: { sessionId: string }) {
    useSyncExternalStore(team.subscribe, team.version);
    const data = demo.read(sessionId);
    if (!data) return <p className="p-4 text-ui text-muted-foreground">No pull requests for this branch.</p>;
    return <Panel key={data.pr.number} data={data} demo={demo} team={team} />;
  }
  function pullTab(sessionId: string) {
    const pr = demo.read(sessionId)?.pr;
    if (pr) return { label: "#" + pr.number, icon: demo.closed(pr.number) ? <GitPullRequest className="size-3.5 text-destructive" /> : pr.state === "OPEN" && !pr.isDraft ?
      <GitPullRequest className="size-3.5 shrink-0 text-yellow-400" /> : <PrStateIcon pr={pr} /> };
  }
  return { PullAction, PullPanel, pullTab, question, ThreadActions: threadActions(team, demo) };
}
