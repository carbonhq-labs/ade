import { IS_MAC, LOCAL_MACHINE, LOCAL_MACHINE_LOWER } from "@/lib/platform";
import {
  ArrowLeftOutline18,
  ArrowRotateClockwiseOutline18,
  CheckOutline18,
  CircleArrowUpOutline18,
  CopyOutline18,
  LaptopGlyph18,
  LaptopOutline18,
  PlusOutline18,
  QrcodeOutline18,
  ServerGlyph18,
  ServerOutline18,
} from "@/components/icons/nucleo";
import { useEffect, useId, useRef, useState, type ClipboardEvent, type ComponentType, type FormEvent, type ReactNode } from "react";

import Segmented from "@/components/Segmented";
import CommandChip from "@/components/settings/CommandChip";
import { CancelOrConfirm } from "@/components/settings/InRowConfirm";
import SettingsHeaderAction from "@/components/settings/headerAction";
import ServerSetupDialog from "@/components/settings/ServerSetupDialog";
import { SpaceNameField } from "@/components/settings/SpacesSettings";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import Spinner from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { useCopied } from "@/hooks/useCopied";
import { useLocalServer, useServers } from "@/lib/servers";
import { invoke, listen, LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { pasteProblem, STAGE_LABELS, wakeFailureOf, WAKE_HINT, WAKE_PLACEHOLDER, wakeToSave } from "@/lib/wake";
import type { Failure, Fix, RemoteAccess, ServerInfo, Stage } from "@/types/events";

type TrustHost = Extract<Fix, { kind: "trust_host" }>;

/// What a machine's mark says: green answers, yellow is still trying, red
/// needs the reader, grey is switched off.
type Tone = "ok" | "busy" | "bad" | "off";

/// A machine's status in a word or two, for its row and its pane's subtitle.
/// The full sentence, where there is one, is the pane's callout.
function statusOf(server: ServerInfo): { label: string; tone: Tone } {
  if (!server.on) return { label: "Off", tone: "off" };
  if (server.status === "waking") return { label: "Waking…", tone: "busy" };
  if (server.status === "connecting") return { label: server.stage ? STAGE_LABELS[server.stage] : "Connecting…", tone: "busy" };
  if (server.status === "disconnected") {
    const label =
      server.fix?.kind === "trust_host" ? "Needs your OK"
      : server.fix?.kind === "install" ? "Needs setting up"
      : server.fix?.kind === "new_address" ? "Needs a new address"
      : "Can't connect";
    return { label, tone: "bad" };
  }
  if (server.restarting) return { label: "Restarts when idle", tone: "ok" };
  if (server.latest) return { label: "Update available", tone: "ok" };
  return { label: "Connected", tone: "ok" };
}

/// The machine the page opens on: This Mac if its own server is down, then the
/// first remote failing, then the first with an update out, else This Mac.
/// Something wrong is why most people come.
function firstPick(servers: ServerInfo[], local: ServerInfo | null): string {
  if (local?.status === "disconnected") return LOCAL;
  const failing = servers.find((s) => s.on && s.status === "disconnected" && (s.error || s.fix));
  const behind = servers.find((s) => s.on && s.status === "connected" && s.latest);
  return failing?.id ?? behind?.id ?? LOCAL;
}

/// A raised surface's edge as a ring rather than a border, in the hairline
/// tokens that flip with mode, with the card shadow under it in light alone:
/// dark's is `none`, which would void the ring sharing its shadow list. The
/// lines dividing the list from the pane stay borders, since they divide.
const SURFACE =
  "bg-card ring-1 ring-(--hairline) shadow-(--shadow-card) dark:shadow-none dark:ring-(--hairline-strong)";

/// What turns up in place — a failure, the remote access strip — fades in 4px
/// from above; exits are instant. Reduced motion keeps the fade alone.
const ENTER =
  "transition-[opacity,translate] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] starting:-translate-y-1 starting:opacity-0 motion-reduce:starting:translate-y-0";

/// `ENTER` once the caller has painted, never before: what is on screen when a
/// pane mounts — opening the page, picking another machine — starts settled.
/// A class added to an element already drawn never fires `@starting-style`.
function useEnter(): string {
  const [settled, setSettled] = useState(false);
  useEffect(() => setSettled(true), []);
  return settled ? ENTER : "";
}

/// One icon swapping for another in place: both stay mounted and cross-fade,
/// so the swap runs both ways with no motion library.
const SWAP = "transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)]";
const SHOWN = "scale-100 opacity-100 blur-0";
const HIDDEN = "scale-[0.25] opacity-0 blur-[4px]";

function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full transition-[background-color] duration-150 ease-out",
        tone === "ok" && "bg-accent-add",
        tone === "busy" && "animate-pulse bg-accent-command",
        tone === "bad" && "bg-destructive",
        tone === "off" && "bg-muted-foreground/40",
        className,
      )}
    />
  );
}

