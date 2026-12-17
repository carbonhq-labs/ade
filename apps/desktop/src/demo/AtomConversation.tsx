import { Fragment, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { Popover } from "radix-ui";
import { Archive, Check, ChevronRight, ChevronUp, Cloud, Copy, FileText, GitPullRequest, Inbox, MessageSquare, MonitorSmartphone, Reply, RotateCcw } from "lucide-react";
import { PreviewNavigation, type PreviewTurnProps } from "@/components/WorkspacePreview";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import type { Atom } from "@/components/atoms/types";
import { useBoardOwner } from "@/components/board/BoardOwner";
import MessageReactionPicker from "@/components/chat/MessageReactionPicker";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useChatSession } from "@/hooks/useChatSession";
import { useStreamingBlock } from "@/hooks/useStreamingBlock";
import { setAtomReply } from "@/hooks/useAtomReply";
import { parseAtomReply } from "@/lib/atomReply";
import { MESSAGE_REACTIONS, type MessageReaction } from "@/lib/messageReactions";
import { useSessionDerived } from "@/lib/sessionStore";
import { messageView } from "@/lib/transcript";
import type { PrMark, SessionIndexItem as Thread } from "@/types/events";
import { pullName, type Example } from "./atomExample";
import { DecisionHistory, DecisionTrigger, InlineDecision, useDecisionCard } from "./ThreadActions";
import { ThreadActivity } from "@/components/workspace/ThreadActivity";
import { threadMessage } from "./ThreadMessage";
import type { PullPreview } from "./pullPreview";
import { ThreadTurn, type PullActionComponent } from "./ThreadTurn";
import { plainMessage, type Team } from "./threadTeam";
import "@/components/workspace/atom-conversation.css";

