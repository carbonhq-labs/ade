import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { getFiletypeFromFileName, parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, ChevronDown, ChevronRight, Copy, Ellipsis, ExternalLink, Eye, FileText, SquareCode } from "lucide-react";
import { useCodeThemeWithMode } from "@/hooks/useCodeTheme";
import { useHighlighter } from "@/hooks/useHighlighter";
import { invoke } from "@/lib/transport";
import { basename } from "@/lib/format";
import { Markdown } from "../chat/Markdown";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem as Item, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { DisplayTools, Reviewed, Tool, toggle } from "./PullDisplayTools";
import { changeDisplay, type Display } from "./pullDisplayState";
import type { PullProps, PullInfo } from "./PullControls";

type File = { path: string; added: number; removed: number; raw: string; diff?: FileDiffMetadata };

export function parseFiles(patch: string): File[] {
  return patch.split(/^(?=diff --git )/m).filter(raw => raw.trim()).map(raw => {
    let diff: FileDiffMetadata | undefined;
    try {
      diff = parsePatchFiles(raw, undefined, true)[0]?.files[0];
    } catch {
      // Unrecognized patches must remain readable and copyable.
    }
    return {
      raw, diff, path: diff?.name || raw.split("\n", 1)[0].split(" b/").at(-1) || "Patch",
      added: diff?.hunks.reduce((n, h) => n + h.additionLines, 0) ?? 0,
      removed: diff?.hunks.reduce((n, h) => n + h.deletionLines, 0) ?? 0,
    };
  });
}

function Patch({ file, display }: { file: File; display: Display }) {
  const { pair, resolvedMode } = useCodeThemeWithMode();
  const ready = useHighlighter(getFiletypeFromFileName(basename(file.path)), pair);
  const options = useMemo(() => ({
    theme: pair, themeType: resolvedMode, disableFileHeader: true,
    diffStyle: display.split ? "split" as const : "unified" as const,
    overflow: display.wrap ? "wrap" as const : "scroll" as const,
  }), [pair, resolvedMode, display.split, display.wrap]);
  if (!ready || !file.diff?.hunks.length) return <pre className="scrollbar-overlay overflow-auto p-3 text-code">{file.raw}</pre>;
  return <FileDiff fileDiff={file.diff} options={options} className="overflow-hidden text-code"/>;
}

function Lines({ file }: { file: File }) {
  const start = file.raw.indexOf("\n@@");
  if (start === -1) return null;
  const changes = file.raw.slice(start).split("\n").filter(line => /^[+-]/.test(line));
  if (!changes.length) return null;
  return <div className="change-lines">
    {changes.slice(0, 20).map((line, i) =>
      <div key={i} data-sign={line[0]}><span>{line[0]}</span>{line.slice(1)}</div>)}
    {changes.length > 20 && <div className="pull-secondary pl-3">… {changes.length - 20} more lines</div>}
  </div>;
}

type Props = Pick<PullProps, "pr" | "cwd"> & {
  info?: PullInfo;
  guide: boolean;
  displays: Map<string, Display>;
  heading: ReactNode;
  toolbar: (tools: ReactNode) => ReactNode;
  copy: (value: string) => void;
};

