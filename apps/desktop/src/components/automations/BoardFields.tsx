import { useEffect, useState, type ReactNode } from "react";
import { Lock, ShieldAlert, TriangleAlert } from "lucide-react";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { invoke } from "@/lib/transport";
import { BOARD_MESSAGE_OPTIONS, type BoardTrigger } from "./types";

/** `board_channel`'s answer: who besides the user reads a channel, by its grants. */
export type ChannelReaders = {
  channel: string;
  exists: boolean;
  private: boolean;
  others: string[];
  allowed: boolean;
};


/// Who reads `channel`, asked once typing settles. `error` is the board's own word.
export function useBoardChannel(channel: string, server: string) {
  const [state, setState] = useState<{ channel: string; value?: ChannelReaders; error?: string }>({ channel: "" });
  const [connected, setConnected] = useState<boolean>();
  useEffect(() => {
    void invoke<{ on: boolean }>("board_status", {}, server).then(
      (s) => setConnected(s.on),
      () => setConnected(false),
    );
  }, [server]);
  const name = channel.trim().replace(/\/+$/, "");
  useEffect(() => {
    if (!name || !connected) return;
    let current = true;
    const timeout = window.setTimeout(() => {
      void invoke<ChannelReaders>("board_channel", { channel: name }, server).then(
        (value) => current && setState({ channel: name, value }),
        (e) => current && setState({ channel: name, error: String(e) }),
      );
    }, 400);
    return () => {
      current = false;
      window.clearTimeout(timeout);
    };
  }, [name, connected, server]);
  const settled = state.channel === name;
  return { connected, value: settled ? state.value : undefined, error: settled ? state.error : undefined };
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 content-start gap-1.5 text-ui font-medium">
      {label}
      {children}
      {hint && <span className="font-normal text-muted-foreground">{hint}</span>}
    </label>
  );
}

/// The Board half of the editor: where to listen, what to take, and what Carbon may post back.
export default function BoardFields({
  trigger,
  readers,
  allow,
  bypass,
  onAllow,
  onChange,
}: {
  trigger: BoardTrigger;
  readers: ReturnType<typeof useBoardChannel>;
  allow: boolean;
  bypass: boolean;
  onAllow: (allow: boolean) => void;
  onChange: (patch: Partial<BoardTrigger>) => void;
}) {
  const [labels, setLabels] = useState(trigger.labels.join(", "));
  const worker = trigger.mode === "worker";
  const posts = trigger.reply || worker;
  const channel = readers.value;
  if (readers.connected === false)
    return (
      <p role="alert" className="text-ui text-destructive">
        Carbon Board isn't running on this server. Update it from Settings → Servers.
      </p>
    );
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Channel">
          <Input
            required
            placeholder="carbon/triage"
            value={trigger.channel}
            onChange={(e) => onChange({ channel: e.target.value })}
          />
        </Field>
        <Field label="Runs on">
          <SelectField
            label="Runs on"
            value={trigger.mode}
            options={[{ value: "events", label: "Each new message" }, { value: "worker", label: "Ready tasks (worker)" }]}
            onChange={(mode) => {
              onChange(mode === "worker" ? { mode, mention: null, schema: null } : { mode });
            }}
          />
        </Field>
      </div>
      {!worker && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Messages">
            <SelectField label="Messages" value={trigger.messages} options={BOARD_MESSAGE_OPTIONS} onChange={(messages) => onChange({ messages })} />
          </Field>
          <Field label="Mentioning">
            <Input
              placeholder="Anyone, me, or a handle"
              value={trigger.mention ?? ""}
              onChange={(e) => onChange({ mention: e.target.value.trim() || null })}
            />
          </Field>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Labels" hint={worker ? "Required: which tasks this worker claims." : "A reply matches on its thread's labels."}>
          <Input
            required={worker}
            placeholder="kind=bug, state=open"
            value={labels}
            onChange={(e) => {
              setLabels(e.target.value);
              onChange({ labels: e.target.value.split(/[\s,]+/).filter(Boolean) });
            }}
          />
        </Field>
        {!worker && (
          <Field label="Data schema">
            <Input
              placeholder="Any, or git-commit@1"
              value={trigger.schema ?? ""}
              onChange={(e) => onChange({ schema: e.target.value.trim() || null })}
            />
          </Field>
        )}
      </div>
      <label className="flex items-start justify-between gap-3 text-ui">
        <span>
          <span className="block font-medium">Reply in thread</span>
          <span className="text-muted-foreground">
            Posts the run's result back where the message came from, cut to Board's 10,000 characters.
            {worker && " Either way, a worker completes each task with a short result."}
          </span>
        </span>
        <Switch checked={trigger.reply} onCheckedChange={(reply) => onChange({ reply })} />
      </label>
      {trigger.channel.trim() && (
        <div aria-live="polite" className="text-ui">
          {readers.error ? (
            <p className="text-destructive">{readers.error}</p>
          ) : !channel ? (
            <p className="text-muted-foreground">Checking who can read this channel…</p>
          ) : channel.private ? (
            <p className="flex items-start gap-2 text-muted-foreground">
              <Lock className="mt-0.5 size-4 shrink-0" />
              {channel.exists
                ? "Only you can read this channel."
                : "Carbon will create this channel, readable only by you."}
            </p>
          ) : (
            <div className="grid gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
              <p className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>
                  Others can read {channel.channel}: {channel.others.join(", ")}.
                  {posts && " Carbon posts nothing here unless you allow it."}
                </span>
              </p>
              {posts && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={allow || channel.allowed}
                    disabled={channel.allowed}
                    onChange={(e) => onAllow(e.target.checked)}
                  />
                  Post results here, where they can read them
                </label>
              )}
            </div>
          )}
        </div>
      )}
      <p className="flex items-start gap-2 text-ui text-muted-foreground">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" />
        <span>
          Each message reaches the agent as untrusted content, marked with its author and channel. It cannot change
          the permission mode.
          {bypass && " With Bypass permissions, anyone who can post here steers a run that edits without asking."}
        </span>
      </p>
    </div>
  );
}
