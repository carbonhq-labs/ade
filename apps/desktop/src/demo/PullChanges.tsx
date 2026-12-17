import { handoff } from "./handoff";
import { useRef, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, CornerDownLeft, Copy,
  Ellipsis, Eye, FileText, Folder, PanelsTopLeft, SlidersVertical, SquareCode, SwatchBook, WrapText } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import DiffView from "@/components/chat/DiffView";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem as Item, DropdownMenuTrigger,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { iosNote, layoutIntro, layoutLines, layoutMarkdown } from "./pullLayout";
import { toggleReview, type Details, type Display } from "./pullPreview";

type Controls = { data: Details; refresh: () => void };
type Props = Controls & { guide: boolean; copy: (text: string) => void; header: ReactNode };
const docs = "CLAUDE.md";

export function PullSub({ label, value, icon, children }: {
  label: string; value?: string; icon: ReactNode; children: ReactNode;
}) {
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger>{icon}{label}<span className="ml-auto text-muted-foreground">{value}</span></DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="pull-menu min-w-40">{children}</DropdownMenuSubContent>
  </DropdownMenuSub>;
}

function Tool({ label, selected, onClick, children }: {
  label: string; selected?: boolean; onClick: () => void; children: ReactNode;
}) {
  return <Tooltip>
    <TooltipTrigger asChild><button className="pull-icon" aria-label={label} aria-pressed={selected} onClick={onClick}>{children}</button></TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>;
}

function toggle(set: Set<string>, path: string) {
  if (set.has(path)) set.delete(path);
  else set.add(path);
}

export function DisplayTools({ data, refresh }: Controls) {
  const d = data.state.display;
  const expand = d.collapsed.size > 0;
  const pick = (key: "split" | "blue", choices: string[]) => choices.map((text, i) =>
    <Item key={text} onSelect={() => { d[key] = !!i; refresh(); }}>
      {text}{d[key] === !!i && <Check className="ml-auto" />}
    </Item>);
  return <>
    <Tool label={expand ? "Expand all" : "Collapse all"} onClick={() => {
      d.collapsed = new Set(expand ? [] : data.repo.changes.map(f => f.path));
      refresh();
    }}>{expand ? <ChevronsUpDown /> : <ChevronsDownUp />}</Tool>
    <DropdownMenu>
      <DropdownMenuTrigger className="pull-icon" aria-label="Display settings"><SlidersVertical /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="pull-menu w-56">
        <PullSub label="Layout" icon={<PanelsTopLeft />} value={d.split ? "Split" : "Unified"}>
          {pick("split", ["Unified", "Split"])}
        </PullSub>
        <PullSub label="Colors" icon={<SwatchBook />} value={d.blue ? "Blue/orange" : "Red/green"}>
          {pick("blue", ["Red/green", "Blue/orange"])}
        </PullSub>
        <Item onSelect={() => { d.wrap = !d.wrap; refresh(); }}><CornerDownLeft />Wrap lines{d.wrap && <Check className="ml-auto" />}</Item>
      </DropdownMenuContent>
    </DropdownMenu>
  </>;
}

const sections: Record<string, string[]> = {
  [handoff.source]: ["Share one preview", "The owner keeps access. A teammate needs a current invitation for this specific preview."],
  [handoff.tests]: ["Test invitation boundaries", "The tests cover a second private preview and a reply queued before the owner revoked access."],
  [docs]: ["Document the full apps layout",
    "The Repo layout section of CLAUDE.md now lists apps/cloud and apps/cli alongside desktop, web, docs, and ios. Its intro line now says four pnpm apps plus a Rust CLI and an iOS app outside the workspace.",
    "A reader who follows the layout to a directory finds it described, and apps/island stays deliberately unlisted as before."],
  "src/Welcome.tsx": ["Start with the project picker", "The welcome screen now offers one way to open a project. Check that a first-time user can find the new button."],
  "src/RecentProjects.tsx": ["Reopen a moved project", "The recent project action now asks for a new location when the saved path no longer exists."],
  "carbon.json": ["Keep worktree installs reproducible", "The setup command now runs at the repository root. The frozen install fails when dependencies drift and leaves the lockfile untouched."],
  "src/cloud/reconnect.test.ts": ["Keep stopped machines offline", "The test simulates a manual stop. The new assertion catches a reconnect that silently wakes the machine."],
};

const summaryLines = [
  " ## Repo layout",
  "-pnpm workspace, three apps, no shared package yet",
  "+pnpm workspace, four apps (desktop, web, docs, cloud)",
  "+— plus a Rust CLI and a native iOS app outside",
  " apps/desktop/   the Tauri app",
  " apps/web/       marketing site: Next.js App Router",
  " apps/docs/      docs: Blume (Astro)",
  "+apps/cloud/     Carbon Cloud service, Worker preview",
  "+apps/cli/       `carbon` CLI, own cli-v* release",
  " apps/ios/       SwiftUI client of carbon-serve",
];

