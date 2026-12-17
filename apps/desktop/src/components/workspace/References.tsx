import { useContext, type ComponentProps, type ReactNode } from "react";
import { CircleDot, GitCommitHorizontal, Globe, MessageSquare, PanelsTopLeft, PenTool } from "lucide-react";
import { PreviewNavigation } from "@/components/WorkspacePreview";
import PrStateIcon, { prStateLabel } from "@/components/PrStateIcon";
import { Anchor } from "@/components/chat/Markdown";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useChatSession } from "@/hooks/useChatSession";
import { referenceFromAnchor } from "@/lib/board/context";
import { activateTab, useBrowserTabs } from "@/lib/browser";
import { canvasPath } from "@/lib/canvasFile";
import { basename } from "@/lib/format";
import { openIssue } from "@/lib/issue";
import { safeLinkUrl } from "@/lib/linkMark";
import { openLink } from "@/lib/openLink";
import { openSurface } from "@/lib/surfaceOpen";
import { sessionBranch } from "@/lib/pr";
import { WorkspaceData } from "./data";
import { shorthand } from "./threadReferences";

type LinkProps = {
  href: string; children: ReactNode; icon?: ReactNode; name: string; title: string; detail?: ReactNode;
  onOpen: () => void; image?: string;
};

export function Reference({ href, children, icon, name, title, detail, onOpen, image }: LinkProps) {
  return <Tooltip delayDuration={200} disableHoverableContent>
    <TooltipTrigger asChild>
      <a href={href} className="thread-reference" onClick={event => {
        event.preventDefault();
        if ((event.metaKey || event.ctrlKey) && /^https?:/.test(href)) openLink(href, event);
        else onOpen();
      }}>
        {icon}<span>{children}</span>
      </a>
    </TooltipTrigger>
    <TooltipContent side={image ? "top" : "right"} align="start" sideOffset={image ? 6 : 12} collisionPadding={12}
      className="managed-preview thread-reference-preview flex w-96 max-w-[calc(100vw-24px)] flex-col items-stretch gap-0 overflow-hidden rounded-lg p-0 text-[13px]">
      <span className="flex h-[42px] items-center gap-2 px-3.5 whitespace-nowrap">
        {icon ?? <GitCommitHorizontal className="size-3.5 shrink-0" />}
        <span className="max-w-[38%] truncate">{name}</span>
        <span className="managed-title thread-fade min-w-0 flex-1 text-foreground">{title}</span>
        {detail}
      </span>
      {image && <img alt="" className="mx-2 mb-2 rounded-md" src={image} />}
    </TooltipContent>
  </Tooltip>;
}

function BrowserLink({ id, url, children }: { id: string; url: URL; children: ReactNode }) {
  const tab = useBrowserTabs(id)?.find(t => t.url === url.href);
  const Icon = tab ? PanelsTopLeft : Globe;
  return <Reference href={url.href} icon={<Icon size={12}/>} name={tab ? "Browser tab" : "Browser"}
    title={url.host + url.pathname + url.search} onOpen={async () => {
      if (!tab) return openLink(url.href);
      if (!tab.active) await activateTab(id, tab.id);
      openSurface({ kind: "browser", sessionId: id, url: null });
    }}>{children}</Reference>;
}

function githubSlug(remote: string | null | undefined) {
  return /^github\.com\/([\w.-]+\/[\w.-]+)$/i.exec(remote ?? "")?.[1];
}

