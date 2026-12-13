import { useEffect, useMemo, useState } from "react";

import SettingRow from "@/components/settings/SettingRow";
import { Switch } from "@/components/ui/switch";
import { readAgentRecords, setAgentRecords, useAgentRecordsVersion } from "@/lib/agentRecords";
import { serverName, useServers } from "@/lib/servers";
import { LOCAL, type ServerId } from "@/lib/transport";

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
  // `undefined` while a server is read, `"old"` where it predates the question.
  const [answers, setAnswers] = useState<Map<ServerId, boolean | null | "old">>(new Map());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<ServerId[]>([]);

  useEffect(() => {
    let active = true;
    void Promise.all(ids.map((id) => readAgentRecords(id).then((answer) => answer, () => "old" as const)))
      .then((read) => { if (active) setAnswers(new Map(ids.map((id, i) => [id, read[i]]))); });
    return () => { active = false; };
  }, [ids, version]);

  const askable = ids.filter((id) => answers.has(id) && answers.get(id) !== "old");
  const on = askable.length > 0 && askable.every((id) => answers.get(id) === true);
  const offOn = askable.filter((id) => answers.get(id) !== true);
  const old = ids.filter((id) => answers.get(id) === "old");

  const flip = async (next: boolean) => {
    setBusy(true);
    setFailed(await setAgentRecords(next, askable));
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
          {on || offOn.length === askable.length ? null : ` Off on ${names(offOn)}.`}
          {old.length > 0 && ` ${names(old)} needs an update to ask.`}
          {failed.length > 0 && <span className="text-destructive"> Couldn’t save on {names(failed)}.</span>}
        </>
      }
    >
      <Switch
        id="agent-records"
        checked={on}
        disabled={busy || askable.length === 0}
        onCheckedChange={(next) => void flip(next)}
      />
    </SettingRow>
  );
}
