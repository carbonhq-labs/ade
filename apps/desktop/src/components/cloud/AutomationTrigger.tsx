import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";

const sources = {
  interval: "Schedule", manual: "Manual", github: "GitHub", slack: "Slack", webhook: "Webhook",
};
const events = ["push", "pull_request", "issues", "issue_comment", "pull_request_review", "check_run", "workflow_run"];
const hasBranch = (event?: string) => event !== "issues" && event !== "issue_comment";
const hasLabel = (event?: string) => event !== "push" && event !== "check_run" && event !== "workflow_run";
export type Source = keyof typeof sources;
export type Trigger = {
  type: Source; repo?: string; event?: string; action?: string; branch?: string;
  label?: string; team?: string; channel?: string; author?: string; contains?: string;
};

export const cadence = [
  { value: 900, label: "Every 15 minutes" }, { value: 3600, label: "Hourly" },
  { value: 21600, label: "Every 6 hours" }, { value: 86400, label: "Daily" }, { value: 604800, label: "Weekly" },
];

export function describeTrigger(trigger: Trigger | undefined, interval: number) {
  if (!trigger || trigger.type === "interval") {
    return cadence.find(c => c.value === interval)?.label ?? `Every ${interval / 60} minutes`;
  }
  const { type, repo, event, action, team, channel, branch, author, label, contains } = trigger;
  return [sources[type], repo, event, action, team, channel, branch && `Branch: ${branch}`, author && `By ${author}`,
    label && `Label: ${label}`, contains && `Contains “${contains}”`].filter(Boolean).join(" · ");
}

export function TriggerFields({ external, webhookOnly, trigger, change }: {
  external: boolean; webhookOnly?: boolean; trigger: Trigger; change: (trigger: Trigger) => void;
}) {
  const { type } = trigger;
  const github = type === "github";
  const slack = type === "slack";
  function changeEvent(event: string) {
    const next = { ...trigger, event };
    if (event === "push") delete next.action;
    if (!hasBranch(event)) delete next.branch;
    if (!hasLabel(event)) delete next.label;
    change(next);
  }
  const field = (name: Exclude<keyof Trigger, "type">, label: string, placeholder: string, pattern?: string) =>
    <label className="grid min-w-0 gap-1">{label}
      <Input aria-label={label} placeholder={placeholder} required={!!pattern} pattern={pattern}
        value={trigger[name] ?? ""} onChange={e => change({ ...trigger, [name]: e.target.value || undefined })} />
    </label>;
  return <>
    <label className="grid min-w-0 gap-1">Trigger
      <SelectField<Source> label="Trigger" value={type}
        options={(Object.keys(sources) as Source[]).filter(value => (external && (!webhookOnly || value === "webhook")) || value === "manual" || value === "interval")
          .map(value => ({ value, label: sources[value] }))}
        onChange={type => change(type === "github" ? { type, event: "push" } : { type })} />
    </label>
    {github && <>
      {field("repo", "Repository", "owner/name", "[A-Za-z0-9\\-]+/[A-Za-z0-9_.\\-]+")}
      <label className="grid min-w-0 gap-1">Event
        <SelectField label="Event" value={trigger.event ?? "push"} options={events.map(value => ({ value, label: value }))}
          onChange={changeEvent} />
      </label>
    </>}
    {slack && <>
      {field("team", "Team ID", "T01234567", "T[A-Z0-9]+")}
      {field("channel", "Channel ID", "C01234567", "[CGD][A-Z0-9]+")}
    </>}
    {(slack || github || type === "webhook") && <details key={type} className="col-span-full">
      <summary className="cursor-pointer text-muted-foreground">Optional filters</summary>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {github && <>
          {trigger.event !== "push" && field("action", "Action", trigger.event?.endsWith("_run") ? "completed" : "opened")}
          {hasBranch(trigger.event) && field("branch", "Branch", "main")}
          {hasLabel(trigger.event) && field("label", "Label", "bug")}
        </>}
        {(github || slack) && field("author", slack ? "Author ID" : "Author", slack ? "U01234567" : "octocat")}
        <div className={github && trigger.event === "push" ? "" : slack || (github && trigger.event?.startsWith("pull_request"))
          ? "sm:col-span-2" : "col-span-full"}>{field("contains", "Text contains", "Literal text")}</div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">One literal value per filter.
        {github && " Author matches the sender."}
        {github && trigger.event?.startsWith("pull_request") && " Branch matches the PR base."}</p>
    </details>}
  </>;
}

export function SlackSecret() {
  return <label className="grid gap-1">Slack signing secret
    <Input name="slackSecret" type="password" aria-label="Slack signing secret" required pattern=".*\S.*" autoComplete="off" />
    <span className="text-xs text-muted-foreground">Use a separate Slack app for each endpoint. Find the signing secret in Basic Information.</span>
  </label>;
}

function CopyField({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [status, setStatus] = useState("Copy");
  const [reveal, setReveal] = useState(false);
  return <div className="grid min-w-0 gap-1">
    <span>{label}</span>
    <div className="flex items-center gap-2">
      <Input readOnly aria-label={label} type={secret && !reveal ? "password" : "text"} value={value} autoComplete="off"
        className="font-mono text-xs!" onFocus={e => e.target.select()} />
      {secret && (reveal || status === "Copy failed") && <Button type="button" size="sm" variant="ghost"
        onClick={() => setReveal(!reveal)}>{reveal ? "Hide" : "Show"}</Button>}
      <Button type="button" size="sm" variant="outline" aria-label={`Copy ${label.toLowerCase()}`} onClick={async () => {
        try { await navigator.clipboard.writeText(value); setReveal(false); setStatus("Copied"); }
        catch { setStatus("Copy failed"); }
      }}>{status}</Button>
    </div>
  </div>;
}

export type Delivery = { endpoint: string; signingSecret?: string; trigger: Trigger };

export function Endpoint({ endpoint, signingSecret, trigger }: Delivery) {
  return <div className="grid min-w-0 gap-3 wrap-anywhere">
    <CopyField label="Endpoint" value={endpoint} />
    {signingSecret && <CopyField label="Signing secret" value={signingSecret} secret />}
    {trigger.type === "github" ? <p>In {trigger.repo}, open Settings → Webhooks. Add this payload URL and secret, choose application/json and subscribe to {trigger.event}.</p>
      : trigger.type === "slack" ? <p>In the Slack app’s Event Subscriptions, set the Request URL to this endpoint. Subscribe to message events and invite the app to {trigger.channel}.</p>
      : <div className="grid gap-1">
        <p>POST JSON <code>{'{"text":"…"}'}</code> with these headers:</p>
        <code className="select-text rounded-lg bg-muted p-2 text-xs">X-Carbon-Timestamp: Unix seconds (within 5 minutes)<br />
          X-Carbon-Delivery: unique ID<br />
          X-Carbon-Signature: sha256=&lt;hex digest&gt;</code>
        <p>Use HMAC-SHA256 with the signing secret over <code>timestamp + "." + delivery + "." + raw body</code>.</p>
      </div>}
    {trigger.type !== "slack" && <p className="text-muted-foreground">{signingSecret && "Copy the secret now. It won’t appear again. "}
      Pause and resume to rotate the secret, then update the sender.</p>}
  </div>;
}
