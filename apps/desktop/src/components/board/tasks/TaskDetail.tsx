import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleDashed, Link2, MessageCircle, RotateCcw, Undo2, X } from "lucide-react";

import { CirclePlayOutline12 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isOwnerActor } from "@/lib/board/owner";
import type { BoardPost, BoardTask } from "@/lib/board/types";
import { relativeTime } from "@/lib/format";
import {
    TASK_STATES, TaskChannel, TaskLabels, TaskLease, TaskPersonIcon, TaskStateIcon, taskNumber, type TaskLooks,
} from "./TaskParts";
import { OPENS_TAB } from "@/lib/newTabIntent";
import { findBareUrls } from "@/lib/highlight";
import { BoardOwnerAvatar, useBoardOwner } from "../BoardOwner";
import { BoardMarkdown, type BoardLink } from "../BoardPostRow";

export type TaskAction = "release" | "retry" | "unblock";

export type TaskHistory = { task: BoardTask; history: BoardPost[] };

type Props = {
    task: BoardTask;
    tasks: ReadonlyMap<string, BoardTask>;
    looks: TaskLooks;
    now: number;
    history?: BoardPost[];
    historyLoading?: boolean;
    historyError?: string | null;
    onClose: () => void;
    onSelectTask: (id: string) => void;
    onAction: (action: TaskAction, task: BoardTask) => Promise<void>;
    onOpenRun?: (id: string) => void;
    onOpenSession?: (id: string) => void;
    /// A web link in the task's text, routed as a channel's links are.
    onOpenLink?: (link: BoardLink) => void;
};

/// Whether a line of Markdown holds a link: a URL, a bare host or `[…](…)`.
function holdsLink(line: string) {
    return /https?:\/\/|www\.|\]\(/i.test(line) || findBareUrls(line).length > 0;
}

/// The task's message below its title. The title is the message's first line
/// drawn plain, so a first line holding a link stays in the description too,
/// or the link would be on screen nowhere.
export function taskDescription(task: Pick<BoardTask, "title" | "text">): string | null {
    const text = task.text.trim();
    if (text === task.title) return holdsLink(task.title) ? text : null;
    if (holdsLink(task.title)) return text;
    return task.text.startsWith(task.title + "\n") ? task.text.slice(task.title.length).trim() : task.text;
}

function Property({ label, children }: { label: string; children: ReactNode }) {
    return <><dt>{label}</dt><dd>{children}</dd></>;
}

function Relations({ ids, tasks, onSelect }: {
    ids: string[];
    tasks: Props["tasks"];
    onSelect: Props["onSelectTask"];
}) {
    if (!ids.length) return <span className="text-muted-foreground">Nothing</span>;
    return (
        <ul className="board-task-relations">
            {ids.map(id => {
                const task = tasks.get(id);
                const label = task ? `${taskNumber(id)} ${task.title}` : taskNumber(id);
                return (
                    <li key={id}>
                        {task
                            ? <button type="button" className="board-task-inline board-task-link" onClick={() => onSelect(id)}>
                                <TaskStateIcon state={task.state} />{label}
                            </button>
                            : <span className="board-task-inline"><Link2 aria-hidden className="board-task-icon" />{label}</span>}
                    </li>
                );
            })}
        </ul>
    );
}

