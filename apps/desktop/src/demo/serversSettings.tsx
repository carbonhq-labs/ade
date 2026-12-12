import { mockIPC } from "@tauri-apps/api/mocks";
import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { act, getWorld, TOKEN } from "@/demo/serversSettings/world";
import "../App.css";

// Only the bridge is faked, and it does to the shared world what Rust would,
// so the current page and the three variants always show the same servers.
mockIPC(
  async (command, payload) => {
    const request = payload as { cmd: string; args: Record<string, unknown> };
    const { cmd, args } = command === "server_invoke" ? request : { cmd: command, args: (payload ?? {}) as Record<string, unknown> };
    const id = String(args?.id ?? args?.server ?? "");
    switch (cmd) {
      case "list_servers": return getWorld().servers;
      case "local_server": return getWorld().local;
      case "get_remote_access": return getWorld().remote;
      case "set_remote_access": return void act.setRemote(!!args.on);
      case "remote_access_token": return TOKEN;
      case "remote_access_qr": return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="2" height="2"/><rect x="2" y="2" width="2" height="2"/></svg>`;
      case "set_server_on": return void act.setOn(id, !!args.on);
      case "rename_server": return act.rename(id, String(args.name ?? ""));
      case "set_server_wake": return act.setWake(id, (args.wake as string | null) ?? null);
      case "set_server_beta": return act.setBeta(id, !!args.beta);
      case "remove_server": return act.remove(id);
      case "check_server_update": return act.check(id);
      case "ignore_server_update": return act.ignore(id);
      case "update_server": return act.update(id).then(() => "restarting");
      case "restart_server_now": return act.restartNow(id);
      case "trust_host_key": return act.trust(getWorld().servers.find((s) => s.ssh === args.line)?.id ?? "");
      case "add_ssh_server":
      case "add_server": throw { message: "Adding is not part of this demo.", fix: null };
      default: return null;
    }
  },
  { shouldMockEvents: true },
);

// After the mock: the app's modules reach for Tauri as they load.
const [{ default: ServersSettings }, { default: VariantCards }, { default: VariantList }, { default: VariantSplit }, { SettingsHeaderSlot }, { TooltipProvider }, { Button }, { default: DemoThemeBar }] =
  await Promise.all([
    import("@/components/settings/ServersSettings"),
    import("@/demo/serversSettings/VariantCards"),
    import("@/demo/serversSettings/VariantList"),
    import("@/demo/serversSettings/VariantSplit"),
    import("@/components/settings/headerAction"),
    import("@/components/ui/tooltip"),
    import("@/components/ui/button"),
    import("@/demo/ThemeBar"),
  ]);

const VARIANTS = [
  { id: "current", label: "Current", note: "What ships: C, built for real (#470). Under 520px the list fills the page and a machine opens one step in." },
  {
    id: "cards",
    label: "A · Cards",
    note: "A card per machine. Status is a word, not only a dot. Failures and updates draw as a band inside their card. Address and wake command are always visible.",
  },
  {
    id: "list",
    label: "B · List",
    note: "Two inset lists, one line per machine. Click a row to open every setting under it: name, wake command, channel, updates, remove. Nothing hides behind ⋯.",
  },
  {
    id: "split",
    label: "C · Split",
    note: "Machines on the left, the picked one's settings on the right. The list says whether everything is up; the pane has room to explain the rest.",
  },
] as const;
type Variant = (typeof VARIANTS)[number]["id"];

function Demo() {
  const initial = new URLSearchParams(location.search).get("v");
  const [variant, setVariant] = useState<Variant>(VARIANTS.some((v) => v.id === initial) ? (initial as Variant) : "cards");
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [log, setLog] = useState<string[]>([]);

  useEffect(() => {
    const onLog = (e: Event) => setLog((all) => [...all.slice(-4), (e as CustomEvent<string>).detail]);
    // Number keys switch variants, so two can be compared without the mouse.
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey) return;
      const picked = VARIANTS[Number(e.key)];
      if (picked) setVariant(picked.id);
    };
    window.addEventListener("demo-log", onLog);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("demo-log", onLog);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    const url = new URL(location.href);
    url.searchParams.set("v", variant);
    history.replaceState(null, "", url);
  }, [variant]);

  const note = VARIANTS.find((v) => v.id === variant)!.note;

  return (
    <TooltipProvider>
      <DemoThemeBar />
      <div className="sticky top-0 z-40 flex flex-wrap items-center gap-1.5 border-b border-border bg-background/80 px-6 py-2.5 backdrop-blur">
        {VARIANTS.map((v, i) => (
          <Button key={v.id} size="sm" variant={variant === v.id ? "secondary" : "ghost"} onClick={() => setVariant(v.id)}>
            <span className="text-muted-foreground">{i}</span>
            {v.label}
          </Button>
        ))}
        <span className="mx-1 h-4 w-px bg-border" />
        <Button size="sm" variant="ghost" onClick={act.reset}>Reset servers</Button>
        <Button size="sm" variant="ghost" onClick={act.emptyList}>No remote servers</Button>
      </div>
      {/* The settings page's own column: 40rem, left-aligned, the same padding. */}
      <main className="flex w-full max-w-160 flex-col gap-7 px-8 pt-5 pb-64">
        <div className="flex flex-col gap-1">
          <div className="flex h-7 items-center gap-2">
            <h1 className="text-base font-medium">Servers</h1>
            <div ref={setSlot} className="contents" />
          </div>
          <p className="text-ui text-muted-foreground">{note}</p>
        </div>
        <SettingsHeaderSlot.Provider value={slot}>
          {variant === "current" && <ServersSettings />}
          {variant === "cards" && <VariantCards />}
          {variant === "list" && <VariantList />}
          {variant === "split" && <VariantSplit />}
        </SettingsHeaderSlot.Provider>
        {log.length > 0 && (
          <ul className="flex flex-col gap-0.5 font-mono text-code text-muted-foreground">
            {log.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
      </main>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Demo />
  </React.StrictMode>,
);
