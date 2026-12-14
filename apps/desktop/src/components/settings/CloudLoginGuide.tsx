import { useState, type FormEvent } from "react";
import { SquareTerminalOutline18 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { cloudAccountState, cloudProviders, type CloudProvider, type CloudLoginSettings } from "@/lib/cloudAccounts";
import { serverName, useServers } from "@/lib/servers";
import { invoke, LOCAL } from "@/lib/transport";
import type { AgentAccounts, IntegrationsView } from "@/types/events";
import { ConnectionCard, ConnectionCommand, type ConnectionProps } from "./ConnectionCard";

type Props = ConnectionProps & {
  id: CloudProvider;
  initial: string;
  labels: Record<string, string>;
  saveLabel: (key: string, name: string) => void;
};

export default function CloudLoginGuide(props: Props) {
  const servers = useServers().filter((s) => s.status === "connected" && s.url.startsWith("cloud://"));
  const [target, setTarget] = useState(props.initial);
  const offline = target !== LOCAL && !servers.some((s) => s.id === target);
  const options = [...(props.id === "claude_code" ? [] : [{ value: LOCAL, label: "This Mac" }]),
    ...servers.map((s) => ({ value: s.id, label: s.name }))];
  return <LoginSteps key={target} {...props} target={target} offline={offline}
    picker={(busy) => options.length > 1 || offline ? (
      <SelectField label="Sign in on" size="sm" className="max-w-52" value={target}
        options={options} placeholder="Pick a machine" onChange={setTarget} disabled={busy} />
    ) : null} />;
}

function LoginSteps({ id, target, offline, picker, labels, saveLabel, ...card }: Props & {
  target: string;
  offline: boolean;
  picker: (busy: boolean) => React.ReactNode;
}) {
  const [pending, setPending] = useState<"launch" | "check" | null>(null);
  const [error, setError] = useState("");
  const [launched, setLaunched] = useState(false);
  const [localOnly, setLocalOnly] = useState(false);
  const busy = pending !== null;
  const local = target === LOCAL;
  const provider = cloudProviders[id];
  const machine = serverName(target);
  const transferable = id === "codex" || id === "github";
  const labelKey = `${target}/${id}`;

  async function launch() {
    if (offline || busy) return;
    setPending("launch");
    setError("");
    setLocalOnly(false);
    try {
      if (id === "github") await invoke("run_gh_login", { server: local ? null : target }, LOCAL);
      else if (local) await invoke("open_login_terminal", { harness: id, cwd: "" }, LOCAL);
      else await invoke("run_server_login", { server: target, harness: id }, LOCAL);
      setLaunched(true);
    } catch {
      setError(`Couldn’t open Terminal. Check that ${provider.name} is installed on ${machine}.`);
    } finally {
      setPending(null);
    }
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (offline || busy) return;
    if (localOnly) return card.done(target);
    const label = String(new FormData(event.currentTarget).get("label") ?? "").trim();
    setPending("check");
    setError("");
    try {
      if (id === "github") {
        if (!await invoke<boolean>("recheck_gh", {}, target)) return setError(`Install GitHub CLI on ${machine} first.`);
        const view = await invoke<IntegrationsView>("get_integrations", {}, target);
        if (!view.github) return setError(`Finish signing in to GitHub on ${machine}, then try again.`);
      } else {
        const agents = await invoke<AgentAccounts[]>("agent_accounts", { cwd: "" }, target);
        const agent = agents.find((a) => a.harness === id);
        const state = cloudAccountState(agent);
        if (state === "missing") return setError(`Install ${provider.name} on ${machine} first.`);
        if (state === "unknown") return setError(`Couldn’t check ${provider.name} on ${machine}. Try again.`);
        if (state !== "connected") return setError(`Finish signing in to ${provider.name} on ${machine}, then try again.`);
        if (agent?.accounts.filter((a) => a.state === "logged_in").every((a) => /api key/i.test(a.authType ?? ""))) {
          return setError("An API key is active. Finish the subscription sign-in and try again.");
        }
      }
      const portable = local && transferable && (id !== "codex" ||
        (await invoke<CloudLoginSettings>("cloud_login_settings", {}, LOCAL)).codex);
      saveLabel(labelKey, label);
      if (local && !portable) setLocalOnly(true);
      else card.done(target);
    } catch {
      setError(`Couldn’t check sign-in on ${machine}. Try again.`);
    } finally {
      setPending(null);
    }
  }

  return (
    <ConnectionCard {...card} id={id} onSubmit={verify} busy={busy} disabled={offline}
      error={offline ? "This machine disconnected. Reconnect or pick another machine." : error}
      action={pending === "check" ? "Checking…" : localOnly ? "Done" : "Verify and connect"}
      description={local && transferable ? "Private Cloud tasks can reuse this Mac login when sharing is enabled."
        : local ? "This login stays on your Mac. For Cloud, sign in on a connected machine."
        : `This login stays on ${machine}.`}>
      <ConnectionCommand command={local ? provider.command : provider.remote} machine={local ? undefined : machine}>
        {picker(busy)}
        <Button type="button" size="sm" variant="secondary" disabled={offline || busy} onClick={launch}>
          <SquareTerminalOutline18 className="size-3.5" />Run in Terminal
        </Button>
      </ConnectionCommand>
      <span className="text-right text-muted-foreground" aria-hidden>2.</span>
      <div className="grid gap-1">
        <p>Finish signing in</p>
        <p className="text-muted-foreground">{provider.step}</p>
        {launched && !localOnly && <p role="status" className="text-xs text-muted-foreground">Return here to verify when you’re done.</p>}
      </div>
      {localOnly ? <p role="status" className="col-start-2">Signed in on this Mac. Choose a connected Cloud machine to sign in there, or start a Cloud task first.</p> :
        <div className="col-start-2 grid gap-1.5">
          <label htmlFor="connection-label">Label</label>
          <Input id="connection-label" name="label" defaultValue={labels[labelKey] ?? ""} maxLength={64} disabled={busy} />
          <p className="text-xs text-muted-foreground">Optional. Helps you recognize this connection on {machine}.</p>
        </div>}
    </ConnectionCard>
  );
}
