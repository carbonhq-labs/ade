import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { useEffect, useRef, useId, useState } from "react";
import { Bell, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SelectField } from "@/components/ui/select-field";
import { invoke } from "@/lib/transport";
import { defaults, useTaskPreferences, setTaskPreferences, type TaskPreferences } from "@/lib/taskPreferences";
import { useChord } from "@/hooks/useShortcuts";
import { formatChord } from "@/lib/shortcuts";
import SettingRow from "./SettingRow";

const actions = [
  { value: "steer", label: "Steer" }, { value: "queue", label: "Queue" }, { value: "newline", label: "New line" },
] as const;

export function SidebarSettings() {
  const { pagesEnabled } = useFeatureFlags();
  const { hiddenPages } = useTaskPreferences();
  return <section className="settings-section" data-setting="Sidebar pages">
    <h2>Sidebar pages</h2>
    <div className="settings-card settings-rows">
      {["Atoms", "Spaces", "Automations", "Design", "Issues"].filter(page => page !== "Spaces" || pagesEnabled).map(page =>
        <SettingRow key={page} id={"show-" + page} label={page}>
          <Switch id={"show-" + page} checked={!hiddenPages.includes(page)} onCheckedChange={show =>
            setTaskPreferences({ hiddenPages: show ? hiddenPages.filter(p => p !== page) : [...hiddenPages, page] })} />
        </SettingRow>)}
      <p className="text-muted-foreground">Hidden pages still open with keyboard shortcuts.</p>
    </div>
  </section>;
}

export function InputSettings() {
  const values = useTaskPreferences();
  const chord = useChord("queue.send");
  const keys = { enter: "Enter", queueKey: chord ? formatChord(chord).join("") : "Queue shortcut", altEnter: "Alt / Option + Enter" };
  return <section className="settings-section" data-setting="During a turn">
    <h2>During a turn</h2>
    <div className="settings-card settings-rows">
      {(Object.keys(keys) as (keyof typeof keys)[]).map(key =>
        <SettingRow key={key} asGroup id={"mid-turn-" + key} label={keys[key]}
          description={key === "queueKey" && !chord ? "Assign a queue shortcut in Shortcuts first." : undefined}>
          <SelectField roundedMenu label={keys[key]} disabled={key === "queueKey" && !chord}
            value={values[key]} options={actions} onChange={value => setTaskPreferences({ [key]: value })} />
        </SettingRow>)}
      <div className="flex items-center gap-4">
        <p className="mr-auto text-muted-foreground">Steer sends while the agent works. Queue waits for the next turn. Shift + Enter always starts a new line.</p>
        <Button size="sm" variant="outline" onClick={() => setTaskPreferences({ enter: defaults.enter, queueKey: defaults.queueKey, altEnter: defaults.altEnter })}><RotateCcw />Reset</Button>
      </div>
    </div>
  </section>;
}

type Flag = Exclude<keyof TaskPreferences, "hiddenPages" | "enter" | "altEnter" | "queueKey">;
function Toggle({ name, label, description }: { name: Flag; label: string; description: string }) {
  const id = useId();
  const values = useTaskPreferences();
  return <SettingRow id={id} label={label} description={description}>
    <Switch id={id} checked={values[name]} onCheckedChange={on => setTaskPreferences({ [name]: on })} />
  </SettingRow>;
}

function NotificationClip() {
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => { void import("@/lib/sound").then(mod => setName(mod.toneName())).catch(() => setError("Audio is unavailable.")); }, []);
  const change = async (file?: File) => {
    try {
      setError("");
      const sound = await import("@/lib/sound");
      await sound.changeNotificationSound(file);
      setName(sound.toneName());
    } catch (e) { setError(String(e)); }
  };
  return <div data-setting="Custom sound" className="flex flex-wrap items-center gap-2">
    <span className="mr-auto max-w-52 truncate">{name ?? "Default chime"}</span>
    <input type="file" accept="audio/*" hidden ref={input} onChange={event => {
      const file = event.target.files?.[0];
      if (file) void change(file);
      event.target.value = "";
    }} />
    <Button size="sm" variant="ghost" onClick={() => import("@/lib/sound").then(mod => mod.playNotification())}>Preview</Button>
    <Button size="sm" variant="outline" onClick={() => input.current?.click()}>{name ? "Replace sound" : "Upload custom sound"}</Button>
    {name && <Button size="sm" variant="ghost" onClick={() => change()}>Reset</Button>}
    {error && <span role="alert" className="text-destructive">{error}</span>}
  </div>;
}

export function NotificationSettings() {
  const [result, setResult] = useState("");
  const values = useTaskPreferences();
  return <>
    <section className="settings-section">
      <h2>On this device</h2>
      <div className="settings-card settings-rows">
        <Toggle name="desktop" label="Desktop notifications" description="Show system banners while Carbon is in the background." />
        <Toggle name="preview" label="Task titles" description="Include the task name in system banners." />
        <Toggle name="inApp" label="In-app alerts" description="Show a card when a different task needs your attention." />
        <Toggle name="sound" label="Task sound" description="Play a chime for in-app alerts when Sounds is on." />
        <NotificationClip />
        <div className="flex items-center gap-3">
          <Button size="sm" variant="outline" disabled={!values.desktop} onClick={async () => {
            try {
              await invoke("notify_session", { sessionId: "", kind: "completed", title: "Test notification", body: values.preview ? "Carbon task finished" : "" });
              setResult(import.meta.env.DEV ? "Desktop banners require an installed build on macOS." : "Check system permissions if no banner appears.");
            } catch { setResult("Couldn’t send a notification. Check system permissions."); }
          }}><Bell />Test notification</Button>
          <span role="status" className="text-muted-foreground">{result}</span>
        </div>
      </div>
    </section>
    <section className="settings-section">
      <h2>Notify when</h2>
      <div className="settings-card settings-rows">
        <Toggle name="completed" label="Task finished" description="An agent finishes its turn." />
        <Toggle name="asking" label="Needs input" description="An agent asks for permission, a secret or an answer." />
      </div>
    </section>
    <section className="settings-section">
      <h2>Notify for</h2>
      <div className="settings-card settings-rows">
        <Toggle name="local" label="Local tasks" description="Tasks running on this computer." />
        <Toggle name="remote" label="Remote tasks" description="Tasks on attached servers, plus Cloud tasks and Atoms you follow." />
      </div>
    </section>
  </>;
}