/// Every Carbon server this app shows, This Mac first: a list of machines
/// beside the picked one's settings, or under 520px the list alone with each
/// machine's settings one step in. A remote one's projects and sessions join
/// the sidebar while it is connected and stay, dimmed, while it is not — its
/// agents keep running there either way.
export default function ServersSettings() {
  const servers = useServers();
  const local = useLocalServer();
  const [adding, setAdding] = useState(false);
  // Chosen on the first render where the list is already known, so the first
  // paint is the right pane; `null` only while the list has yet to arrive.
  const [picked, setPicked] = useState<string | null>(() => (servers.length ? firstPick(servers, local) : null));
  useEffect(() => {
    if (picked === null && servers.length) setPicked(firstPick(servers, local));
  }, [picked, servers, local]);
  // A removed machine falls back to This Mac rather than an empty pane.
  const current = servers.find((s) => s.id === picked) ?? null;
  const pickedId = current?.id ?? LOCAL;
  // Only narrow does anything with this: the pane takes the list's place.
  const [drilled, setDrilled] = useState(false);
  const [focusTo, setFocusTo] = useState<"pane" | "list" | "heading" | "remove" | null>(null);
  const split = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);

  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  // One wake editor at a time, stamped per opening: a save closes only the
  // opening it came from, never a later one on the same machine.
  const [wakeEditing, setWakeEditing] = useState<{ id: string; opening: number } | null>(null);
  const openings = useRef(0);
  const [updates, setUpdates] = useState<Record<string, UpdateState>>({});
  const patchUpdate = (id: string, next: UpdateState) =>
    setUpdates((all) => ({ ...all, [id]: { ...all[id], ...next } }));
  const checkUpdate = (id: string) => {
    patchUpdate(id, { checking: true, said: undefined });
    invoke<string | null>("check_server_update", { id }, LOCAL)
      .then((latest) => {
        patchUpdate(id, { checking: false, said: latest ? undefined : "Up to date." });
        // A verdict, not a state: it retires the way the app's own check does.
        if (!latest) setTimeout(() => setUpdates((all) => all[id]?.said === "Up to date." ? { ...all, [id]: { ...all[id], said: undefined } } : all), 4000);
      })
      .catch((e) => patchUpdate(id, { checking: false, said: String(e) }));
  };
  // The host-key question for a saved machine, whose loop parked on it.
  const [trusting, setTrusting] = useState<{ server: ServerInfo; fix: TrustHost } | null>(null);
  // A server with no Carbon on it, being set up: from its pane, or from Add.
  const [installing, setInstalling] = useState<{
    line: string;
    name: string;
    connect: () => Promise<string>;
  } | null>(null);
  const editing = useRef(wakeEditing);
  editing.current = wakeEditing;
  // A save that failed after its editor was dismissed, kept in the pane since
  // the field that would have shown it is gone.
  const [wakeFailed, setWakeFailed] = useState<Record<string, string>>({});
  const forgetWakeFailure = (id: string) =>
    setWakeFailed((failed) => {
      const { [id]: _, ...rest } = failed;
      return rest;
    });
  // The machine whose editor just closed, so focus goes back to its Edit or
  // Add rather than falling to the body.
  const [refocus, setRefocus] = useState<string | null>(null);
  useEffect(() => {
    if (!refocus) return;
    split.current?.querySelector<HTMLElement>(`[data-wake-edit=${JSON.stringify(refocus)}]`)?.focus();
    setRefocus(null);
  }, [refocus]);

  // Drilling in hides the list under 520px, taking focus with it, so focus
  // follows to the pane's heading — and back to the machine's row on Back.
  // Wide, the list stays put and so does focus. A closed rename field or
  // Remove question hands focus back to the control it replaced.
  useEffect(() => {
    if (!focusTo) return;
    setFocusTo(null);
    const find = (selector: string) => split.current?.querySelector<HTMLElement>(selector);
    if (focusTo === "pane" && nav.current?.checkVisibility?.() === false) find("[data-pane-heading]")?.focus();
    if (focusTo === "heading") find("[data-pane-heading]")?.focus();
    if (focusTo === "remove") find("[data-remove]")?.focus();
    if (focusTo === "list") find(`[data-pick=${JSON.stringify(pickedId)}]`)?.focus();
  }, [focusTo, pickedId]);

  const pick = (id: string) => {
    // Leaving a machine dismisses its wake editor, whose field unmounts with
    // the pane: kept open, a save still out would throw into a field that is
    // gone, or close a fresh one the reader is typing in (#424).
    if (editing.current && editing.current.id !== id) setWakeEditing(null);
    setPicked(id);
    setRenaming(null);
    setRemoving(null);
    setDrilled(true);
    setFocusTo("pane");
  };

  const openWake = (id: string) => {
    forgetWakeFailure(id);
    setWakeEditing((open) => (open?.id === id ? open : { id, opening: ++openings.current }));
  };
  const closeWake = (opening: number) => {
    // Only when this opening is still the one on screen: closing another
    // moved focus somewhere already.
    if (editing.current?.opening !== opening) return;
    setWakeEditing(null);
    setRefocus(editing.current.id);
  };
  const saveWake = (id: string, opening: number) => async (wake: string | null) => {
    try {
      await invoke("set_server_wake", { id, wake }, LOCAL);
    } catch (err) {
      // The field shows it while open; dismissed, the pane does.
      if (editing.current?.opening === opening) throw err;
      setWakeFailed((failed) => ({ ...failed, [id]: `Couldn't save the wake command: ${String(err)}` }));
      return;
    }
    forgetWakeFailure(id);
    closeWake(opening);
  };

  const localTone: Tone = local?.status === "disconnected" ? "bad" : local?.status === "connecting" ? "busy" : "ok";

  return (
    <>
      <SettingsHeaderAction>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setAdding(true)}>
          <PlusOutline18 data-icon="inline-start" className="size-3.5" />
          Add server
        </Button>
      </SettingsHeaderAction>

      {/* A container query, not a media query: the page's width is the window
          less the rail and the section list, which a viewport size can't say. */}
      <div className="@container">
        <div
          ref={split}
          data-drilled={drilled}
          className={cn(
            "group/split grid overflow-hidden rounded-xl",
            SURFACE,
            "@min-[520px]:min-h-110 @min-[520px]:grid-cols-[12.5rem_minmax(0,1fr)]",
          )}
        >
          <nav
            ref={nav}
            aria-label="Servers"
            className="flex min-w-0 flex-col gap-0.5 p-1.5 @min-[520px]:border-r @min-[520px]:border-border/60 @max-[520px]:group-data-[drilled=true]/split:hidden"
          >
            <Pick
              id={LOCAL}
              active={pickedId === LOCAL}
              onClick={() => pick(LOCAL)}
              outline={LaptopOutline18}
              glyph={LaptopGlyph18}
              tone={localTone}
              name={LOCAL_MACHINE}
              note={local?.status === "disconnected" ? "Not running" : local?.status === "connecting" ? "Starting…" : "Running"}
            />
            {servers.length > 0 && <span className="px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">Remote</span>}
            {servers.map((s) => {
              const status = statusOf(s);
              return (
                <Pick
                  key={s.id}
                  id={s.id}
                  active={pickedId === s.id}
                  onClick={() => pick(s.id)}
                  outline={ServerOutline18}
                  glyph={ServerGlyph18}
                  tone={status.tone}
                  name={s.name}
                  note={status.label}
                  noteClass={status.tone === "bad" ? "text-destructive" : s.latest && s.status === "connected" && !s.restarting ? "text-accent-update" : undefined}
                />
              );
            })}
            {servers.length === 0 && (
              <p className="px-2 pt-3 text-ui text-muted-foreground">
                Add a machine you can SSH into, or another Mac with remote access on, to run sessions there.
              </p>
            )}
          </nav>

          <div className="min-w-0 p-4 @max-[520px]:group-data-[drilled=false]/split:hidden">
            <Button
              variant="ghost"
              size="sm"
              className="-mt-1 mb-2 -ml-2 text-muted-foreground @min-[520px]:hidden"
              onClick={() => {
                setDrilled(false);
                setFocusTo("list");
              }}
            >
              <ArrowLeftOutline18 data-icon="inline-start" className="size-3.5" />
              Servers
            </Button>
            {current ? (
              <ServerPane
                key={current.id}
                server={current}
                renaming={renaming === current.id}
                onRename={() => setRenaming(current.id)}
                onRenamed={(name) => {
                  setRenaming(null);
                  setFocusTo("heading");
                  if (name !== null) void invoke("rename_server", { id: current.id, name }, LOCAL).catch(console.error);
                }}
                onTrust={(fix) => setTrusting({ server: current, fix })}
                onInstall={() =>
                  setInstalling({
                    line: current.ssh!,
                    name: current.name,
                    connect: async () => {
                      await invoke("set_server_on", { id: current.id, on: true }, LOCAL);
                      return current.id;
                    },
                  })
                }
                wake={
                  wakeEditing?.id === current.id ? (
                    <WakeField
                      initial={current.wake}
                      onSave={saveWake(current.id, wakeEditing.opening)}
                      onCancel={() => closeWake(wakeEditing.opening)}
                    />
                  ) : null
                }
                onEditWake={() => openWake(current.id)}
                wakeFailed={wakeFailed[current.id]}
                update={updates[current.id] ?? {}}
                onUpdate={(next) => patchUpdate(current.id, next)}
                onCheckUpdate={() => checkUpdate(current.id)}
                removing={removing === current.id}
                onRemove={() => setRemoving(current.id)}
                onKeep={() => {
                  setRemoving(null);
                  setFocusTo("remove");
                }}
                onRemoved={() => {
                  setRemoving(null);
                  setPicked(LOCAL);
                  setDrilled(false);
                  setFocusTo("list");
                  void invoke("remove_server", { id: current.id }, LOCAL).catch(console.error);
                }}
              />
            ) : (
              <MacPane key={LOCAL} />
            )}
          </div>
        </div>
      </div>

      <AddServerDialog
        open={adding}
        onClose={() => setAdding(false)}
        onInstall={(line, name, wake) => {
          setAdding(false);
          setInstalling({
            line,
            name: name || line.replace(/^ssh\s+/, ""),
            connect: async () =>
              (await invoke<ServerInfo>("add_ssh_server", { line, name: name || null, wake }, LOCAL)).id,
          });
        }}
      />
      {installing && <ServerSetupDialog {...installing} onClose={() => setInstalling(null)} />}
      {trusting?.server.ssh && (
        <HostKeyDialog
          line={trusting.server.ssh}
          fix={trusting.fix}
          onClose={() => setTrusting(null)}
          onTrusted={() => {
            const id = trusting.server.id;
            setTrusting(null);
            void invoke("set_server_on", { id, on: true }, LOCAL).catch(console.error);
          }}
        />
      )}
    </>
  );
}