function GuideSummary({ data, refresh, jump }: Controls & { jump: (path: string) => void }) {
  const { repo, state, pr } = data;
  const d = state.display;
  const path = (name: string, folder = true) => <button onClick={() => jump(docs)}>{folder ? <Folder /> : <FileText />}{name}</button>;
  return <>
    <h3>Overview</h3>
    <div className="pull-description">
      {pr.number === 66 ? <>
        <p>This PR updates the Repo layout section of <code>CLAUDE.md</code> so it matches the actual {path("apps/")} tree. <code>AGENTS.md</code> is a symlink, so only <code>CLAUDE.md</code> changes.</p>
        <ol>
          <li>The intro line now reads four pnpm apps (desktop, web, docs, cloud), with a Rust CLI and iOS app outside the workspace.</li>
          <li>Two rows are added to the layout block for {path("apps/cloud/")} and {path("apps/cli/")}.</li>
          <li>{path("apps/island", false)} is still absent from the listing.</li>
        </ol>
      </> : <>
        <p>{data.thread.title} changes {repo.changes.length === 1 ? "one file" : repo.changes.length + " files"} on <code>{pr.headRefName}</code>.</p>
        <ol>{repo.changes.map(f => <li key={f.path}><button onClick={() => jump(f.path)}><FileText />{f.path}</button> — {sections[f.path]?.[0] ?? pr.title}</li>)}</ol>
      </>}
    </div>
    <div className="change-box change-summary">
      <button className="change-head" aria-expanded={d.summaryOpen} onClick={() => { d.summaryOpen = !d.summaryOpen; refresh(); }}>
        {d.summaryOpen ? <ChevronDown /> : <ChevronRight />}Before / after
        <span className="ml-auto change-add">+{pr.number === 66 ? 4 : pr.additions}</span><span className="change-del">−{pr.deletions}</span>
      </button>
      {d.summaryOpen && (pr.number === 66 ? <>
        <div className="change-caption">Repo layout block in CLAUDE.md</div>
        <div className="change-lines">{summaryLines.map(line => {
          const sign = line[0];
          return <div key={line} data-sign={sign}><span>{sign}</span>{line.slice(1)}</div>;
        })}</div>
      </> : repo.changes.map(f => <div key={f.path}>
        <div className="change-caption">{f.path}</div>
        <Source data={data} path={f.path} />
      </div>))}
    </div>
  </>;
}

function Source({ data, path, commit = "all" }: { data: Details; path: string; commit?: string }) {
  const d = data.state.display;
  const versions = data.repo.versions.get(path);
  if (!versions) return null;
  const oldText = path === docs && commit === "9ffacb6" ? layoutMarkdown("first") : versions.oldText;
  const newText = path === docs && commit === "1ea9d66" ? layoutMarkdown("first") : versions.newText ?? "";
  return <DiffView className="rounded-none border-0" diffStyle={d.split ? "split" : "unified"}
    overflow={d.wrap ? "wrap" : "scroll"} sides={{ path, oldText, newText }} />;
}

function RenderedLayout({ display, refresh, copy, commit }: { display: Display; commit: string; refresh: () => void; copy: Props["copy"] }) {
  const lines = layoutLines(commit === "all" ? "final" : "first");
  const second = commit === "9ffacb6";
  return <div className="change-render">
    <h2>CLAUDE.md</h2>
    <div className="change-context">52 unchanged lines</div>
    <h3>Repo layout</h3>
    <div className="change-block">
      <p>{second ? layoutIntro.next : <>pnpm workspace, <del>three apps,</del> <ins>four apps (desktop, web, docs, cloud),</ins> no shared package yet — plus <ins>a Rust CLI and</ins> a native iOS app outside the workspace.</>}</p>
      <div className="change-code">
        <div className="change-code-tools">text
          <Tool label="Wrap code" selected={display.wrap} onClick={() => { display.wrap = !display.wrap; refresh(); }}><WrapText /></Tool>
          <Tool label="Copy code" onClick={() => copy(lines.filter(line => !second || !line.startsWith("apps/island")).join("\n"))}><Copy /></Tool>
        </div>
        <div className="change-lines">{lines.map(line => {
          const sign = second ? (line.startsWith("apps/island") ? "-" : " ") : /^apps\/(cloud|cli|island)\//.test(line) ? "+" : " ";
          return <div key={line} data-sign={sign}><span>{sign}</span>{line}</div>;
        })}</div>
      </div>
    </div>
    <p>{iosNote.split("`").map((part, i) => i % 2 ? <code key={i}>{part}</code> : part)}</p>
    <div className="change-context">325 unchanged lines</div>
  </div>;
}

