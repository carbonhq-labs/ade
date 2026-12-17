import { handoff } from "./handoff";
import { issue as previewIssue } from "./threadBoard";
import { useContext, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { Check, CircleCheck, CircleDot, Copy, Ellipsis, FileText, Globe, MessageSquare, PanelsTopLeft, PenTool, Reply } from "lucide-react";
import { PreviewNavigation } from "@/components/WorkspacePreview";
import PrStateIcon from "@/components/PrStateIcon";
import { Anchor, Markdown } from "@/components/chat/Markdown";
import MessageReactionPicker from "@/components/chat/MessageReactionPicker";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useChatSession } from "@/hooks/useChatSession";
import { useCopied } from "@/hooks/useCopied";
import { setAtomReply } from "@/hooks/useAtomReply";
import { referenceFromAnchor } from "@/lib/board/context";
import { activateTab, openInBrowser, useBrowserTabs } from "@/lib/browser";
import { canvasPath } from "@/lib/canvasFile";
import { basename, messageTime } from "@/lib/format";
import { openIssue } from "@/lib/issue";
import { safeLinkUrl } from "@/lib/linkMark";
import { MESSAGE_REACTIONS, type MessageReaction } from "@/lib/messageReactions";
import { openLink } from "@/lib/openLink";
import { openSurface } from "@/lib/surfaceOpen";
import type { PullPreview } from "./pullPreview";
import type { Team } from "./threadTeam";
import { shorthand, threadPlugins } from "@/components/workspace/threadReferences";
import { welcomeUrl } from "./threadChats";
import { welcomeImage } from "./threadWelcome";
import author from "./pullAuthor.jpg";

import { Reference } from "@/components/workspace/References";

function BrowserLink({ sessionId, url, children }: { sessionId: string; url: URL; children: ReactNode }) {
  const tabs = useBrowserTabs(sessionId);
  const tab = tabs?.find(t => t.url === url.href);
  const local = url.origin === "http://localhost:5173";
  const Icon = tab || local ? PanelsTopLeft : Globe;
  async function open() {
    if (!tab && !local) return openLink(url.href);
    if (!tab) await openInBrowser(sessionId, url.href, true);
    else if (!tab.active) await activateTab(sessionId, tab.id);
    openSurface({ kind: "browser", sessionId, url: null });
  }
  return <Reference href={url.href} icon={<Icon className="size-3 shrink-0" />} onOpen={open}
    name={tab ? "Browser tab" : "Browser"} title={url.host + url.pathname + url.search}
    image={url.href === welcomeUrl || url.href === handoff.url ? welcomeImage : undefined}>{children}</Reference>;
}

export type ThreadMessageProps = { text: string; ts?: string };

