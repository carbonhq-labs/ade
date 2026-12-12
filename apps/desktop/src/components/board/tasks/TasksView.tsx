import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, Columns3, Hash, List, Tag, UserRound } from "lucide-react";

import { CirclePlayOutline12 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem,
    DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isOwnerActor } from "@/lib/board/owner";
import type { BoardTask, BoardTaskState } from "@/lib/board/types";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useBoardOwner } from "../BoardOwner";
import type { BoardLink } from "../BoardPostRow";
import TaskDetail, { type TaskAction, type TaskHistory } from "./TaskDetail";
import {
    TASK_STATES, TaskChannel, TaskLabels, TaskLease, TaskPersonIcon, TaskRelationsSummary,
    TaskStateIcon, taskNumber, type TaskLooks,
} from "./TaskParts";
import "./tasks.css";

const STATES: BoardTaskState[] = ["ready", "claimed", "blocked", "done"];
const EMPTY_LOOKS: TaskLooks = new Map();

type TaskMode = "board" | "list";

type Props = {
    tasks: BoardTask[];
    looks?: TaskLooks;
    loading?: boolean;
    error?: string | null;
    onRefresh?: () => void;
    selectedId: string | null;
    onSelectTask: (id: string | null) => void;
    detail?: TaskHistory;
    historyLoading?: boolean;
    historyError?: string | null;
    onAction: (action: TaskAction, task: BoardTask) => Promise<void>;
    onOpenRun?: (id: string) => void;
    onOpenSession?: (id: string) => void;
    onOpenLink?: (link: BoardLink) => void;
};

function Filter({ icon, label, value, children }: {
    icon: ReactNode;
    label: string;
    value?: string;
    children: ReactNode;
}) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button type="button" size="sm" variant="outline" aria-label={value ? `${label}: ${value}` : label}
                    className={cn("board-task-filter", value && "board-task-filter-active")}>
                    {icon}<span className="truncate">{value ?? label}</span><ChevronDown className="size-3" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-max max-w-64">
                {children}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function ClaimIcon({ task, looks }: { task: BoardTask; looks: TaskLooks }) {
    const owner = useBoardOwner();
    if (!task.claim) return null;
    const { actor, name } = task.claim;
    if (isOwnerActor(actor, owner)) return <TaskPersonIcon name={name} owner />;
    const look = looks.get(actor) ?? looks.get(name);
    if (task.runId && !look) return <CirclePlayOutline12 className="board-task-icon" aria-hidden />;
    return <TaskPersonIcon name={name} look={look} />;
}

function BoardCard({ task, tasks, looks, now, onClick }: {
    task: BoardTask;
    tasks: ReadonlyMap<string, BoardTask>;
    looks: TaskLooks;
    now: number;
    onClick: () => void;
}) {
    const claim = task.state === "claimed" ? task.claim : undefined;
    return (
        <button type="button" className="board-task-card" onClick={onClick}>
            <span className="board-task-card-heading">
                <span className="shrink-0">{taskNumber(task.id)}</span>
                <TaskChannel channel={task.channel} looks={looks} />
            </span>
            <span className="board-task-title">{task.title}</span>
            {!!Object.keys(task.labels).length && <span className="board-task-card-extra">
                <TaskLabels labels={task.labels} />
            </span>}
            {claim && (
                <span className="board-task-card-extra board-task-card-claim">
                    <span className="board-task-inline min-w-0">
                        <ClaimIcon task={task} looks={looks} />
                        <span className="truncate" title={claim.name}>{claim.name}</span>
                    </span>
                    <TaskLease endsAt={claim.leaseEndsAt} now={now} />
                </span>
            )}
            <TaskRelationsSummary task={task} tasks={tasks} />
            {task.result && <span className="board-task-card-extra line-clamp-2 text-muted-foreground">{task.result}</span>}
        </button>
    );
}

