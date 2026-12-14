import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { invoke, LOCAL } from "@/lib/transport";
import { ConnectionCard, ConnectionCommand, type ConnectionProps } from "./ConnectionCard";

export default function CloudClaudeSetup({ label, ...card }: ConnectionProps & { label: string | null }) {
  const [filled, setFilled] = useState(false);
  const [pending, setPending] = useState<"connect" | "forget" | null>(null);
  const busy = pending !== null;
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !filled) return;
    const form = event.currentTarget;
    const input = form.elements.namedItem("token") as HTMLInputElement;
    const name = form.elements.namedItem("label") as HTMLInputElement;
    const token = input.value.trim();
    input.value = "";
    setFilled(false);
    setPending("connect");
    setError("");
    try {
      await invoke("connect_cloud_claude", { token, label: name.value.trim() }, LOCAL);
      card.done();
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(null);
    }
  }

  async function forget() {
    setPending("forget");
    try {
      await invoke("forget_cloud_claude", {}, LOCAL);
      card.done();
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(null);
    }
  }

  return (
    <ConnectionCard {...card} id="claude_code" description="Link your Claude subscription to use Claude Code"
      busy={busy} error={error} onSubmit={save} disabled={!filled}
      action={pending === "connect" ? "Connecting…" : "Verify and connect"}>
      <ConnectionCommand command="claude setup-token" />
      <span className="text-right text-muted-foreground" aria-hidden>2.</span>
      <div className="grid gap-1.5">
        <label htmlFor="claude-token">Paste the token it prints</label>
        <Input id="claude-token" name="token" type="password" className="rounded-md text-ui md:text-ui" autoComplete="new-password"
          spellCheck={false} required disabled={busy} aria-describedby="claude-token-hint"
          onInput={(e) => setFilled(!!e.currentTarget.value.trim())} />
        <p id="claude-token-hint" className="text-xs text-muted-foreground">
          Carbon checks the token with one short request before saving it to your Mac Keychain.
        </p>
      </div>
      <div className="col-start-2 grid gap-1.5">
        <label htmlFor="claude-label">Label</label>
        <Input id="claude-label" name="label" className="rounded-md text-ui md:text-ui" maxLength={64} defaultValue={label ?? ""}
          disabled={busy} aria-describedby="claude-label-hint" />
        <p id="claude-label-hint" className="text-xs text-muted-foreground">
          Optional, otherwise this connection shows as Claude subscription.
        </p>
      </div>
      {label && <div className="col-start-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Forgetting a token leaves copies on existing machines.</p>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={forget}>
          {pending === "forget" ? "Forgetting…" : "Forget on this Mac"}
        </Button>
      </div>}
    </ConnectionCard>
  );
}