function Reviewed({ display, refresh, path, section = false }: {
  display: Display; refresh: () => void; path: string; section?: boolean;
}) {
  const checked = (section ? display.sections : display.reviewed).has(path);
  return <label className="change-reviewed">
    <input type="checkbox" aria-label={"Reviewed " + (section ? "section " : "") + path} checked={checked}
      onChange={() => { toggleReview(display, path, section); refresh(); }} />
    <span>Reviewed</span>
  </label>;
}

function FileChange({ data, refresh, file, guide, copy }: Controls & {
  file: Details["repo"]["changes"][number]; guide: boolean; copy: Props["copy"];
}) {
  const { path } = file;
  const d = data.state.display;
  const expanded = !d.collapsed.has(path);
  const preview = path === docs && !d.source.has(path);
  const commit = guide ? "all" : d.commit;
  function mode(source: boolean) {
    if (source) d.source.add(path);
    else d.source.delete(path);
    d.collapsed.delete(path);
    refresh();
  }
  return <div className="change-box">
    <div className="change-head">
      <button aria-expanded={expanded} onClick={() => { toggle(d.collapsed, path); refresh(); }}>
        {expanded ? <ChevronDown /> : <ChevronRight />}
        {path === docs ? <AgentIcon harness="claude_code" className="text-orange-400" /> : <FileText />}
        <span className="truncate">{path}</span>
      </button>
      {path === docs && <Tool label="Rendered preview" selected={preview} onClick={() => mode(false)}><Eye /></Tool>}
      <Tool label="Source diff" selected={!preview} onClick={() => mode(true)}><SquareCode /></Tool>
      <DropdownMenu>
        <DropdownMenuTrigger className="pull-icon" aria-label={"Options for " + path}><Ellipsis /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="pull-menu">
          <Item onSelect={() => copy(path)}><Copy />Copy file path</Item>
          <Item onSelect={() => copy(path === docs && commit === "1ea9d66" ? layoutMarkdown("first") : data.repo.files.get(path) ?? "")}><FileText />Copy file contents</Item>
        </DropdownMenuContent>
      </DropdownMenu>
      {guide && <><span className="change-add">+{file.added}</span><span className="change-del">−{file.removed}</span></>}
      <Reviewed display={d} refresh={refresh} path={path} />
    </div>
    {expanded && (preview ? <RenderedLayout display={d} refresh={refresh} copy={copy} commit={commit} /> : <Source data={data} path={path} commit={commit} />)}
  </div>;
}

const digits = (n: number) => String(n).padStart(2, "0");

export function PullChanges({ data, refresh, guide, header, copy }: Props) {
  const d = data.state.display;
  const commits = data.state.commits;
  const paths = guide ? undefined : commits.find(c => c.hash === d.commit)?.paths;
  const files = paths ? data.repo.changes.filter(file => paths.includes(file.path)) : data.repo.changes;
  const list = useRef<HTMLDivElement>(null);
  function jump(path: string) {
    d.collapsed.delete(path);
    refresh();
    requestAnimationFrame(() => list.current?.children[files.findIndex(f => f.path === path)]?.scrollIntoView({ block: "start" }));
  }
  return <div className={guide ? "pull-guide" : "pull-diff"} data-blue={d.blue} data-wrap={d.wrap}>
    {guide ? <>
      {header}
      <GuideSummary data={data} refresh={refresh} jump={jump} />
    </> : <div className="change-bar">
      <DropdownMenu>
        <DropdownMenuTrigger>Files <span>{files.length}</span><ChevronDown /></DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="pull-menu">
          {files.map(f => <Item key={f.path} onSelect={() => jump(f.path)}><FileText />{f.path}
            {d.reviewed.has(f.path) && <Check className="ml-auto" />}</Item>)}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger>Commits <span>{d.commit === "all" ? commits.length : d.commit}</span><ChevronDown /></DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="pull-menu max-w-80">
          {[{ hash: "all", title: "All commits" }, ...commits].map(({ hash, title }) => {
            return <Item key={hash} onSelect={() => {
              d.commit = hash;
              d.collapsed.clear();
              refresh();
            }}><span className="truncate">{hash === "all" ? title : hash + " " + title}</span>{d.commit === hash && <Check className="ml-auto" />}</Item>;
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="flex-1" />
      <DisplayTools data={data} refresh={refresh} />
    </div>}
    <div ref={list}>
      {files.map((file, i) => {
        const [title, ...description] = sections[file.path] ?? [file.path, data.pr.title];
        return <section key={file.path} className="change-section">
          {guide && <>
            <h3>{title}</h3>
            <div className="change-index">{digits(i + 1)} / {digits(files.length)}
              <Reviewed display={d} refresh={refresh} path={file.path} section />
            </div>
            <div className="pull-description">{description.map(text => <p key={text}>{text}</p>)}</div>
          </>}
          <FileChange data={data} refresh={refresh} file={file} guide={guide} copy={copy} />
        </section>;
      })}
    </div>
    {!files.length && <p>No file changes in this checkout.</p>}
  </div>;
}
