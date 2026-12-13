import { SignalSlashIcon } from "@heroicons/react/16/solid";
import { useEffect, useId, useState } from "react";

import Orb from "@/components/Orb";
import { Button } from "@/components/ui/button";
import { invoke, LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { CHECK_MS, offlineNotice, wakeFailureOf, type Check } from "@/lib/wake";
import type { ServerInfo } from "@/types/events";

/// The open session's server is not connected. Rust reconnects on its own with
/// backoff, so this says that much and offers Try again, which skips the wait.
/// A machine being woken says so instead, since a send there waits rather than
/// fails. After a failed wake the button only reconnects, so it is called
/// Reconnect and the line under it says how to run the wake again. The server
/// keeps that failure on the row while it reconnects, so Reconnect reads as
/// Checking until it connects or `CHECK_MS` pass.
export default function ServerOfflineNotice({ server }: { server: ServerInfo }) {
  const [check, setCheck] = useState<{ id: string; state: Check } | null>(null);
  const state = check?.id === server.id ? check.state : null;
  const { title, reason, busy, action, failure, retry } = offlineNotice(server, state);
  useEffect(() => {
    if (state !== "checking") return;
    const settle = setTimeout(() => setCheck({ id: server.id, state: "checked" }), CHECK_MS);
    return () => clearTimeout(settle);
  }, [state, server.id]);
  const waking = server.status === "waking";
  const retryId = useId();
  if (server.id.startsWith("cloud-")) return <ResumeCloud key={server.id} server={server} />;

  return (
    <div className="mb-2 flex flex-col gap-1 px-1">
      {/* Button height, so the row holds still as the states trade places. */}
      <div className="flex min-h-7 items-center gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
          {busy ? (
            <Orb state="searching" variant="lighthouse" speed={3} label={waking ? "Waking" : state === "checking" ? "Checking" : "Reconnecting"} />
          ) : (
            <SignalSlashIcon className="size-3.5" />
          )}
        </span>
        <p className="min-w-0 flex-1 truncate text-ui text-foreground">
          {title}
          {reason && <span className={cn("text-muted-foreground", waking && "font-mono text-code")}> · {reason}</span>}
        </p>
        {action && (
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0"
            aria-describedby={retry ? retryId : undefined}
            onClick={() => {
              if (wakeFailureOf(server)) setCheck({ id: server.id, state: "checking" });
              void invoke("set_server_on", { id: server.id, on: true }, LOCAL).catch(console.error);
            }}
          >
            {action}
          </Button>
        )}
      </div>
      {failure && (
        <div className="flex flex-col gap-1 pl-7 text-ui">
          <p className="whitespace-pre-line text-destructive">{failure}</p>
          <p id={retryId} className="text-muted-foreground">
            {retry}
          </p>
        </div>
      )}
    </div>
  );
}

function ResumeCloud({ server }: { server: ServerInfo }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = pending || server.status === "connecting";
  return (
    <div className="mb-2 flex items-center gap-2 px-1 text-ui">
      <span className="flex-1" role="status">{busy ? "Connecting to Cloud…" : error || "Resume Cloud to continue this task."}</span>
      <Button type="button" size="sm" disabled={busy} onClick={async () => {
        setPending(true);
        setError("");
        try { await invoke("wake_server", { server: server.id }, LOCAL); }
        catch (e) { setError(String(e)); }
        finally { setPending(false); }
      }}>Resume Cloud</Button>
    </div>
  );
}
