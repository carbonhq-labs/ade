import { useEffect, useMemo, useState } from "react";

import { useBoardTasks } from "@/hooks/useBoard";
import type { BoardTask } from "@/lib/board/types";
import { invoke, LOCAL } from "@/lib/transport";
import type { BoardLink } from "../BoardPostRow";
import TasksView from "./TasksView";
import type { TaskAction, TaskHistory } from "./TaskDetail";
import type { TaskLooks } from "./TaskParts";

const EMPTY_TASKS: BoardTask[] = [];

type Props = {
    looks?: TaskLooks;
    onOpenRun?: (id: string) => void;
    onOpenSession?: (id: string) => void;
    onOpenLink?: (link: BoardLink) => void;
};

type DetailResult =
    | { id: string; data: TaskHistory; error?: never }
    | { id: string; error: string; data?: never };

/// Opens task history on demand and reloads it when the live task list updates.
export default function BoardTasksView({ looks, onOpenRun, onOpenSession, onOpenLink }: Props) {
    const { data, error, loading, refresh } = useBoardTasks();
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [result, setResult] = useState<DetailResult>();
    const tasks = useMemo(() => data?.map(task => ({
        ...task,
        labels: Object.fromEntries(Object.entries(task.labels).filter(([key]) => !key.startsWith("board."))),
    })) ?? EMPTY_TASKS, [data]);
    const visibleId = tasks.some(task => task.id === selectedId) ? selectedId : null;

    useEffect(() => {
        if (!visibleId) return;
        let active = true;
        void invoke<TaskHistory>("board_task", { id: visibleId }, LOCAL).then(
            detail => {
                if (active) setResult({ id: visibleId, data: detail });
            },
            failure => {
                if (active) setResult({ id: visibleId, error: failure instanceof Error ? failure.message : String(failure) });
            },
        );
        return () => { active = false; };
    }, [data, visibleId]);

    const selectTask = (id: string | null) => {
        if (id !== selectedId) setResult(undefined);
        setSelectedId(id);
    };
    const act = async (action: TaskAction, task: BoardTask) => {
        if (action === "release") {
            await invoke("board_release_task", { id: task.id }, LOCAL);
        } else {
            const id = action === "unblock" ? task.id : task.runId;
            if (!id) throw new Error("The stopped run is unavailable.");
            await invoke("board_retry_task", { id }, LOCAL);
        }
        refresh();
    };
    const detail = result?.id === visibleId ? result : undefined;
    return (
        <TasksView tasks={tasks} looks={looks} loading={loading} error={error} onRefresh={refresh}
            selectedId={visibleId} onSelectTask={selectTask}
            detail={detail?.data} historyLoading={!!visibleId && !detail} historyError={detail?.error}
            onAction={act} onOpenRun={onOpenRun} onOpenSession={onOpenSession} onOpenLink={onOpenLink} />
    );
}
