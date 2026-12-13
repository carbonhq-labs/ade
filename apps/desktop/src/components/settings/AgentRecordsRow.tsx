import { useEffect, useMemo, useState } from "react";

import SettingRow from "@/components/settings/SettingRow";
import { Switch } from "@/components/ui/switch";
import { readAgentRecords, setAgentRecords, useAgentRecordsVersion } from "@/lib/agentRecords";
import { serverName, useServers } from "@/lib/servers";
import { LOCAL, type ServerId } from "@/lib/transport";

/// A server's answer, or why there is none: `old` predates the question, and
/// `unread` failed to answer just now — a restart, a dropped link.
type Answer = boolean | null | "old" | "unread";

/// Whether token counts may read Claude Code's and Codex's own session records
/// (#10). One switch for every connected server: each reads its own machine
/// and keeps its own answer, so a flip writes to all of them. On only where
/// every server that answered says yes.
export default function AgentRecordsRow() {
  const servers = useServers();
  const ids = useMemo<ServerId[]>(
    () => [LOCAL, ...servers.filter((s) => s.status === "connected").map((s) => s.id)],
    [servers],
  );
  const version = useAgentRecordsVersion();
  const [attempt, setAttempt] = useState(0);
  const [answers, setAnswers] = useState<Map<ServerId, Answer>>(new Map());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<ServerId[]>([]);

  useEffect(() => {
    let active = true;
    const read = (id: ServerId) => readAgentRecords(id).then(
      (answer): Answer => answer,
      (error): Answer => (String(error).includes("unknown command") ? "old" : "unread"),
    );
    void Promise.all(ids.map(read)).then((read) => {
      if (active) setAnswers(new Map(ids.map((id, i) => [id, read[i]])));
    });
    return () => { active = false; };
  }, [ids, version, attempt]);

  const answerOf = (id: ServerId) => answers.get(id);
  // A server that failed to answer is still written to: a no meant for every machine must reach it.
  const writable = ids.filter((id) => answers.has(id) && answerOf(id) !== "old");
  const answered = writable.filter((id) => answerOf(id) !== "unread");
  const on = answered.length > 0 && answered.every((id) => answerOf(id) === true);
  const off = answered.filter((id) => answerOf(id) !== true);
  const old = ids.filter((id) => answerOf(id) === "old");
  const unread = ids.filter((id) => answerOf(id) === "unread");

  const flip = async (next: boolean) => {
    setBusy(true);
    setFailed(await setAgentRecords(next, writable));
    setBusy(false);
  };

  const names = (list: ServerId[]) => list.map(serverName).join(", ");
  return (
    <SettingRow
      id="agent-records"
      label="Count Claude Code and Codex runs outside Carbon"
      description={
        <>
          Token counts on Home and your profile read Claude Code’s and Codex’s own session folders on
          each machine. Nothing there is read until you turn this on; turning it off deletes what was counted.
          {on || off.length === answered.length ? null : ` Off on ${names(off)}.`}
          {old.length > 0 && ` ${names(old)} needs an update to ask.`}
          {unread.length > 0 && <>
            {` Couldn’t reach ${names(unread)}. `}
            <button
              type="button"
              onClick={() => setAttempt((n) => n + 1)}
              className="rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
            >
              Try again
            </button>
          </>}
          {failed.length > 0 && <span className="text-destructive"> Couldn’t save on {names(failed)}.</span>}
        </>
      }
    >
      <Switch
        id="agent-records"
        checked={on}
        disabled={busy || writable.length === 0}
        onCheckedChange={(next) => void flip(next)}
      />
    </SettingRow>
  );
}