export function threadMessage(team: Team, pulls: PullPreview) {
  function Link(props: ComponentProps<"a">) {
    const { href, children } = props;
    const { sessionId } = useChatSession();
    const open = useContext(PreviewNavigation);
    useSyncExternalStore(team.subscribe, team.version);
    const thread = sessionId && team.byId(sessionId);
    if (!thread || !href) return <Anchor {...props} />;
    const ref = referenceFromAnchor(href);
    if (ref?.kind === "canvas") {
      const canvas = thread.canvases?.find(c => canvasPath(c) === ref.id && !c.archived);
      if (!canvas) return children;
      return <Reference href={href} name="Canvas" title={canvas.name} icon={<PenTool className="size-3 shrink-0 text-accent-merged" />}
        image={canvas.name === "Welcome" ? welcomeImage : undefined}
        onOpen={() => openSurface({ kind: "canvas", sessionId, canvas })}>{children}</Reference>;
    }
    if (ref?.kind === "session") {
      const target = team.byId(ref.id);
      if (!target) return children;
      return <Reference href={"?thread=" + encodeURIComponent(team.code(target) ?? target.sessionId)} name={team.code(target) ?? "Thread"} title={target.title}
        icon={<MessageSquare className="size-3 shrink-0" />} onOpen={() => open(target.sessionId)}>{children}</Reference>;
    }
    const url = safeLinkUrl(href);
    const repo = basename(thread.projectPath);
    const label = href.startsWith(shorthand) ? href.slice(shorthand.length) : undefined;
    const issue = thread.issues?.find(i => i.url === href || (ref?.kind === "issue" && i.identifier === ref.id) ||
      label === i.identifier || label === i.identifier.split("/").at(-1) || label === "#" + i.id);
    if (issue) return <Reference href={issue.url} name={issue.identifier.split("/").at(-1)!} title={issue.title}
      icon={issue.url === previewIssue.url && previewIssue.state.kind === "completed"
        ? <CircleCheck className="size-3 shrink-0 text-accent-merged" />
        : <CircleDot className="size-3 shrink-0 text-accent-add" />} onOpen={() => openIssue(issue)}>{children}</Reference>;
    const target = pulls.resolve(sessionId, repo, label, url);
    if (target) {
      const { data, commit } = target;
      const { pr, state } = data;
      const hash = commit?.hash;
      const destination = "?pr=" + pr.number + (hash ? "&view=diff&commit=" + hash : "");
      const pending = !state.closed && !pr.isDraft && pr.state === "OPEN" && pr.checksState === "RUNNING";
      return <Reference href={destination} name={hash ?? repo + "#" + pr.number} title={commit?.title ?? pr.title}
        icon={!commit && <PrStateIcon pr={state.closed ? { ...pr, state: "CLOSED" } : pr}
          className={pending ? "size-3 text-accent-command" : "size-3"} />}
        detail={<>
          {!commit && <span className="flex shrink-0 gap-1 font-mono text-xs">
            <span className="text-accent-add">+{pr.additions}</span><span className="text-destructive">−{pr.deletions}</span>
          </span>}
          <img alt={pr.author} className="size-4 shrink-0 rounded-full" src={author} />
        </>}
        onOpen={() => { pulls.reveal(data, hash); open(sessionId, "pr"); }}>{children}</Reference>;
    }
    if (label || ref) return children;
    if (url) return <BrowserLink url={url} sessionId={sessionId}>{children}</BrowserLink>;
    return <Anchor {...props} />;
  }

  const components = { a: Link };
  return function ThreadMessage({ text, ts }: ThreadMessageProps) {
    const { sessionId } = useChatSession();
    return <div className="thread-message relative min-w-0">
      <Markdown className="assistant-prose" components={components} linkFilePaths streaming={!ts} rehypePlugins={threadPlugins}>
        {text}
      </Markdown>
      {sessionId && ts && <Actions sessionId={sessionId} text={text} ts={ts} />}
    </div>;
  };
}

function Actions({ sessionId, text, ts }: ThreadMessageProps & { sessionId: string; ts: string }) {
  const [selected, setSelected] = useState<MessageReaction[]>([]);
  const [copied, copy, failed] = useCopied();
  const actions = useRef<HTMLDivElement>(null);
  const plain = () => actions.current?.parentElement?.querySelector<HTMLElement>(".assistant-prose")?.innerText ?? text;
  function react(emoji: MessageReaction) {
    setSelected(selected.includes(emoji) ? selected.filter(item => item !== emoji) : [...selected, emoji]);
  }
  return <>
    <div ref={actions} className="thread-actions" role="group" aria-label="Message actions">
      <time dateTime={ts} className="mr-1 px-1 text-xs">{messageTime(ts)}</time>
      <MessageReactionPicker selected={selected} onSelect={react} />
      <Button variant="ghost" size="icon-xs" aria-label="Reply" onClick={e => {
        setAtomReply(sessionId, plain());
        const pane = e.currentTarget.closest("aside, .conversation-column");
        pane?.querySelector<HTMLElement>(".managed-composer [contenteditable=true], .conversation-footer [contenteditable=true]")?.focus();
      }}><Reply /></Button>
      <Button variant="ghost" size="icon-xs" aria-label={failed ? "Copy failed" : copied ? "Copied" : "Copy response"} onClick={() => copy(plain())}>{copied ? <Check /> : <Copy />}</Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label="More message actions"><Ellipsis /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="rounded-2xl">
          <DropdownMenuItem className="rounded-full" onSelect={() => void copy(text)}><FileText />Copy Markdown</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {!!selected.length && <div className="mt-1 flex gap-1">{selected.map(emoji => <button className="rounded-full bg-muted px-1.5" key={emoji}
      aria-label={"Remove " + MESSAGE_REACTIONS[emoji].label} onClick={() => react(emoji)}>{MESSAGE_REACTIONS[emoji].glyph}</button>)}</div>}
  </>;
}
