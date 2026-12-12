import { useState } from "react";

import FileLink from "@/components/chat/FileLink";
import { Button } from "@/components/ui/button";
import { useChatSession } from "@/hooks/useChatSession";
import { invoke } from "@/lib/transport";
import { cn } from "@/lib/utils";
import type { AgentEventPayload } from "@/types/events";

type Setup = Extract<AgentEventPayload, { type: "worktree_setup" }>;

const LABELS = {
  setup: { running: "Setting up the worktree", done: "Set up the worktree", failed: "Worktree setup failed" },
  cleanup: { running: "Cleaning up the worktree", done: "Cleaned up the worktree", failed: "Worktree cleanup failed" },
} as const;

/// One run of the repo's `carbon.json` setup or cleanup, in its newest state:
/// the transcript builder folds a run's later events into its first.
///
/// Quiet while it runs and once it succeeds, since it happens beside the
/// agent rather than in the conversation. A failure opens onto the output's
/// last lines, because the agent was told to wait on it and the reader needs
/// the reason without opening the log.
export default function WorktreeSetupRow({ setup }: { setup: Setup }) {
  const { sessionId } = useChatSession();
  const failed = setup.state === "failed";
  // Follows the state until the reader picks, so a run that fails while on
  // screen opens onto its output.
  const [picked, setPicked] = useState<boolean | null>(null);
  const open = picked ?? failed;
  const [rerun, setRerun] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const running = setup.state === "running";
  const hasOutput = setup.tail.length > 0 || setup.copied.length > 0 || !!setup.error;

  const runAgain = () => {
    if (!sessionId) return;
    setRerun({ busy: true });
    invoke("rerun_worktree_setup", { sessionId }).then(
      () => setRerun({ busy: false }),
      (e) => setRerun({ busy: false, error: String(e) }),
    );
  };

  return (
    <div className="flex flex-col gap-2 text-chat">
      <p className={cn("flex min-w-0 items-center gap-2", failed ? "text-destructive" : "text-muted-foreground")}>
        <span className={cn("shrink-0", running && "shimmer-text")}>{LABELS[setup.step][setup.state]}</span>
        {setup.command && <span className="truncate font-mono text-xs opacity-70">{setup.command}</span>}
        {!running && hasOutput && (
          <button
            type="button"
            className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setPicked(!open)}
            aria-expanded={open}
          >
            {open ? "Hide output" : "Show output"}
          </button>
        )}
      </p>
      {open && !running && (
        <div className="flex flex-col gap-2">
          {setup.error && <p className="wrap-anywhere text-destructive">{setup.error}</p>}
          {setup.copied.length > 0 && (
            <p className="wrap-anywhere text-muted-foreground">Copied {setup.copied.join(", ")}</p>
          )}
          {setup.tail.length > 0 && (
            <pre className="max-h-64 overflow-auto rounded-lg border border-border px-3 py-2.5 font-mono text-xs">
              {setup.tail.join("\n")}
            </pre>
          )}
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            {setup.logPath && (
              <FileLink path={setup.logPath} title={setup.logPath}>
                Full log
              </FileLink>
            )}
            {setup.step === "setup" && sessionId && (
              <Button size="sm" variant="outline" className="h-7" disabled={rerun.busy} onClick={runAgain}>
                Run again
              </Button>
            )}
            {rerun.error && <span className="wrap-anywhere text-destructive">{rerun.error}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
