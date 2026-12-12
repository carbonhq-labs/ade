import { ArrowRight, CircleCheck, CircleDashed, CircleDot, Hash, Link2, Workflow } from "lucide-react";

import AtomAvatar from "@/components/atoms/AtomAvatar";
import { BoardOwnerAvatar, useBoardOwner } from "@/components/board/BoardOwner";
import { QuickTimerOutline18 } from "@/components/icons/nucleo";
import type { BoardTask, BoardTaskState } from "@/lib/board/types";
import { cn } from "@/lib/utils";

export const TASK_STATES: Record<BoardTaskState, string> = {
    ready: "Ready",
    claimed: "Claimed",
    blocked: "Blocked",
    done: "Done",
};

const stateIcons = {
    ready: CircleDashed,
    claimed: CircleDashed,
    blocked: CircleDot,
    done: CircleCheck,
};

const stateColors = {
    ready: "text-muted-foreground",
    claimed: "text-sky-700 dark:text-sky-400",
    blocked: "text-amber-700 dark:text-amber-400",
    done: "text-emerald-700 dark:text-emerald-400",
};

export type TaskLooks = ReadonlyMap<string, string>;

/// Board keeps task ids as strings, including ids supplied by its CLI.
export function taskNumber(id: string) {
    return "#" + id;
}

export function TaskStateIcon({ state }: { state: BoardTaskState }) {
    const Icon = stateIcons[state];
    return <Icon aria-hidden className={cn("board-task-icon", stateColors[state])} />;
}

export function TaskChannel({ channel, looks }: { channel: string; looks: TaskLooks }) {
    const look = looks.get(channel);
    return (
        <span className="board-task-inline min-w-0">
            {look
                ? <AtomAvatar look={look} presence="idle" size={14} railIcon />
                : channel.startsWith("atoms/")
                    ? <Workflow aria-hidden className="board-task-icon" />
                    : <Hash aria-hidden className="board-task-icon" />}
            <span className="truncate" title={channel}>{channel}</span>
        </span>
    );
}

/// `owner` draws the owner's profile photo or initials; anyone else keeps the plain initial.
export function TaskPersonIcon({ name, look, owner }: { name: string; look?: string; owner?: boolean }) {
    const profile = useBoardOwner();
    if (owner && profile) return <BoardOwnerAvatar owner={profile} size={15} />;
    return look
        ? <AtomAvatar look={look} presence="idle" size={15} railIcon />
        : <span aria-hidden className="board-task-initial">{name.charAt(0).toUpperCase()}</span>;
}

export function TaskLabels({ labels }: { labels: BoardTask["labels"] }) {
    return (
        <span className="board-task-labels">
            {Object.entries(labels).map(([key, value]) => (
                <span key={key} className="board-task-chip">
                    <span className="text-muted-foreground">{key}=</span><strong>{value}</strong>
                </span>
            ))}
        </span>
    );
}

export function TaskLease({ endsAt, now }: { endsAt: string; now: number }) {
    const remaining = Date.parse(endsAt) - now;
    const seconds = Math.floor(remaining / 1000);
    const label = !Number.isFinite(remaining)
        ? "Lease time unavailable"
        : remaining <= 0
            ? "Lease expired"
            : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} left`;
    return (
        <span className={cn("board-task-inline whitespace-nowrap",
            seconds < 60 ? stateColors.blocked : "text-muted-foreground",
        )}>
            <QuickTimerOutline18 aria-hidden className="board-task-icon" />
            {label}
        </span>
    );
}

export function TaskRelationsSummary({ task, tasks }: { task: BoardTask; tasks: ReadonlyMap<string, BoardTask> }) {
    const waiting = task.state === "blocked"
        ? task.blockedBy.filter(id => tasks.get(id)?.state !== "done")
        : [];
    return (
        <span className="board-task-card-extra text-muted-foreground empty:hidden">
            {task.heldReason && (
                <span className="board-task-inline"><TaskStateIcon state="blocked" />{task.heldReason}</span>
            )}
            {waiting.length > 0 && (
                <span className="board-task-inline"><Link2 aria-hidden className="board-task-icon" />
                    Waits on {waiting.map(taskNumber).join(" and ")}
                </span>
            )}
            {task.blocks.length > 0 && (
                <span className="board-task-inline"><ArrowRight aria-hidden className="board-task-icon" />
                    Blocks {task.blocks.map(taskNumber).join(" and ")}
                </span>
            )}
        </span>
    );
}