/// One machine in the list: its mark, its name and its status in words.
function Pick({
  id,
  active,
  onClick,
  outline: Outline,
  glyph: Glyph,
  tone,
  name,
  note,
  noteClass,
}: {
  id: string;
  active: boolean;
  onClick: () => void;
  outline: ComponentType<{ className?: string }>;
  glyph: ComponentType<{ className?: string }>;
  tone: Tone;
  name: string;
  note: string;
  noteClass?: string;
}) {
  return (
    <button
      type="button"
      data-pick={id}
      aria-current={active || undefined}
      onClick={onClick}
      // rounded-md: the card's 14px less the list's 6px inset, so the picked
      // row sits concentric in the corner. Background only, at hover speed:
      // the list is walked often, and the pane switches with no transition.
      className={cn(
        "flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none transition-[background-color] duration-100 ease-out focus-visible:ring-3 focus-visible:ring-ring/50",
        active ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
      )}
    >
      <span
        className={cn(
          "relative flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-well transition-[color] duration-150 ease-out",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {/* Outline at rest, filled when picked: one state pair, cross-faded. */}
        <span className="relative flex size-3.5">
          <Glyph className={cn("absolute inset-0 size-3.5", SWAP, active ? SHOWN : HIDDEN)} />
          <Outline className={cn("size-3.5", SWAP, active ? HIDDEN : SHOWN)} />
        </span>
        <Dot tone={tone} className="absolute -right-0.5 -bottom-0.5 ring-2 ring-card" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-ui font-medium">{name}</span>
        <span className={cn("truncate text-xs text-muted-foreground", noteClass)}>{note}</span>
      </span>
    </button>
  );
}

function PaneHeader({ title, subtitle, trailing }: { title: ReactNode; subtitle: ReactNode; trailing?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 pb-4">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {title}
        <div className="text-ui text-muted-foreground">{subtitle}</div>
      </div>
      {trailing}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1 pb-5">
      <h4 className="pb-1 text-xs font-medium text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

/// A label beside its value, the way the pane lists facts.
function Fact({ label, children, action }: { label: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center gap-3">
      <span className="w-28 shrink-0 text-ui text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 text-ui">{children}</div>
      {action}
    </div>
  );
}

const HEADING = "truncate text-base font-medium outline-none";

/// A remote machine's settings: the switch beside its name, what is wrong and
/// its fix, how it is reached and woken, its release, and Remove.
function ServerPane({
  server,
  renaming,
  onRename,
  onRenamed,
  onTrust,
  onInstall,
  wake,
  onEditWake,
  wakeFailed,
  update,
  onUpdate,
  onCheckUpdate,
  removing,
  onRemove,
  onKeep,
  onRemoved,
}: {
  server: ServerInfo;
  renaming: boolean;
  onRename: () => void;
  /// The name to save, or `null` for a cancelled edit.
  onRenamed: (name: string | null) => void;
  onTrust: (fix: TrustHost) => void;
  onInstall: () => void;
  /// The open wake editor, when this machine's is open.
  wake: ReactNode;
  onEditWake: () => void;
  wakeFailed?: string;
  update: UpdateState;
  onUpdate: (next: UpdateState) => void;
  onCheckUpdate: () => void;
  removing: boolean;
  onRemove: () => void;
  onKeep: () => void;
  onRemoved: () => void;
}) {
  const enter = useEnter();
  const status = statusOf(server);
  const failed = server.on && server.status === "disconnected" && (server.error || server.fix);
  const wakeFailure = wakeFailureOf(server);
  const cloud = server.id.startsWith("cloud-");
  const address = cloud ? "Cloud" : server.ssh ?? server.url;
  const retry = () => void (cloud ? invoke("wake_server", { server: server.id }, LOCAL)
    : invoke("set_server_on", { id: server.id, on: true }, LOCAL)).catch(console.error);
  const renameHint = useId();

  return (
    <>
      {renaming ? (
        <div className="pb-4">
          <SpaceNameField
            label={`Rename ${server.name}`}
            initial={server.named ? server.name : ""}
            action="Save"
            placeholder={address}
            allowEmpty
            onCancel={() => onRenamed(null)}
            onCommit={onRenamed}
          />
        </div>
      ) : (
        <PaneHeader
          title={
            // The name is the rename control: a heading the reader can click,
            // and where drill-in and a closed rename field put focus.
            <>
              <h3 className="flex min-w-0">
                <button
                  type="button"
                  data-pane-heading
                  // The name stays the heading's name; renaming is its description.
                  aria-describedby={renameHint}
                  onClick={onRename}
                  className={cn(HEADING, "cursor-text rounded-sm text-left decoration-border underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50")}
                >
                  {server.name}
                </button>
              </h3>
              <span id={renameHint} className="sr-only">Rename</span>
            </>
          }
          subtitle={
            <span className={cn(status.tone === "bad" ? "text-destructive" : status.tone === "ok" && "text-foreground")}>
              <span className="sr-only">Status: </span>
              {status.label}
            </span>
          }
          trailing={
            <Switch
              aria-label={`Connect to ${server.name}`}
              checked={server.on}
              onCheckedChange={(on) => void invoke("set_server_on", { id: server.id, on }, LOCAL).catch(console.error)}
            />
          }
        />
      )}

      {failed && (
        <div
          role="status"
          className={cn("mb-5 flex flex-col items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/6 px-3 py-2.5 text-ui text-destructive", enter)}
        >
          {server.error && <p className={cn(wakeFailure && "whitespace-pre-line")}>{server.error}</p>}
          {server.fix?.kind === "copy" && <CommandChip command={server.fix.command} />}
          {server.fix?.kind === "trust_host" && (
            <Button variant="secondary" size="sm" onClick={() => onTrust(server.fix as TrustHost)}>
              Check the host key
            </Button>
          )}
          {server.fix?.kind === "install" && server.ssh && (
            <Button variant="secondary" size="sm" onClick={onInstall}>
              Set up Carbon there
            </Button>
          )}
          {server.fix?.kind === "new_address" && (
            <div className="w-full">
              <NewAddressField onSave={(url) => invoke("set_server_address", { id: server.id, url: splitConnectLine(url).url }, LOCAL)} />
            </div>
          )}
          {(!server.fix || server.fix.kind === "copy") && (
            // A ghost button lines its label up with the sentence above it.
            <Button variant="ghost" size="sm" className="-ml-2.5 text-destructive hover:text-destructive" onClick={retry}>
              {cloud ? "Resume Cloud" : "Try again"}
            </Button>
          )}
        </div>
      )}

      <Section title="Connection">
        <Fact label={server.ssh ? "Login" : "Address"}>
          <code className="truncate font-mono text-code text-foreground" title={address}>{address}</code>
        </Fact>
        {cloud ? null : wake ? (
          <div className="py-1">{wake}</div>
        ) : (
          <Fact
            label="Wake command"
            action={
              <Button variant="ghost" size="xs" onClick={onEditWake} data-wake-edit={server.id}>
                {server.wake ? "Edit" : "Add"}
              </Button>
            }
          >
            {server.wake ? (
              <code className="truncate font-mono text-code text-foreground" title={server.wake}>{server.wake}</code>
            ) : (
              <span className="text-muted-foreground">None</span>
            )}
          </Fact>
        )}
        {wakeFailed && (
          <p role="alert" className="text-ui whitespace-pre-line text-destructive">
            {wakeFailed}
          </p>
        )}
      </Section>

      <Section title="Release">
        <Fact
          label="Channel"
          action={
            <Segmented
              label="Release channel"
              value={server.beta ? "beta" : "stable"}
              onPick={(v) => void invoke("set_server_beta", { id: server.id, beta: v === "beta" }, LOCAL).catch(console.error)}
              options={[
                { value: "stable", label: "Stable" },
                { value: "beta", label: "Beta" },
              ]}
            />
          }
        >
          <span className="truncate text-muted-foreground">{server.release ? `Runs v${server.release}` : "Not known yet"}</span>
        </Fact>
        {/* Off-line, it stays only to show a check's or an update's answer. */}
        {(server.status === "connected" || update.checking || update.said) && (
          <UpdateLine server={server} state={update} onChange={onUpdate} onCheck={onCheckUpdate} />
        )}
      </Section>

      <div className="flex items-center gap-2 border-t border-border/60 pt-4">
        <span className="min-w-0 flex-1 text-ui text-muted-foreground">Its agents keep running there.</span>
        {removing ? (
          // Asked in place, the transcription models' own reading: a modal is
          // more than forgetting an address is worth.
          <CancelOrConfirm verb="Remove" autoFocus onCancel={onKeep} onConfirm={onRemoved} />
        ) : (
          <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={onRemove} data-remove>
            Remove server
          </Button>
        )}
      </div>
    </>
  );
}

/// Where one server's update has got to on this page, held by the page: a
/// check answers in the pane, and survives switching to another machine.
type UpdateState = { checking?: boolean; busy?: boolean; asking?: boolean; said?: string };

/// A connected server's update, on one strip under its channel: a check and
/// its answer, an offer while a newer release is out on its channel, then
/// Restart now once the new one landed and the server waits on its agents.
function UpdateLine({
  server,
  state,
  onChange,
  onCheck,
}: {
  server: ServerInfo;
  state: UpdateState;
  onChange: (next: UpdateState) => void;
  onCheck: () => void;
}) {
  const update = () => {
    onChange({ busy: true, said: undefined });
    invoke<string>("update_server", { server: server.id }, LOCAL)
      .then((answer) => onChange({ busy: false, said: answer === "current" ? "No newer release is out yet." : undefined }))
      .catch((e) => onChange({ busy: false, said: String(e) }));
  };

  // One strip, the buttons' height, whatever it says: a check, its answer and
  // the offer it finds all land in the same place, so the pane never moves.
  // A sentence of the reader's own action outranks the standing label.
  const connected = server.status === "connected";
  const offering = connected && (server.restarting || !!server.latest);
  const label = (fallback: ReactNode) => <span className="min-w-0 flex-1">{state.said ?? fallback}</span>;
  let line: ReactNode;
  if (state.checking) {
    line = (
      <>
        <Spinner className="size-3.5" />
        {label("Checking for updates…")}
      </>
    );
  } else if (connected && server.restarting) {
    line = (
      <>
        {label("Updated. Restarts once its agents finish.")}
        {state.asking ? (
          <CancelOrConfirm
            verb="Restart"
            autoFocus
            onCancel={() => onChange({ asking: false })}
            onConfirm={() => {
              onChange({ asking: false });
              void invoke("restart_server_now", { server: server.id }, LOCAL).catch((e) => onChange({ said: String(e) }));
            }}
          >
            <span>Stops running agents.</span>
          </CancelOrConfirm>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => onChange({ asking: true, said: undefined })}>
            <ArrowRotateClockwiseOutline18 data-icon="inline-start" className="size-3.5" />
            Restart now
          </Button>
        )}
      </>
    );
  } else if (connected && server.latest) {
    line = (
      <>
        {label(state.busy ? "Updating…" : `v${server.latest} is out.`)}
        <Button
          variant="ghost"
          size="sm"
          disabled={state.busy}
          onClick={() =>
            void invoke("ignore_server_update", { id: server.id, version: server.latest }, LOCAL).catch(console.error)
          }
        >
          Ignore
        </Button>
        <Button variant="secondary" size="sm" disabled={state.busy} onClick={update}>
          {/* The spinner carries the icon's mark, so the label doesn't shift when it swaps in. */}
          {state.busy ? (
            <span data-icon="inline-start" className="flex"><Spinner className="size-3.5" /></span>
          ) : (
            <CircleArrowUpOutline18 data-icon="inline-start" className="size-3.5" />
          )}
          Update
        </Button>
      </>
    );
  } else if (!connected) {
    // Only an answer keeps the strip here off-line, and nothing can be asked.
    line = label("");
  } else {
    line = (
      <>
        {label(<span className="text-muted-foreground">Checked hourly.</span>)}
        <Button variant="ghost" size="sm" onClick={onCheck}>
          Check now
        </Button>
      </>
    );
  }

  return (
    <div
      className={cn(
        "mt-1 flex min-h-11 items-center gap-1.5 rounded-lg px-3 py-1.5 text-ui transition-[background-color] duration-150 ease-out",
        offering ? "bg-accent-update/8" : "bg-surface-well/50",
      )}
    >
      {line}
    </div>
  );
}

/// This Mac's background server, and its remote access: on, the server serves
/// this Mac's sessions at a public address, the same across restarts, for
/// another Mac's Add server. A switch here, under its own heading: on the old
/// row it read as turning the Mac off, which a labelled section no longer does.
function MacPane() {
  const server = useLocalServer();
  const enter = useEnter();
  const [remote, setRemote] = useState<RemoteAccess>({ on: false, address: null, error: null });

  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | undefined;
    void listen<RemoteAccess>("remote_access_changed", ({ payload, server }) => {
      if (server === LOCAL) setRemote(payload);
    }).then((off) => {
      if (!live) return off();
      unlisten = off;
      void invoke<RemoteAccess>("get_remote_access", {}, LOCAL).then((now) => live && setRemote(now));
    });
    return () => {
      live = false;
      unlisten?.();
    };
  }, []);

  const setOn = (on: boolean) => void invoke("set_remote_access", { on }, LOCAL).catch(console.error);
  const starting = remote.on && !remote.address && !remote.error;
  const down = server?.status === "disconnected";

  return (
    <>
      <PaneHeader
        title={
          <h3 data-pane-heading tabIndex={-1} className={HEADING}>
            {LOCAL_MACHINE}
          </h3>
        }
        subtitle={
          down ? (
            <span className="text-destructive">{server.error ?? `The server on ${LOCAL_MACHINE_LOWER} is not running.`}</span>
          ) : (
            "Runs your sessions, with Carbon open or closed."
          )
        }
      />
      <Section title="Remote access">
        <div className="flex items-center gap-4 py-1">
          <p className={cn("min-w-0 flex-1 text-ui", remote.error ? "text-destructive" : "text-muted-foreground")}>
            {starting ? (
              <span className="inline-flex items-center gap-1.5">
                <Spinner className="size-3" />
                Starting remote access. The first time takes about 30 seconds.
              </span>
            ) : (
              (remote.error ?? `Lets your other ${IS_MAC ? "Macs" : "devices"} and your iPhone reach ${LOCAL_MACHINE_LOWER}'s sessions while it is awake.`)
            )}
          </p>
          <Switch aria-label="Remote access" checked={remote.on} onCheckedChange={setOn} />
        </div>
        {remote.on && remote.address && (
          <div className={cn("flex flex-col gap-1.5 pt-1", enter)}>
            <RemoteStrip address={remote.address} />
            <p className="text-ui text-muted-foreground">
              Paste the address and token into Add server on another Mac, or scan the code from the iPhone.
            </p>
          </div>
        )}
      </Section>
    </>
  );
}

/// Both halves of Add server's form, and the phone's QR. The token is fetched
/// on Copy alone and never held here.
function RemoteStrip({ address }: { address: string }) {
  const [copied, copy] = useCopied<"address" | "token">();
  return (
    <div className="flex h-8 w-full min-w-0 items-center rounded-md border border-border dark:border-input">
      <code className="flex-1 truncate pl-3 font-mono text-code text-foreground">{address}</code>
      <CopyIcon label="Copy address" done={copied === "address"} onClick={() => void copy(address, "address")} />
      <span aria-hidden className="h-full w-px bg-border dark:bg-input" />
      <code className="w-24 shrink-0 truncate pl-3 font-mono text-code text-muted-foreground">••••••••••</code>
      <CopyIcon
        label="Copy token"
        done={copied === "token"}
        onClick={() =>
          void invoke<string>("remote_access_token", {}, LOCAL)
            .then((token) => copy(token, "token"))
            .catch(console.error)
        }
      />
      <span aria-hidden className="h-full w-px bg-border dark:bg-input" />
      <PairButton />
    </div>
  );
}

// 4px: the strip's 8px less its 3px inset and 1px border, so the end button's
// hover hugs the strip's corner.
const STRIP_ICON =
  "mx-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-muted-foreground outline-none transition-[scale,background-color,color] duration-150 ease-out hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 motion-safe:active:scale-[0.96]";

function CopyIcon({ label, done, onClick }: { label: string; done: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={done ? `${label.replace("Copy ", "")} copied` : label} onClick={onClick} className={STRIP_ICON}>
      {/* Both glyphs stay mounted and cross-fade, so the check eases in and back out. */}
      <span className="relative flex size-3.5">
        <CheckOutline18 aria-hidden className={cn("absolute inset-0 size-3.5", SWAP, done ? SHOWN : HIDDEN)} />
        <CopyOutline18 aria-hidden className={cn("size-3.5", SWAP, done ? HIDDEN : SHOWN)} />
      </span>
    </button>
  );
}

/// The phone's way in: a QR of address, token and this Mac's name. It
/// carries the token, so it is fetched on open and dropped on close, and
/// never sits on screen unasked.
function PairButton() {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Bumped on open and close, so an answer landing after either is dropped
  // rather than putting the token back in state.
  const asked = useRef(0);

  const show = () => {
    const ask = ++asked.current;
    setSvg(null);
    setError(null);
    setOpen(true);
    void invoke<string>("remote_access_qr", {}, LOCAL)
      .then((qr) => ask === asked.current && setSvg(qr))
      .catch((e) => ask === asked.current && setError(String(e)));
  };
  const close = () => {
    asked.current++;
    setOpen(false);
    setSvg(null);
    setError(null);
  };

  return (
    <>
      <button type="button" aria-label="Pair a phone" onClick={show} className={STRIP_ICON}>
        <QrcodeOutline18 className="size-3.5" />
      </button>
      <Dialog open={open} onOpenChange={(next) => !next && close()}>
        <DialogContent className="max-w-80">
          <DialogHeader>
            <DialogTitle>Pair a phone</DialogTitle>
            <DialogDescription>
              Point the iPhone's Camera at this, or scan it from Carbon's Add server. Anyone holding it can use {LOCAL_MACHINE_LOWER}.
            </DialogDescription>
          </DialogHeader>
          {/* White under the code whatever the theme: a scanner reads dark on light. */}
          <div className="flex aspect-square min-w-0 items-center justify-center rounded-lg bg-white p-3">
            {svg ? (
              <img alt="Pairing QR code" className="size-full" src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} />
            ) : error ? (
              <p className="text-center text-ui text-black/60">{error}</p>
            ) : (
              <Spinner className="size-4 text-black/40" />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/// A machine's wake command, edited in place. Saving an empty field clears it.
function WakeField({
  initial,
  onSave,
  onCancel,
}: {
  initial: string | null;
  onSave: (wake: string | null) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const noteId = useId();

  const save = async (wake: string | null) => {
    setBusy(true);
    setProblem(null);
    try {
      await onSave(wake);
    } catch (err) {
      setProblem(String(err));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const answer = wakeToSave(text);
    if ("problem" in answer) setProblem(answer.problem);
    else void save(answer.wake);
  };

  return (
    <form
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onCancel();
      }}
      className="flex flex-col gap-1.5"
    >
      <span className="text-ui font-medium">Wake command</span>
      <div className="flex gap-1.5">
        <Input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setProblem(null);
          }}
          placeholder={WAKE_PLACEHOLDER}
          aria-label="Wake command"
          aria-invalid={!!problem}
          aria-describedby={wakeDescribedBy(noteId, problem)}
          onPaste={refuseLines(setProblem)}
          // Locked while its save runs, so nothing typed meanwhile is lost to it.
          readOnly={busy}
          autoFocus
          className="font-mono text-code"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        {/* Open while a save runs: the save goes on, and closes no later editor. */}
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        {initial && (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void save(null)}>
            Clear
          </Button>
        )}
        <Button type="submit" variant="secondary" size="sm" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
      <WakeNote id={noteId} problem={problem} />
    </form>
  );
}

/// Under a wake field: the hint, or why its text cannot be saved. The second
/// sits in an alert region drawn all along, so a refused paste, a refused save
/// and a save the server failed are all announced.
function WakeNote({ id, problem, optional = false }: { id: string; problem: string | null; optional?: boolean }) {
  return (
    <>
      {!problem && (
        <p id={`${id}-hint`} className="text-ui text-muted-foreground">
          {optional ? `Optional. ${WAKE_HINT}` : WAKE_HINT}
        </p>
      )}
      <p id={`${id}-problem`} role="alert" className={problem ? "text-ui text-destructive" : "sr-only"}>
        {problem}
      </p>
    </>
  );
}

const wakeDescribedBy = (id: string, problem: string | null) => (problem ? `${id}-problem` : `${id}-hint`);

/// A wake field's paste handler: text of several lines is refused before it
/// lands, since a single-line input would run the lines together.
const refuseLines = (onProblem: (problem: string) => void) => (e: ClipboardEvent<HTMLInputElement>) => {
  const problem = pasteProblem(e.clipboardData.getData("text"));
  if (!problem) return;
  e.preventDefault();
  onProblem(problem);
};

/// `carbon tunnel` prints the address and the token as one line, so a paste of
/// it fills both fields. Anything else is an address alone.
function splitConnectLine(text: string): { url: string; token?: string } {
  const [url, token, ...rest] = text.trim().split(/\s+/);
  if (!rest.length && token && /^[0-9a-f]{64}$/i.test(token)) return { url, token };
  return { url: text };
}

/// The row's own question once a tunnel restarted: the token is kept, so the
/// new address is all it needs. A pasted connect line is taken whole.
function NewAddressField({ onSave }: { onSave: (url: string) => Promise<void> }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave(url);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} className="flex flex-col gap-1.5">
      <div className="flex gap-1.5">
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="wss://…opentunnel.xyz"
          aria-label="New address"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        <Button type="submit" variant="secondary" size="sm" disabled={busy || !url.trim()}>
          {busy ? "Connecting…" : "Connect"}
        </Button>
      </div>
      {error && <p className="text-ui text-destructive">{error}</p>}
    </form>
  );
}

