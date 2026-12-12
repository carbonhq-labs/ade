import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";

import WorktreeSetupRow from "@/components/chat/WorktreeSetupRow";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { ChatSessionContext } from "@/hooks/useChatSession";
import type { AgentEventPayload } from "@/types/events";
import "../App.css";

/// Every state of the `carbon.json` setup row (#468), and one run that goes
/// from running to failed, the way a row changes in place under the reader.
type Setup = Extract<AgentEventPayload, { type: "worktree_setup" }>;

const LOG = "/Users/me/.carbon/worktree-setup/0195-demo/setup.log";
const base: Setup = {
  type: "worktree_setup",
  runId: "run",
  step: "setup",
  state: "running",
  command: "pnpm install --frozen-lockfile",
  copied: [],
  tail: [],
  logPath: LOG,
  exitCode: null,
  error: null,
};

const DONE: Setup = {
  ...base,
  state: "done",
  exitCode: 0,
  copied: [".env", "apps/web/.env.local"],
  tail: ["Packages: +1284", "Progress: resolved 1284, reused 1284, downloaded 0, added 1284, done", "Done in 6.2s"],
};

const FAILED: Setup = {
  ...base,
  state: "failed",
  exitCode: 1,
  copied: [".env"],
  tail: [
    " ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with \"frozen-lockfile\" because pnpm-lock.yaml is not up to date with apps/web/package.json",
    "Note that in CI environments this setting is true by default. If you still need to run install in such cases, use \"pnpm install --no-frozen-lockfile\"",
  ],
};

const BAD_FILE: Setup = { ...base, state: "failed", command: null, error: "carbon.json is not valid: expected `,` or `}` at line 4 column 5" };

const CLEANUP_DONE: Setup = { ...base, step: "cleanup", state: "done", command: "docker compose down", exitCode: 0, tail: ["Container web-db-1  Removed"] };
const CLEANUP_FAILED: Setup = { ...base, step: "cleanup", state: "failed", command: "docker compose down", error: "Still running after 2 minutes, so it was stopped." };

function Live() {
  const [setup, setSetup] = useState<Setup>(base);
  useEffect(() => {
    if (setup.state !== "running") return;
    const timer = setTimeout(() => setSetup(FAILED), 2500);
    return () => clearTimeout(timer);
  }, [setup]);
  return (
    <div className="flex flex-col gap-2">
      <WorktreeSetupRow setup={setup} />
      <button type="button" className="self-start text-xs text-muted-foreground underline" onClick={() => setSetup({ ...base })}>
        Start over
      </button>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-medium">{title}</h2>
      {children}
    </section>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <ChatSessionContext.Provider value={{ cwd: "/Users/me/code/app/.claude/worktrees/calm-navy-beacon", sessionId: "0195-demo" }}>
        <main className="min-h-screen bg-background p-8 text-foreground">
          <DemoThemeBar />
          <div className="mx-auto flex max-w-2xl flex-col gap-8 py-6">
            <h1 className="text-lg font-medium">Worktree setup rows</h1>
            <Section title="Live: running, then failed">
              <Live />
            </Section>
            <Section title="Running">
              <WorktreeSetupRow setup={base} />
            </Section>
            <Section title="Done">
              <WorktreeSetupRow setup={DONE} />
            </Section>
            <Section title="Failed">
              <WorktreeSetupRow setup={FAILED} />
            </Section>
            <Section title="carbon.json does not parse">
              <WorktreeSetupRow setup={BAD_FILE} />
            </Section>
            <Section title="Cleanup">
              <WorktreeSetupRow setup={CLEANUP_DONE} />
              <WorktreeSetupRow setup={CLEANUP_FAILED} />
            </Section>
          </div>
        </main>
      </ChatSessionContext.Provider>
    </TooltipProvider>
  </React.StrictMode>,
);
