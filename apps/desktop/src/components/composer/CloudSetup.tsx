import { useState } from "react";
import { invoke, LOCAL } from "@/lib/transport";
import { Check, CircleAlert, KeyRound, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CloudPicker } from "@/hooks/useCloud";

type SetupFailure = { server: string; harness: string };

export default function CloudSetup({ cloud }: { cloud: CloudPicker }) {
  const { state, start, cancel } = cloud;
  const [failure, setFailure] = useState<SetupFailure | null>(null);
  if (!state) return null;
  const { login } = state;
  const failed = login && failure?.server === login.server && failure.harness === login.harness;
  return (
    <div className="mb-2 flex items-center gap-2 px-1 text-ui">
      {state.error ? <CircleAlert className="size-4 shrink-0 text-destructive" />
        : login ? <KeyRound className="size-4 shrink-0" />
        : state.ready ? <Check className="size-4 shrink-0 text-accent-add" />
        : <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" />}
      <span role="status" className="min-w-0 flex-1 break-words">
        {failed ? "Couldn’t open the Cloud terminal." : state.error ?? (state.ready ? `Cloud ready · ${state.ready.branch}` : state.progress ?? "Checking the pushed branch…")}
      </span>
      {login?.canLogin && <Button type="button" size="sm" onClick={async () => {
        setFailure(null);
        try { await invoke("run_server_login", { server: login.server, harness: login.harness }, LOCAL); }
        catch { setFailure(login); }
      }}>Log in</Button>}
      {login && <Button type="button" size="sm" variant="secondary" onClick={login.recheck}>Check again</Button>}
      {state.error && <Button type="button" size="sm" onClick={() => start(state.project)}>Retry</Button>}
      {!state.ready && <Button type="button" size="sm" variant="ghost" onClick={cancel}>Cancel</Button>}
    </div>
  );
}