function Link(props: ComponentProps<"a">) {
  const { href, children } = props;
  const { sessionId } = useChatSession();
  const open = useContext(PreviewNavigation);
  const data = useContext(WorkspaceData);
  const thread = data?.items.find(t => t.sessionId === sessionId);
  const label = href?.startsWith(shorthand) ? href.slice(shorthand.length) : undefined;
  if (!thread || !href || !data || !sessionId) return label ? children : <Anchor {...props}/>;
  const ref = referenceFromAnchor(href);
  if (ref?.kind === "canvas") {
    const canvas = thread.canvases?.find(c => canvasPath(c) === ref.id && !c.archived);
    if (canvas) return <Reference href={href} name="Canvas" title={canvas.name} icon={<PenTool size={12}/>}
      onOpen={() => openSurface({ kind: "canvas", sessionId, canvas })}>{children}</Reference>;
  }
  if (ref?.kind === "session") {
    const target = data.items.find(t => t.sessionId === ref.id);
    if (target) return <Reference href={href} name="Thread" title={target.title}
      icon={<MessageSquare size={12}/>} onOpen={() => open(target.sessionId)}>{children}</Reference>;
  }
  const issue = thread.issues?.find(i => i.url === href || (ref?.kind === "issue" && i.identifier === ref.id) ||
    label === i.identifier || label === i.identifier.split("/").at(-1) || label === "#" + i.id);
  if (issue) return <Reference href={issue.url} name={issue.identifier.split("/").at(-1)!} title={issue.title}
    icon={<CircleDot className="size-3 text-accent-add"/>} onOpen={() => openIssue(issue)}>{children}</Reference>;
  const slugFor = (path: string) => githubSlug(data.projects.find(p => p.path === path)?.remote);
  const github = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/i.exec(href);
  const number = Number(github?.[2] ?? label?.split("#")[1]);
  if (number) {
    const qualifier = (github?.[1] ?? label?.split("#")[0])?.toLowerCase();
    const candidates = [thread, ...data.items.filter(i => i.parentSessionId === sessionId && !i.archived)];
    const matches = candidates.flatMap(t => {
      const mark = data.prFor(t.projectPath, sessionBranch(t));
      const pr = data.pullOwner === t.sessionId ? data.pulls.find(p => p.number === number) : undefined;
      const pull = pr ?? (mark?.number === number ? mark : mark?.others?.find(p => p.number === number));
      if (!pull) return [];
      const slug = pr?.url.match(/^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\//)?.[1] ?? slugFor(t.projectPath);
      const name = basename(slug || t.projectPath);
      if (qualifier && qualifier !== name.toLowerCase() && qualifier !== slug?.toLowerCase()) return [];
      return [{ t, pull, pr, name }];
    });
    const match = matches.find(m => m.pr?.url === href || m.t === thread) ?? (matches.length === 1 ? matches[0] : null);
    if (match) {
      const { t, pull, pr, name } = match;
      const slug = slugFor(t.projectPath);
      const url = pr?.url ?? (slug ? `https://github.com/${slug}/pull/${number}` : href);
      return <Reference href={url} name={name + "#" + number} title={pull.title ?? t.title}
        icon={<PrStateIcon pr={pull} className="size-3"/>} detail={pull.additions != null && pull.deletions != null && <span className="flex gap-1 font-mono text-xs">
          <span className="text-accent-add">+{pull.additions}</span><span className="text-destructive">−{pull.deletions}</span></span>}
        onOpen={() => open(t.sessionId, { pull: number })}>{children}</Reference>;
    }
  }
  if (label) {
    const qualified = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(label);
    if (qualified && !qualified[1].split("/").some(part => /^\.+$/.test(part))) {
      const link = `https://github.com/${qualified[1]}/issues/${qualified[2]}`;
      return <Reference href={link} name="GitHub" title={label} icon={<CircleDot size={12}/>}
        onOpen={() => openLink(link)}>{children}</Reference>;
    }
    const slug = slugFor(thread.projectPath);
    if (slug && /^[a-f\d]{7,40}$/i.test(label) && /[a-f]/i.test(label)) {
      const link = `https://github.com/${slug}/commit/${label}`;
      return <Reference href={link} name={slug} title={label} onOpen={() => openLink(link)}>{children}</Reference>;
    }
    return children;
  }
  const url = safeLinkUrl(href);
  if (url && /^https?:$/.test(url.protocol)) return <BrowserLink id={sessionId} url={url}>{children}</BrowserLink>;
  return <Anchor {...props}/>;
}

export const referenceComponents = { a: Link };

export function ThreadPullSummary({ text }: { text: string }) {
  const data = useContext(WorkspaceData);
  const open = useContext(PreviewNavigation);
  const { sessionId } = useChatSession();
  const thread = data?.items.find(item => item.sessionId === sessionId);
  if (!data || !thread || !sessionId) return null;
  const mark = data.prFor(thread.projectPath, sessionBranch(thread));
  if (!mark) return null;
  const pull = (data.pullOwner === sessionId && data.pulls.find(p => p.number === mark.number)) || mark;
  const slug = githubSlug(data.projects.find(p => p.path === thread.projectPath)?.remote);
  const repo = basename(slug || thread.projectPath);
  const name = repo + "#" + pull.number;
  const mentions = text.match(/(?:[\w.-]+\/)?[\w.-]+#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/gi);
  if (!mentions?.some(value => value.toLowerCase() === name.toLowerCase() ||
    (slug && value.toLowerCase() === slug.toLowerCase() + "#" + pull.number) ||
    ("url" in pull && value === pull.url))) return null;
  return <div className="thread-pull mt-4 text-chat leading-normal">
    <div className="px-3 py-2 text-xs leading-4 text-muted-foreground">{prStateLabel(pull)} {name}</div>
    <button type="button" className="flex h-9 w-full items-center gap-2 px-3 text-left"
      onClick={() => open(sessionId, { pull: pull.number })}>
      <PrStateIcon pr={pull} className="size-3.5 shrink-0"/>
      <span className="shrink-0 text-muted-foreground">{name}</span>
      <span className="min-w-0 flex-1 truncate">{pull.title || "View pull request"}</span>
      {pull.additions != null && pull.deletions != null && <span className="flex shrink-0 gap-1 font-mono text-xs">
        <span className="text-accent-add">+{pull.additions}</span>
        <span className="text-destructive">−{pull.deletions}</span>
      </span>}
    </button>
  </div>;
}
