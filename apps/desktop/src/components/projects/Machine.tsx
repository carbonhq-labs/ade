import { useState } from "react";
import { Laptop, Server, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { serverName } from "@/lib/servers";
import { invoke, LOCAL, readablePath, serverOfPath } from "@/lib/transport";
import { shortFolder } from "@/lib/projectFolders";
import { canStartOn, offlineReason, pickerNote } from "@/lib/wake";
import type { ServerInfo } from "@/types/events";

export type Machine = {
  path: string;
  label: string;
  name: string;
  icon: LucideIcon;
  disabled?: boolean;
  note?: string | null;
  reason?: string | null;
  waking?: boolean;
  wake?: () => Promise<void> | void;
};

export function describeMachine(path: string, servers: ServerInfo[]): Machine {
  const id = serverOfPath(path);
  const local = id === LOCAL;
  const server = servers.find((s) => s.id === id);
  const wakeable = !local && server?.status !== "connected" && canStartOn(server);
  return {
    path, label: shortFolder(readablePath(path)), name: serverName(id), icon: local ? Laptop : Server,
    disabled: !local && server?.status !== "connected",
    note: local || wakeable ? null : pickerNote(server),
    reason: local ? null : offlineReason(server),
    waking: server?.status === "waking",
    wake: wakeable ? () => invoke<void>("wake_server", { server: id }, LOCAL) : undefined,
  };
}

export function MachineAction({ machine }: { machine: Machine }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const waking = busy || machine.waking;
  if (!machine.wake) return machine.note && <span className="shrink-0 pr-2 text-xs text-muted-foreground">{machine.note}</span>;
  return (
    <>
      <Button type="button" variant="outline" size="xs" disabled={waking}
        aria-label={`${waking ? "Waking" : "Wake"} ${machine.name}`}
        onClick={async () => {
          setBusy(true);
          setError("");
          try { await machine.wake?.(); }
          catch (e) { setError(String(e)); }
          finally { setBusy(false); }
        }}
        className="h-[26px] min-w-14 rounded-full bg-card transition-[background-color,scale] duration-150 ease-out active:not-aria-[haspopup]:translate-y-0 motion-safe:active:scale-[0.96]">
        {waking ? "Waking…" : "Wake"}
      </Button>
      {error && !machine.reason && <span role="alert" className="basis-full px-2 text-xs break-words text-destructive">{error}</span>}
    </>
  );
}