export function PullDiff({ cwd, pr, info, guide, displays, heading, toolbar, copy }: Props) {
  const [commit, setCommit] = useState("");
  const oid = guide ? "" : commit;
  const [revision, reload] = useReducer(n => n + 1, 0);
  const [result, setResult] = useState<{ key: string; files?: File[]; error?: string }>();
  const key = oid || (info?.headRefOid && info.baseRefOid ? info.baseRefOid + info.headRefOid : pr.updatedAt);
  const [, refresh] = useReducer(n => n + 1, 0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    const read = oid ? invoke<string>("pr_commit_diff", { cwd, oid }) : invoke<string>("pr_diff", { cwd, number: pr.number });
    read.then(patch => {
      if (live) setResult({ key, files: parseFiles(patch) });
    }).catch(e => { if (live) setResult({ key, error: String(e) }); });
    return () => { live = false; };
  }, [cwd, pr.number, key, oid, revision]);

  const current = result?.key === key ? result : undefined;
  const files = current?.files ?? [];
  if (!displays.has(key)) displays.set(key, changeDisplay());
  const d = displays.get(key)!;
  const commits = info?.commits;
  const tools = files.length ? <DisplayTools display={d} files={files} refresh={refresh}/> : null;
  function jump(file: File) {
    d.collapsed.delete(file.path);
    refresh();
    requestAnimationFrame(() => list.current?.children[files.indexOf(file)]?.scrollIntoView({ block: "start" }));
  }
  const menu = <div className="change-bar">
    <DropdownMenu>
      <DropdownMenuTrigger disabled={!files.length}>Files <span>{files.length}</span><ChevronDown/></DropdownMenuTrigger>
      <DropdownMenuContent className="pull-menu max-w-80" align="start">
        {files.map(file => <Item key={file.path} onSelect={() => jump(file)}><FileText/><span className="truncate">{file.path}</span>
          {d.reviewed.has(file.path) && <Check className="ml-auto"/>}</Item>)}
      </DropdownMenuContent>
    </DropdownMenu>
    <DropdownMenu>
      <DropdownMenuTrigger disabled={!commits?.nodes.length}>Commits <span>{oid.slice(0,7) || commits?.totalCount || "Unavailable"}</span><ChevronDown/></DropdownMenuTrigger>
      <DropdownMenuContent className="pull-menu max-w-80" align="start">
        <Item onSelect={() => setCommit("")}>All commits{!oid && <Check className="ml-auto"/>}</Item>
        {commits && commits.totalCount > commits.nodes.length && <Item disabled>Latest {commits.nodes.length} commits</Item>}
        {commits?.nodes.map(({commit: c}) => <Item key={c.oid} onSelect={() => setCommit(c.oid)}>
          <span className="truncate">{c.oid.slice(0,7)} {c.messageHeadline}</span>{oid === c.oid && <Check className="ml-auto"/>}
        </Item>)}
      </DropdownMenuContent>
    </DropdownMenu>
    <span className="flex-1"/>{tools}
  </div>;
  return <>
    {toolbar(guide && tools)}
    <div className="pull-scroll scrollbar-overlay" key={guide ? "guide" : "diff"}>
      <div className={guide ? "pull-guide" : "pull-diff"} data-wrap={d.wrap} data-blue={d.blue}>
        {guide ? <>
          {heading}
          <h3>Overview</h3>
          <div className="pull-description">
            {info?.body && <Markdown>{info.body}</Markdown>}
            <ol>{files.map(file => <li key={file.path}>
              <button onClick={() => jump(file)}><FileText/>{file.path}</button>
            </li>)}</ol>
          </div>
          {!!files.length && <div className="change-box change-summary">
            <button className="change-head" aria-expanded={d.summaryOpen} onClick={() => { d.summaryOpen = !d.summaryOpen; refresh(); }}>
              {d.summaryOpen ? <ChevronDown/> : <ChevronRight/>}Before / after
              <span className="ml-auto change-add">+{pr.additions}</span><span className="change-del">−{pr.deletions}</span>
            </button>
            {d.summaryOpen && files.slice(0, 8).map(file => <div key={file.path}>
              <button className="change-caption" onClick={() => jump(file)}>{file.path}</button><Lines file={file}/>
            </div>)}
            {d.summaryOpen && files.length > 8 && <button className="change-caption" onClick={() => jump(files[8])}>
              {files.length - 8} more files
            </button>}
          </div>}
        </> : menu}
        {!current ? <p role="status" className="p-3">Loading diff…</p> : current.error ? <div className="grid justify-items-start gap-2 py-4">
          <p role="alert">Diff unavailable. {current.error}</p>
          <button className="pull-blue" onClick={reload}>Retry</button>
          <button onClick={() => void openUrl(oid ? pr.url + "/commits/" + oid : pr.url + "/files")}>View on GitHub <ExternalLink/></button>
        </div> : !files.length && <p className="py-4">No changes</p>}
        <div ref={list}>
          {files.map((file, i) => {
            const { path, diff } = file;
            const expanded = !d.collapsed.has(path);
            const markdown = /\.md(x|own)?$/i.test(path) && !!diff?.additionLines.length;
            const preview = markdown && !d.source.has(path);
            const threads = pr.comments.flatMap(c => [c, ...c.replies]).filter(c => !c.resolved && c.path?.replace(/:\d+$/, "") === path);
            function mode(source: boolean) {
              if (source) d.source.add(path); else d.source.delete(path);
              d.collapsed.delete(path);
              refresh();
            }
            return <section className="change-section" key={path}>
              {guide && <>
                <h3>{basename(path)}</h3>
                <div className="change-index">{String(i + 1).padStart(2,"0")} / {String(files.length).padStart(2,"0")}
                  <Reviewed display={d} refresh={refresh} path={path} section/>
                </div>
                <div className="pull-description">
                  {diff?.prevName && <p>Renamed from <code>{diff.prevName}</code></p>}
                  {diff?.hunks.slice(0, 4).map((h, j) => h.hunkContext && <p key={j}><code>{h.hunkContext}</code></p>)}
                  {threads.map(c => <p key={c.url}><button onClick={() => void openUrl(c.url)}>{c.author} · {c.path}</button> {c.body}</p>)}
                </div>
              </>}
              <div className="change-box">
                <div className="change-head">
                  <button aria-expanded={expanded} onClick={() => { toggle(d.collapsed, path); refresh(); }}>
                    {expanded ? <ChevronDown/> : <ChevronRight/>}<FileText/><span className="truncate">{path}</span>
                  </button>
                  {markdown && <Tool label="Rendered preview" selected={preview} onClick={() => mode(false)}><Eye/></Tool>}
                  <Tool label="Source diff" selected={!preview} onClick={() => mode(true)}><SquareCode/></Tool>
                  <DropdownMenu>
                    <DropdownMenuTrigger className="pull-icon" aria-label={"Options for " + path}><Ellipsis/></DropdownMenuTrigger>
                    <DropdownMenuContent className="pull-menu" align="end">
                      <Item onSelect={() => copy(path)}><Copy/>Copy file path</Item>
                      <Item onSelect={() => copy(file.raw)}><Copy/>Copy patch</Item>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {guide && <><span className="change-add">+{file.added}</span><span className="change-del">−{file.removed}</span></>}
                  <Reviewed display={d} refresh={refresh} path={path}/>
                </div>
                {expanded && (preview && diff ? <div className="change-render">
                  {diff.hunks.map((h, j) => <div key={j}>
                    {!!h.collapsedBefore && <div className="change-context">{h.collapsedBefore} unchanged lines</div>}
                    <div className="change-block"><Markdown>{diff.additionLines.slice(h.additionLineIndex,h.additionLineIndex + h.additionCount).join("")}</Markdown></div>
                  </div>)}
                </div> : <Patch file={file} display={d}/>)}
              </div>
            </section>;
          })}
        </div>
      </div>
    </div>
  </>;
}
