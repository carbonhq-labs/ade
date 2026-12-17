import { symbols, type WorkspaceNotice as DemoNotice } from "@/components/workspace/noticeSymbols";
export type { DemoNotice };
export type Example = Omit<DemoNotice, "sessionId">;

const thread = "Test the Remote workspace";
const machine = "ade · Linux";
const preview = "Welcome screen · Port 5173";

function sample(symbol: keyof typeof symbols, label: string, subject: string, action: string, detail?: string): Example {
  return { kind: "completed", symbol, label, subject, action, detail };
}

export const scenarios = {
  Handoff: [
    sample("upload", "Continued in Remote", thread, "View"),
    sample("local", "Continued on this Mac", thread, "View"),
    sample("agent", "Handed off to Codex", "Review the desktop release", "View"),
    sample("warning", "Commit changes first", thread, "Changes", "The Remote checkout needs a clean working tree."),
    sample("warning", "Branches out of sync", thread, "Compare", "Both machines need the same commit."),
    sample("unplug", "Handoff interrupted", thread, "Retry", "Your conversation is still on this Mac."),
    sample("warning", "Agent unavailable", thread, "Choose agent", "This machine doesn’t have the selected agent."),
    sample("handoff", "Previous chat saved", thread, "History"),
  ],
  Machines: [
    sample("ready", "Machine ready", machine, "Open"),
    sample("offline", "Setup failed", machine, "View logs", "The install script exited before setup finished."),
    sample("sleep", "Machine asleep", machine, "Wake"),
    sample("ready", "Machine awake", machine, "Open"),
    sample("unplug", "Connection lost", machine, "Reconnect", "Your thread is still running in Remote."),
    sample("reconnect", "Reconnected", machine, "View"),
    sample("paused", "Machine stopped", machine, "Restart"),
    sample("limit", "10% of Remote time left", "Carbon workspace", "Usage"),
    sample("warning", "Remote time used up", "Carbon workspace", "Usage"),
  ],
  Jobs: [
    sample("ready", "Remote job finished", "Build desktop preview", "View"),
    sample("offline", "Remote job failed", "Run the integration suite", "View logs"),
    sample("paused", "Remote job cancelled", "Publish docs preview", "View"),
    sample("timeout", "Remote job timed out", "Run the integration suite", "Retry"),
    sample("download", "Artifacts ready", "Desktop preview · 3 files", "Download"),
  ],
  Previews: [
    sample("preview", "Preview ready", preview, "Open"),
    sample("shared", "Shared with machine members", preview, "Manage"),
    sample("revoked", "Preview access revoked", preview, "Manage"),
    sample("timeout", "Preview link expired", preview, "Renew"),
    sample("offline", "Preview unavailable", preview, "View logs", "The dev server stopped responding."),
  ],
  Atoms: [
    sample("threads", "Buildie started 2 threads", "Review the desktop release", "View"),
    sample("message", "Message from Buildie", "Fix keyboard navigation", "Reply"),
    sample("warning", "Thread blocked", "Update the welcome screen · Buildie", "Review"),
    sample("subagent", "Subagent finished", "Check light mode colors", "View"),
    sample("warning", "Subagent failed", "Check light mode colors", "Inspect"),
    sample("threads", "All threads finished", "Buildie · 3 threads", "View"),
  ],
};