/// A rejected `add_ssh_server` carries a `Failure`; anything else is a string.
function asFailure(err: unknown): Failure {
  if (err && typeof err === "object" && "message" in err) return err as Failure;
  return { message: String(err), fix: null };
}

/// Two ways in. The SSH line is the one a reader already has: the app logs in
/// with it, forwards the server's port, reads its token and starts it if it is
/// stopped. Address and token is for a server reached some other way.
function AddServerDialog({
  open,
  onClose,
  onInstall,
}: {
  open: boolean;
  onClose: () => void;
  /// Reached Carbon's absence over a working login: set it up there.
  onInstall: (line: string, name: string, wake: string | null) => void;
}) {
  const [viaSsh, setViaSsh] = useState(true);
  const [line, setLine] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [wake, setWake] = useState("");
  const [wakeProblem, setWakeProblem] = useState<string | null>(null);
  const wakeNoteId = useId();
  const wakeInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<Stage | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [trusting, setTrusting] = useState<TrustHost | null>(null);
  // Pressing Add starts the setup, and from then on only the buttons leave.
  const [started, setStarted] = useState(false);

  useEffect(() => {
    if (!busy || !viaSsh) return;
    let unlisten: (() => void) | undefined;
    let live = true;
    void listen<Stage>("server_adding", ({ payload, server }) => {
      if (server === LOCAL) setStage(payload);
    }).then((off) => (live ? (unlisten = off) : off()));
    return () => {
      live = false;
      unlisten?.();
    };
  }, [busy, viaSsh]);

  const close = () => {
    setLine("");
    setUrl("");
    setToken("");
    setName("");
    setWake("");
    setWakeProblem(null);
    setFailure(null);
    setViaSsh(true);
    setStarted(false);
    onClose();
  };

  const add = async () => {
    // Checked before anything connects, so a refused command costs no login.
    const checked = wakeToSave(wake);
    if ("problem" in checked) {
      setWakeProblem(checked.problem);
      wakeInput.current?.focus();
      return;
    }
    setStarted(true);
    setBusy(true);
    setStage(null);
    setFailure(null);
    try {
      if (viaSsh) {
        await invoke<ServerInfo>("add_ssh_server", { line, name: name.trim() || null, wake: checked.wake }, LOCAL);
      } else {
        await invoke<ServerInfo>("add_server", { url, token, name: name.trim() || null, wake: checked.wake }, LOCAL);
      }
      close();
    } catch (err) {
      const failed = asFailure(err);
      if (failed.fix?.kind === "install") {
        const [l, n] = [line.trim(), name.trim()];
        close();
        onInstall(l, n, checked.wake);
        return;
      }
      setFailure(failed);
      if (failed.fix?.kind === "trust_host") setTrusting(failed.fix);
    } finally {
      setBusy(false);
      setStage(null);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void add();
  };

  const ready = viaSsh ? line.trim() : url.trim() && token.trim();

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" showClose={false} dismissible={!started}>
        <DialogHeader>
          <DialogTitle>Add server</DialogTitle>
          <DialogDescription>
            {viaSsh
              ? "Run sessions on a machine you can SSH into. Carbon uses your existing key."
              : "Connect by the address carbon tunnel prints, or any running carbon serve."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3">
          {viaSsh ? (
            <Field label="SSH" hint="The line you log in with. -p and ~/.ssh/config names work.">
              <Input
                value={line}
                onChange={(e) => setLine(e.target.value)}
                placeholder="ssh root@203.0.113.7"
                autoFocus
                required
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
              />
            </Field>
          ) : (
            <>
              <Field label="Address" hint="Paste carbon tunnel's whole line and the token fills in too.">
                <Input
                  value={url}
                  onChange={(e) => {
                    const pasted = splitConnectLine(e.target.value);
                    setUrl(pasted.url);
                    if (pasted.token) setToken(pasted.token);
                  }}
                  placeholder="wss://…opentunnel.xyz"
                  autoFocus
                  required
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                />
              </Field>
              <Field label="Token" hint="In serve-token, in the server's Carbon directory.">
                <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} required />
              </Field>
            </>
          )}
          <Field label="Name" hint="Optional. Drawn after its projects' names in the sidebar.">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="vps" />
          </Field>
          {/* The note sits outside the label, or its text would join the field's name. */}
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-1.5">
              <span className="text-ui font-medium">Wake command</span>
              <Input
                ref={wakeInput}
                value={wake}
                onChange={(e) => {
                  setWake(e.target.value);
                  setWakeProblem(null);
                }}
                onPaste={refuseLines(setWakeProblem)}
                placeholder={WAKE_PLACEHOLDER}
                aria-invalid={!!wakeProblem}
                aria-describedby={wakeDescribedBy(wakeNoteId, wakeProblem)}
                className="font-mono text-code"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
              />
            </label>
            <WakeNote id={wakeNoteId} problem={wakeProblem} optional />
          </div>
          {/* Drawn all along, so the failure a connect comes back with is announced. */}
          <p role="alert" className={failure ? "text-ui text-destructive" : "sr-only"}>
            {failure?.message}
          </p>
          {failure?.fix?.kind === "copy" && (
            <div className="-mt-1.5 self-start">
              <CommandChip command={failure.fix.command} />
            </div>
          )}
          {failure?.fix?.kind === "trust_host" && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="-mt-1.5 self-start"
              onClick={() => setTrusting(failure.fix as TrustHost)}
            >
              Check the host key
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2 self-start text-muted-foreground"
            disabled={busy}
            onClick={() => {
              setViaSsh(!viaSsh);
              setFailure(null);
            }}
          >
            {viaSsh ? "Use an address and token instead" : "Use an SSH login instead"}
          </Button>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !ready}>
              {busy ? (stage ? STAGE_LABELS[stage] : "Connecting…") : failure ? "Try again" : "Add"}
            </Button>
          </div>
        </form>
      </DialogContent>
      {trusting && (
        <HostKeyDialog
          line={line}
          fix={trusting}
          onClose={() => setTrusting(null)}
          onTrusted={() => {
            setTrusting(null);
            void add();
          }}
        />
      )}
    </Dialog>
  );
}