function ListRow({ task, selected, now, looks, onClick }: {
    task: BoardTask;
    selected: boolean;
    now: number;
    looks: TaskLooks;
    onClick: () => void;
}) {
    return (
        <button type="button" className="board-task-list-row" aria-current={selected || undefined} onClick={onClick}>
            <TaskStateIcon state={task.state} />
            <span className="board-task-row-id" title={taskNumber(task.id)}>{taskNumber(task.id)}</span>
            <span className="truncate" title={task.title}>{task.title}</span>
            <span className="board-task-inline ml-auto text-muted-foreground">
                {task.state === "claimed" && task.claim ? (
                    <>
                        <ClaimIcon task={task} looks={looks} />
                        <span className="sr-only">{task.claim.name}</span>
                        <TaskLease endsAt={task.claim.leaseEndsAt} now={now} />
                    </>
                ) : <time dateTime={task.createdAt}>{relativeTime(task.createdAt)}</time>}
            </span>
        </button>
    );
}

/// Selecting a Board card opens the same detail pane used by List.
export default function TasksView({
    tasks, looks = EMPTY_LOOKS, loading, error, onRefresh, selectedId, onSelectTask,
    detail, historyLoading, historyError, onAction, onOpenRun, onOpenSession, onOpenLink,
}: Props) {
    const [mode, setMode] = useState<TaskMode>("board");
    const [channel, setChannel] = useState("");
    const [actor, setActor] = useState("");
    const [labels, setLabels] = useState<string[]>([]);
    const [collapsed, setCollapsed] = useState<BoardTaskState[]>([]);
    const [now, setNow] = useState(Date.now);
    const hasClaim = tasks.some(task => task.state === "claimed" && task.claim);

    useEffect(() => {
        if (!hasClaim) return;
        const update = () => setNow(Date.now());
        update();
        const timer = window.setInterval(update, 1000);
        return () => window.clearInterval(timer);
    }, [hasClaim]);

    const options = useMemo(() => ({
        tasks: new Map(tasks.map(task => [task.id, task])),
        channels: Array.from(new Set(tasks.map(task => task.channel))).sort(),
        actors: new Map(tasks.flatMap(({ claim, state }) => state === "claimed" && claim ? [[claim.actor, claim.name]] : [])),
        labels: Array.from(new Set(tasks.flatMap(task => Object.entries(task.labels).map(([key, value]) => `${key}=${value}`)))).sort(),
    }), [tasks]);

    const groups = useMemo(() => {
        const grouped: Record<BoardTaskState, BoardTask[]> = { ready: [], claimed: [], blocked: [], done: [] };
        for (const task of tasks) {
            if (channel && task.channel !== channel) continue;
            if (actor && (task.state !== "claimed" || task.claim?.actor !== actor)) continue;
            if (!labels.every(label => Object.entries(task.labels).some(([key, value]) => `${key}=${value}` === label))) continue;
            grouped[task.state].push(task);
        }
        grouped.ready.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        return grouped;
    }, [tasks, channel, actor, labels]);

    const selected = mode === "list" && selectedId ? options.tasks.get(selectedId) : undefined;
    const currentDetail = detail?.task.id === selectedId ? detail : undefined;
    const visibleCount = STATES.reduce((count, state) => count + groups[state].length, 0);
    const select = (id: string) => {
        setMode("list");
        setCollapsed(states => states.filter(state => state !== options.tasks.get(id)?.state));
        onSelectTask(id);
    };
    const resetFilters = () => {
        setChannel("");
        setActor("");
        setLabels([]);
    };

    return (
        <section className="board-tasks" aria-label="Board tasks">
            <div className="board-task-workspace" data-detail={!!selected}>
                <div className="board-task-main">
                    <header className="board-task-header">
                        <h1>Tasks <span className="text-muted-foreground">{visibleCount}</span></h1>
                        <div className="board-task-controls">
                            <Filter icon={<Hash />} label="Channel" value={channel || undefined}>
                                <DropdownMenuRadioGroup value={channel} onValueChange={setChannel}>
                                    <DropdownMenuRadioItem value="">All channels</DropdownMenuRadioItem>
                                    {options.channels.map(path => <DropdownMenuRadioItem key={path} value={path}>{path}</DropdownMenuRadioItem>)}
                                </DropdownMenuRadioGroup>
                            </Filter>
                            <Filter icon={<Tag />} label="Labels" value={labels.length ? `Labels (${labels.length})` : undefined}>
                                <DropdownMenuItem onSelect={() => setLabels([])}>All labels</DropdownMenuItem>
                                {!!options.labels.length && <DropdownMenuSeparator />}
                                {options.labels.map(label => (
                                    <DropdownMenuCheckboxItem key={label} checked={labels.includes(label)}
                                        onSelect={event => event.preventDefault()}
                                        onCheckedChange={checked => setLabels(values => checked ? [...values, label] : values.filter(value => value !== label))}>
                                        {label}
                                    </DropdownMenuCheckboxItem>
                                ))}
                            </Filter>
                            <Filter icon={<UserRound />} label="Claimed by" value={actor ? options.actors.get(actor) ?? actor : undefined}>
                                <DropdownMenuRadioGroup value={actor} onValueChange={setActor}>
                                    <DropdownMenuRadioItem value="">Anyone</DropdownMenuRadioItem>
                                    {Array.from(options.actors, ([id, name]) => <DropdownMenuRadioItem key={id} value={id}>{name}</DropdownMenuRadioItem>)}
                                </DropdownMenuRadioGroup>
                            </Filter>
                            <div className="board-task-mode" role="group" aria-label="Tasks view">
                                <Button type="button" variant="ghost" size="xs" aria-pressed={mode === "board"} onClick={() => setMode("board")}>
                                    <Columns3 />Board
                                </Button>
                                <Button type="button" variant="ghost" size="xs" aria-pressed={mode === "list"} onClick={() => setMode("list")}>
                                    <List />List
                                </Button>
                            </div>
                        </div>
                    </header>
                    {error && <div className="board-task-feedback" role="alert">
                        {error}
                        {onRefresh && <Button type="button" size="sm" variant="outline" onClick={onRefresh}>Try again</Button>}
                    </div>}
                    {loading && !tasks.length && <p className="board-task-feedback" role="status">Loading tasks…</p>}
                    {!loading && !error && !visibleCount && <div className="board-task-feedback" role="status">
                        {channel || actor || labels.length ? (
                            <>No tasks match these filters.<Button type="button" size="sm" variant="outline" onClick={resetFilters}>Clear filters</Button></>
                        ) : "No tasks yet."}
                    </div>}
                    {(!loading || tasks.length > 0) && (!error || tasks.length > 0) && (
                        <div className={mode === "board" ? "board-task-columns" : "board-task-groups"}>
                            {STATES.map(state => (
                                <section key={state} className="board-task-group" aria-label={TASK_STATES[state]}>
                                    {mode === "board" ? (
                                        <>
                                            <h2 className="board-task-column-heading">
                                                <TaskStateIcon state={state} />{TASK_STATES[state]}
                                                <span className="text-muted-foreground">{groups[state].length}</span>
                                            </h2>
                                            {groups[state].map(task => <BoardCard key={task.id} task={task} tasks={options.tasks} looks={looks} now={now} onClick={() => select(task.id)} />)}
                                        </>
                                    ) : (
                                        <>
                                            <button type="button" className="board-task-group-heading" aria-expanded={!collapsed.includes(state)}
                                                onClick={() => setCollapsed(states => states.includes(state) ? states.filter(value => value !== state) : [...states, state])}>
                                                <ChevronDown className={cn("board-task-icon text-muted-foreground", collapsed.includes(state) && "-rotate-90")} />
                                                {TASK_STATES[state]} <span className="text-muted-foreground">{groups[state].length}</span>
                                            </button>
                                            {!collapsed.includes(state) && groups[state].map(task => (
                                                <ListRow key={task.id} task={task} looks={looks} now={now} selected={selectedId === task.id} onClick={() => select(task.id)} />
                                            ))}
                                        </>
                                    )}
                                </section>
                            ))}
                        </div>
                    )}
                </div>
                {selected && (
                    <TaskDetail key={selected.id} task={selected} tasks={options.tasks} looks={looks} now={now}
                        history={currentDetail?.history} historyLoading={historyLoading} historyError={historyError}
                        onClose={() => onSelectTask(null)} onSelectTask={select}
                        onAction={onAction} onOpenRun={onOpenRun} onOpenSession={onOpenSession} onOpenLink={onOpenLink} />
                )}
            </div>
        </section>
    );
}