export default function TaskDetail({
    task, tasks, looks, now, history, historyLoading, historyError,
    onClose, onSelectTask, onAction, onOpenRun, onOpenSession, onOpenLink,
}: Props) {
    const heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => { heading.current?.focus(); }, []);
    const [pending, setPending] = useState<TaskAction | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const heldReason = task.state === "blocked" ? task.heldReason : undefined;
    const description = taskDescription(task);
    const claim = task.state === "claimed" ? task.claim : undefined;
    const runId = task.runId;
    const stopped = heldReason?.startsWith("Stopped in Carbon (run ");
    const canRetry = stopped && !!runId && heldReason?.startsWith(`Stopped in Carbon (run ${runId})`);
    const sessionId = task.sessionId;
    const owner = useBoardOwner();
    const by = task.createdBy;

    const act = async (action: TaskAction) => {
        if (pending) return;
        setPending(action);
        setActionError(null);
        try {
            await onAction(action, task);
        } catch (error) {
            setActionError(String(error instanceof Error ? error.message : error));
        } finally {
            setPending(null);
        }
    };

    return (
        <aside className="board-task-detail" aria-label="Task detail">
            <div className="board-task-detail-kicker">
                <TaskChannel channel={task.channel} looks={looks} />
                <span className="shrink-0">Task {taskNumber(task.id)}</span>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button type="button" size="icon-xs" variant="ghost" aria-label="Close task detail" className="ml-auto" onClick={onClose}>
                            <X />
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent>Close task detail</TooltipContent>
                </Tooltip>
            </div>
            <h2 ref={heading} tabIndex={-1} className="outline-none">{task.title}</h2>
            <div className="board-task-actions">
                {claim && (
                    <Button type="button" size="sm" variant="outline" disabled={pending !== null} onClick={() => void act("release")}>
                        <Undo2 />Release
                    </Button>
                )}
                {heldReason && (
                    <>
                        {canRetry && <Button type="button" size="sm" disabled={pending !== null} onClick={() => void act("retry")}>
                            <RotateCcw />Retry task
                        </Button>}
                        <Button type="button" size="sm" variant="outline" disabled={pending !== null} onClick={() => void act("unblock")}>Unblock</Button>
                    </>
                )}
                {runId && onOpenRun && (
                    <Button type="button" size="sm" variant="ghost" {...OPENS_TAB} onClick={() => onOpenRun(runId)}>
                        <CirclePlayOutline12 />Open run
                    </Button>
                )}
                {sessionId && onOpenSession && (
                    <Button type="button" size="sm" variant="ghost" {...OPENS_TAB} onClick={() => onOpenSession(sessionId)}>
                        <MessageCircle />Open session
                    </Button>
                )}
            </div>
            {actionError && <p role="alert" className="text-destructive">{actionError}</p>}
            {stopped && (
                <div className="board-task-notice">
                    <TaskStateIcon state="blocked" />
                    <p>Stop held this task so nobody redoes it. {canRetry ? "Retry gives it back to the next free worker." : "Unblock lifts the hold."}</p>
                </div>
            )}
            <dl className="board-task-properties">
                <Property label="State">
                    <span className="board-task-chip board-task-inline"><TaskStateIcon state={task.state} />{TASK_STATES[task.state]}</span>
                    {heldReason && <span className="ml-2 text-muted-foreground">{canRetry ? "Held until you retry it" : "Held until you unblock it"}</span>}
                </Property>
                {claim && (
                    <>
                        <Property label="Claimed by">
                            <span className="board-task-inline">
                                <TaskPersonIcon name={claim.name} look={looks.get(claim.actor) ?? looks.get(claim.name)}
                                    owner={isOwnerActor(claim.actor, owner)} />
                                {claim.name}
                            </span>
                        </Property>
                        <Property label="Lease"><TaskLease endsAt={claim.leaseEndsAt} now={now} /></Property>
                    </>
                )}
                {heldReason && <Property label="Reason">{heldReason}</Property>}
                <Property label="Depends on"><Relations ids={task.blockedBy} tasks={tasks} onSelect={onSelectTask} /></Property>
                <Property label="Blocks"><Relations ids={task.blocks} tasks={tasks} onSelect={onSelectTask} /></Property>
                <Property label="Labels">
                    {Object.keys(task.labels).length
                        ? <TaskLabels labels={task.labels} />
                        : <span className="text-muted-foreground">None</span>}
                </Property>
                <Property label="Created">
                    <span className="board-task-inline">
                        <TaskPersonIcon name={by.name} look={looks.get(by.id)} owner={by.kind === "owner"} />
                        {by.name} · <time dateTime={task.createdAt}>{relativeTime(task.createdAt)}</time>
                    </span>
                </Property>
            </dl>
            {description !== null && (
                <section className="board-task-detail-section">
                    <h3>Description</h3>
                    <BoardMarkdown text={description} onLink={onOpenLink} />
                </section>
            )}
            <section className="board-task-detail-section">
                <h3>Result</h3>
                {task.result
                    ? <BoardMarkdown text={task.result} onLink={onOpenLink} />
                    : <p className="text-muted-foreground">{stopped
                        ? "No result. The run was stopped before it finished."
                        : "No result yet."}</p>}
            </section>
            <section className="board-task-detail-section">
                <h3>History</h3>
                {historyError && <p role="alert" className="text-destructive">{historyError}</p>}
                {historyLoading && !history && <p role="status" className="text-muted-foreground">Loading history…</p>}
                {history?.length === 0 && <p className="text-muted-foreground">No history yet.</p>}
                <ol className="board-task-history">
                    {history?.map(post => (
                        <li key={post.id}>
                            {post.author.kind === "owner" && owner
                                ? <span className="board-task-history-person"><BoardOwnerAvatar owner={owner} size={14} /></span>
                                : <CircleDashed aria-hidden className="board-task-icon text-muted-foreground" />}
                            <BoardMarkdown text={post.text} onLink={onOpenLink} />
                            <time dateTime={post.createdAt}>{relativeTime(post.createdAt)}</time>
                        </li>
                    ))}
                </ol>
            </section>
        </aside>
    );
}