/// The question `ssh` asks the first time it meets a server, asked here since
/// the app's `ssh` never stops on a prompt. Yes files the key in known_hosts
/// the way ssh would; from then on ssh itself refuses any other key.
function HostKeyDialog({
  line,
  fix,
  onClose,
  onTrusted,
}: {
  line: string;
  fix: TrustHost;
  onClose: () => void;
  onTrusted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyFile = `/etc/ssh/ssh_host_${fix.keyType.toLowerCase()}_key.pub`;

  const trust = async () => {
    setBusy(true);
    setError(null);
    try {
      await invoke("trust_host_key", { line, fingerprint: fix.fingerprint }, LOCAL);
      onTrusted();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" showClose={false} dismissible={false}>
        <DialogHeader>
          <DialogTitle>Is this the right server?</DialogTitle>
          <DialogDescription>
            {LOCAL_MACHINE} has never connected to {fix.host}. Its {fix.keyType} key fingerprint is:
          </DialogDescription>
        </DialogHeader>
        <code className="rounded-md border border-border px-2 py-1.5 font-mono text-code break-all dark:border-input">
          {fix.fingerprint}
        </code>
        <p className="text-ui text-muted-foreground">
          To check it, run this on the server and compare:
        </p>
        <CommandChip command={`ssh-keygen -lf ${keyFile}`} />
        {error && <p className="text-ui text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={busy} onClick={() => void trust()} autoFocus>
            {busy ? "Saving…" : "Trust and connect"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-ui font-medium">{label}</span>
      {children}
      {hint && <span className="text-ui text-muted-foreground">{hint}</span>}
    </label>
  );
}