type Open = (id: string) => void;
const time = (ts: string) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function Brief({ atom, text, ts }: { atom: Atom; text: string; ts: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 380;
  return <div className="atom-brief-wrap">
    <div className="mb-1 flex items-center gap-1.5 text-xs">
      <AtomAvatar look={atom.look} size={16} presence="idle" railIcon />{atom.name}
      <span className="text-muted-foreground">{time(ts)}</span>
    </div>
    {long ? <button aria-expanded={open} onClick={() => setOpen(!open)} className="atom-bubble atom-brief text-left whitespace-pre-wrap">{text}</button>
      : <div className="atom-bubble whitespace-pre-wrap">{text}</div>}
  </div>;
}

function PullLink({ example, children }: { example: Example; children: ReactNode }) {
  const open = useContext(PreviewNavigation);
  return <button className="atom-approval" onClick={() => open(example.layout.sessionId, "pr")}>{children}</button>;
}

const token = /(\[[^\]]+\]\((?:thread|report):[^)]+\)|`[^`]+`|\*\*.+?\*\*|(?:carbonhq-labs\/)?ade#66\b)/g;
const linked = /^\[([^\]]+)\]\((thread|report):([^)]+)\)$/;

export function atomConversation(team: Team, example: Example | null, pull: PrMark, pulls: PullPreview, PullAction: PullActionComponent) {
  const { closed } = pulls;
  const Message = threadMessage(team, pulls);
  const reactions = new Map<string, MessageReaction[]>();
  const running = (id: string) => team.threads(id).filter(team.busy);

  function Link({ thread, label, report, open }: { thread: Thread; label: string; report: boolean; open: Open }) {
    const user = useBoardOwner();
    const machine = team.machine(thread.sessionId);
    const busy = team.busy(thread);
    const Icon = report ? FileText : thread.archived ? Archive : MessageSquare;
    return <Tooltip>
      <TooltipTrigger asChild>
        <button className="atom-thread-link" onClick={() => open(thread.sessionId)}>
          {busy ? <ThreadActivity size={10} sessionId={thread.sessionId} /> :
            <Icon className={report ? "text-accent-add" : "text-muted-foreground"} size={11} />}{label}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="managed-preview grid w-96 max-w-[90vw] gap-1 rounded-lg px-4 py-3 text-xs shadow-lg">
        <span className="flex items-center gap-1.5"><ProfileAvatar name={user?.name ?? ""} avatar={user?.avatar ?? null}
          label={user?.name || "You"} size={16} className="managed-user rounded-[5px] font-normal" />{team.code(thread)}</span>
        <span className="managed-title text-ui">{thread.title}</span>
        <span className="flex items-center gap-1"><Inbox size={12} />{team.projects.find(p => p.path === thread.projectPath)?.name}
          <machine.icon className="ml-2" size={12} />{machine.id === "local" ? "Local" : machine.name}</span>
      </TooltipContent>
    </Tooltip>;
  }

  function body(text: string, open: Open, sample: Example | null) {
    const inline = (line: string) => line.split(token).map((part, i) => {
      const match = part.match(linked);
      const child = match && team.byId(match[3]);
      if (match && child) return <Link key={i} thread={child} label={match[1]} report={match[2] === "report"} open={open} />;
      if ((part === pullName || part === "ade#66") && sample) return <PullLink key={i} example={sample}>
        <GitPullRequest size={11} className={pull.state === "MERGED" ? "text-purple-400" : "text-yellow-400"} />{part}</PullLink>;
      if (part.startsWith("`") && part.endsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
      if (part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
      return match?.[1] ?? part;
    });
    return text.split("\n\n").map((paragraph, i) => paragraph.startsWith("- ") ?
      <ul key={i} className="list-disc space-y-0.5 pl-4">{paragraph.slice(2).split("\n- ").map((line, j) => <li key={j}>{inline(line)}</li>)}</ul> :
      <p key={i} className="whitespace-pre-wrap">{inline(paragraph)}</p>);
  }

  function Bubble({ id, text, sessionId, mine, children }: { id: string; text: string; sessionId: string; mine?: boolean; children: ReactNode }) {
    const [copied, setCopied] = useState(false);
    const selected = reactions.get(id) ?? [];
    function react(emoji: MessageReaction) {
      reactions.set(id, selected.includes(emoji) ? selected.filter(item => item !== emoji) : [...selected, emoji]);
      team.refresh();
    }
    return <div className={mine ? "atom-message mine" : "atom-message"}>
      <div className="atom-bubble">{children}</div>
      <div className="atom-actions">
        <MessageReactionPicker selected={selected} onSelect={react} align={mine ? "end" : "start"} />
        <Button variant="ghost" size="icon-xs" aria-label="Reply" onClick={e => {
          setAtomReply(sessionId, plainMessage(text));
          e.currentTarget.closest(".conversation-column")?.querySelector<HTMLElement>(".conversation-footer [contenteditable=true]")?.focus();
        }}><Reply /></Button>
        <Button variant="ghost" size="icon-xs" aria-label="Copy message" onClick={async () => {
          await navigator.clipboard.writeText(plainMessage(text));
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}>{copied ? <Check /> : <Copy />}</Button>
      </div>
      {!!selected.length && <div className="mt-1 flex gap-1">{selected.map(emoji => <button className="rounded-full bg-muted px-1.5" key={emoji}
        aria-label={"Remove " + MESSAGE_REACTIONS[emoji].label} onClick={() => react(emoji)}>{MESSAGE_REACTIONS[emoji].glyph}</button>)}</div>}
    </div>;
  }

  function approvalData(sample: Example) {
    if (sample.playing || sample.layout.archived || sample.layout.parentSessionId !== sample.id ||
      closed(pull.number) || pull.state !== "OPEN" || pull.isDraft || pull.checksState !== "CLEAR") return;
    return pulls.read(sample.layout.sessionId, pull.number);
  }

  function Approval({ sample }: { sample: Example }) {
    const data = approvalData(sample);
    const status = closed(pull.number) ? "Closed" : pull.state === "MERGED" ? "Merged" : pull.isDraft ? "Draft" :
      data?.state.decision === "Review first" ? "Reviewing" : data?.state.decision === "Hold" ? "On hold" : "View";
    return <div className="atom-merge">
      {data && !data.state.decision
        ? <DecisionTrigger className="atom-approval" sessionId={sample.id} turnKey={sample.approval.id}>{"Merge " + pullName}</DecisionTrigger>
        : <PullLink example={sample}>{status} {pullName}<ChevronRight size={12} /></PullLink>}
    </div>;
  }

  function MachineMoves({ turn }: Pick<PreviewTurnProps, "turn">) {
    const moves = useSyncExternalStore(team.subscribe, () => turn.completed && team.movesByTurn.get(turn.completed.id));
    return moves?.map(({ machine, text }, i) => {
      const Icon = machine === "cloud" ? Cloud : MonitorSmartphone;
      return <div key={i} className="machine-move" role="status">
        <span><Icon size={12} aria-hidden />{text}</span>
      </div>;
    });
  }

  function AtomTurn({ atom, turn, results }: PreviewTurnProps & { atom: Atom }) {
    useSyncExternalStore(team.subscribe, team.version);
    const open = useContext(PreviewNavigation);
    const id = atom.sessionId;
    const sample = example?.id === id ? example : null;
    const first = useSessionDerived(id, events => events[0]?.id);
    const last = useSessionDerived(id, events => {
      if (turn.completed) return events.at(-1)?.id === turn.completed.id;
      for (let i = events.length - 1; i >= 0; i--) {
        const { payload, id } = events[i];
        if (payload.type === "user_message" && !payload.queued) return id === turn.prompt?.id;
      }
      return !turn.prompt;
    });
    const messages = messageView(turn, results).filter(m => m.kind === "text");
    const prompt = turn.prompt?.payload;
    const user = prompt?.type === "user_message" ? prompt : null;
    const reply = user && parseAtomReply(user.text);
    const stream = useStreamingBlock(last && !turn.completed ? id : null);
    const active = last && !team.busy(team.byId(id)!) ? running(id) : [];
    const partial = stream?.type === "text" ? stream.text.replace(/\[([^\]]*)$|\[([^\]]+)\]\((?:thread|report):[^)]*$/, "$1$2") : "";
    const thinking = last && !turn.completed && !partial && !messages.length;
    const stopped = turn.completed?.payload.type === "turn_completed" && turn.completed.payload.stopReason === "interrupted";
    const stamp = turn.completed?.ts ?? turn.prompt?.ts;
    const greeting = !turn.prompt && first === messages[0]?.key;
    const editing = thinking && sample?.editing;
    const history = sample && messages.some(m => m.messageId === sample.approval.id)
      ? pulls.history(sample.layout.sessionId, sample.approval.id) : undefined;
    return <div className={!turn.prompt && !greeting ? "atom-turn atom-continuation" : "atom-turn"}>
      {greeting && <div className="atom-day">Today
        {sample && <button className="ml-2 inline-flex items-center gap-1 hover:text-foreground" disabled={team.busy(team.byId(id)!)}
          onClick={e => {
            if (sample.playing) return sample.finish();
            const scroll = e.currentTarget.closest(".chat-scroll");
            sample.replay();
            requestAnimationFrame(() => scroll?.dispatchEvent(new Event("scroll")));
          }}><RotateCcw size={11} />{sample.playing ? "Skip replay" : "Replay"}</button>}
      </div>}
      {turn.prompt && user && <Bubble id={turn.prompt.id} text={reply?.message ?? user.text} sessionId={id} mine={!user.from}>
        {user.from && <strong>{user.from.title}</strong>}
        {reply?.quote && <blockquote className="mb-1 line-clamp-2 border-l-2 pl-2 opacity-75">{reply.quote}</blockquote>}
        <p className="whitespace-pre-wrap">{reply?.message ?? user.text}</p>
      </Bubble>}
      {(messages.length > 0 || partial || thinking || stopped || active.length > 0) && <div className="atom-group">
        <div className="atom-reply-avatar"><AtomAvatar look={atom.look} presence={thinking ? "thinking" : "idle"} size={24} railIcon /></div>
        <div className="atom-sender">{atom.name}{stamp && <time dateTime={stamp}>{time(stamp)}</time>}</div>
        {messages.map(m => <Fragment key={m.key}>
          {sample && sample.approval.id === m.messageId && <Approval sample={sample} />}
          <Bubble sessionId={id} text={m.text} id={m.messageId}>{body(m.text, open, sample)}</Bubble>
        </Fragment>)}
        {partial && <div className="atom-message"><div className="atom-bubble">{body(partial, open, sample)}</div></div>}
        {thinking && <span className="atom-progress"><span className="thread-shine">{editing ? "Editing" : "Thinking"}</span><ThreadActivity state={editing ? "editing" : "reasoning"} /></span>}
        {stopped && <span className="atom-progress">Stopped</span>}
        {!!active.length && <div className="atom-progress">
          <span className="truncate">{active.map(t => t.title).join(", ")}</span><ThreadActivity state="background" />
        </div>}
      </div>}
      {history?.reply && <Bubble id={id + "-answer"} sessionId={id} text={history.reply} mine>
        <p className="whitespace-pre-wrap">{history.reply}</p>
      </Bubble>}
      {!!history?.updates.length && <div className="atom-group">
        <div className="atom-reply-avatar"><AtomAvatar look={atom.look} presence="idle" size={24} railIcon /></div>
        {history.updates.map(({ text, ts }, i) =>
          <Bubble key={i} sessionId={id} id={ts + i} text={text}>{body(text, open, sample)}</Bubble>)}
      </div>}
      <MachineMoves turn={turn} />
    </div>;
  }

  function Turn(props: PreviewTurnProps) {
    const { sessionId } = useChatSession();
    const atom = team.atomFor(sessionId);
    if (atom) return <AtomTurn {...props} atom={atom} />;
    const prompt = props.turn.prompt;
    const content = prompt?.payload;
    const sender = content?.type === "user_message" && content.from && team.atomFor(content.from.sessionId);
    return <ThreadTurn {...props} Message={Message} PullAction={PullAction}
      decision={sessionId && <InlineDecision {...{ team, pulls, sessionId }} turnKey={props.turn.key} />}
      prompt={prompt && sender && content?.type === "user_message"
      ? <Brief atom={sender} text={content.text} ts={prompt.ts} /> : props.prompt}>
      {sessionId && <DecisionHistory {...{ team, pulls, sessionId, Message }} turnKey={props.turn.key} />}
      <MachineMoves turn={props.turn} />
    </ThreadTurn>;
  }

  function AtomStatus({ sessionId }: { sessionId: string }) {
    const onOpenSession = useContext(PreviewNavigation);
    useSyncExternalStore(team.subscribe, team.version);
    const active = running(sessionId);
    const sample = example?.id === sessionId ? example : null;
    const { root, card, pending } = useDecisionCard(pulls, sessionId, sample ? approvalData(sample) : undefined, sample?.approval.id);
    if (!pending && !active.length) return null;
    return <Popover.Root {...root}>
      <Popover.Anchor asChild>
        <div className="atom-status">
          {!!active.length && <DropdownMenu>
            <DropdownMenuTrigger className="atom-running"><ThreadActivity state="background" />{active.length} running <ChevronUp size={12} /></DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="center" className="max-h-64 max-w-sm overflow-auto">
              {active.map(t => <DropdownMenuItem key={t.sessionId} onSelect={() => onOpenSession(t.sessionId)}>
                <ThreadActivity sessionId={t.sessionId} /><span className="truncate">{t.title}</span>
              </DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>}
          {pending && <Popover.Trigger className="atom-approval"><span>1</span>Merge {pullName}</Popover.Trigger>}
        </div>
      </Popover.Anchor>
      {card}
    </Popover.Root>;
  }
  return { Turn, AtomStatus };
}
