import { useState, type ComponentType, type ReactNode } from "react";
import { LaptopGlyph18, LaptopOutline18, PlusOutline18, ServerGlyph18, ServerOutline18 } from "@/components/icons/nucleo";
import Segmented from "@/components/Segmented";
import { CancelOrConfirm } from "@/components/settings/InRowConfirm";
import { SpaceNameField } from "@/components/settings/SpacesSettings";
import { Button } from "@/components/ui/button";
import Spinner from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { ServerInfo } from "@/types/events";
import { Dot, Fact, FixAction, Mono, pageLog, RemoteStrip, SURFACE, toneText, UpdateActions, useEnter, WakeEditor } from "./parts";
import { act, addressOf, statusOf, useWorld } from "./world";

/// C: the machines as a list on the left and the picked one's settings on the
/// right, the way Accounts reads a harness. The list answers "is everything
/// up"; the pane answers everything else, with room to say it in full.
export default function VariantSplit() {
  const { servers } = useWorld();
  const [picked, setPicked] = useState("local");
  const current = servers.find((s) => s.id === picked);
  const id = current ? picked : "local";

  return (
    <div className={cn("grid min-h-110 grid-cols-[12.5rem_minmax(0,1fr)] overflow-hidden rounded-xl", SURFACE)}>
      <nav aria-label="Servers" className="flex flex-col gap-0.5 border-r border-border/60 p-1.5">
        <Pick active={id === "local"} onClick={() => setPicked("local")} outline={LaptopOutline18}
          glyph={LaptopGlyph18} tone="ok" name="This Mac" note="Running" />
        <span className="px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">Remote</span>
        {servers.map((s) => {
          const status = statusOf(s);
          return (
            <Pick
              key={s.id}
              active={id === s.id}
              onClick={() => setPicked(s.id)}
              outline={ServerOutline18}
              glyph={ServerGlyph18}
              tone={status.tone}
              name={s.name}
              note={s.status === "connected" && s.latest ? "Update available" : status.label}
              noteClass={s.status === "connected" && s.latest ? "text-accent-update" : status.tone === "bad" ? "text-destructive" : undefined}
            />
          );
        })}
        <Button variant="ghost" size="sm" className="mt-auto justify-start text-muted-foreground" onClick={() => pageLog("Add server opens the existing dialog.")}>
          <PlusOutline18 data-icon="inline-start" className="size-3.5" />
          Add server
        </Button>
      </nav>
      <div className="min-w-0 p-4">
        {current ? <ServerPane key={current.id} server={current} onRemoved={() => setPicked("local")} /> : <MacPane />}
      </div>
    </div>
  );
}

function Pick({
  active,
  onClick,
  outline: Outline,
  glyph: Glyph,
  tone,
  name,
  note,
  noteClass,
}: {
  active: boolean;
  onClick: () => void;
  outline: ComponentType<{ className?: string }>;
  glyph: ComponentType<{ className?: string }>;
  tone: ReturnType<typeof statusOf>["tone"];
  name: string;
  note: string;
  noteClass?: string;
}) {
  return (
    <button
      type="button"
      aria-current={active || undefined}
      onClick={onClick}
      // rounded-md: the card's 14px less the nav's 6px inset, so the selection
      // sits concentric in the corner. Background only, at hover speed: this is
      // walked through often, and the pane switches with no transition at all.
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
          <Glyph className={cn("absolute inset-0 size-3.5", ICON_SWAP, active ? SHOWN : HIDDEN)} />
          <Outline className={cn("size-3.5", ICON_SWAP, active ? HIDDEN : SHOWN)} />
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

const ICON_SWAP = "transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)]";
const SHOWN = "scale-100 opacity-100 blur-0";
const HIDDEN = "scale-[0.25] opacity-0 blur-[4px]";

function PaneHeader({ title, subtitle, trailing }: { title: ReactNode; subtitle: ReactNode; trailing?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 pb-4">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3 className="truncate text-base font-medium">{title}</h3>
        <div className="truncate text-ui text-muted-foreground">{subtitle}</div>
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

function MacPane() {
  const { remote } = useWorld();
  const enter = useEnter();
  return (
    <>
      <PaneHeader title="This Mac" subtitle="Runs your sessions, with Carbon open or closed." />
      <Section title="Remote access">
        <div className="flex items-center gap-4 py-1">
          <p className="min-w-0 flex-1 text-ui text-muted-foreground">
            Lets your other Macs and your iPhone reach this Mac's sessions while it is awake.
          </p>
          <Switch aria-label="Remote access" checked={remote.on} onCheckedChange={(on) => void act.setRemote(on)} />
        </div>
        {remote.on &&
          (remote.address ? (
            <>
              <RemoteStrip remote={remote} className={cn("mt-2", enter)} />
              <p className="pt-1.5 text-ui text-muted-foreground">
                Paste the address and token into Add server on another Mac, or scan the code from the iPhone.
              </p>
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-ui text-muted-foreground">
              <Spinner className="size-3" />
              Starting. The first time takes about 30 seconds.
            </span>
          ))}
      </Section>
    </>
  );
}

function ServerPane({ server: s, onRemoved }: { server: ServerInfo; onRemoved: () => void }) {
  const status = statusOf(s);
  const enter = useEnter();
  const [renaming, setRenaming] = useState(false);
  const [wakeOpen, setWakeOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [checking, setChecking] = useState<"busy" | "current" | null>(null);
  const failed = s.on && s.status === "disconnected" && s.error;

  return (
    <>
      {renaming ? (
        <div className="pb-4">
          <SpaceNameField
            label={`Rename ${s.name}`}
            initial={s.named ? s.name : ""}
            action="Save"
            placeholder={addressOf(s)}
            allowEmpty
            onCancel={() => setRenaming(false)}
            onCommit={(name) => {
              setRenaming(false);
              act.rename(s.id, name);
            }}
          />
        </div>
      ) : (
        <PaneHeader
          title={
            <button type="button" className="cursor-text rounded-sm text-left outline-none hover:underline hover:decoration-border focus-visible:ring-3 focus-visible:ring-ring/50" onClick={() => setRenaming(true)}>
              {s.name}
            </button>
          }
          subtitle={<span className={toneText(status.tone)}>{status.label}</span>}
          trailing={<Switch aria-label={`Connect to ${s.name}`} checked={s.on} onCheckedChange={(on) => void act.setOn(s.id, on)} />}
        />
      )}

      {failed && (
        <div className={cn("mb-5 flex flex-col items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/6 px-3 py-2.5 text-ui text-destructive", enter)}>
          {s.error}
          {/* A ghost retry lines its label up with the text above; a filled fix keeps its edge. */}
          <div className={cn(!s.fix && "-ml-2.5")}>
            <FixAction server={s} fix={s.fix} />
          </div>
        </div>
      )}

      <Section title="Connection">
        <Fact label={s.ssh ? "Login" : "Address"}>
          <Mono>{addressOf(s)}</Mono>
        </Fact>
        {wakeOpen ? (
          <div className="py-1">
            <WakeEditor serverId={s.id} initial={s.wake} onDone={() => setWakeOpen(false)} />
          </div>
        ) : (
          <Fact
            label="Wake command"
            action={
              <Button variant="ghost" size="xs" onClick={() => setWakeOpen(true)}>
                {s.wake ? "Edit" : "Add"}
              </Button>
            }
          >
            {s.wake ? <Mono>{s.wake}</Mono> : <span className="text-muted-foreground">None</span>}
          </Fact>
        )}
      </Section>

      <Section title="Release">
        <Fact
          label="Channel"
          action={
            <Segmented
              label="Release channel"
              value={s.beta ? "beta" : "stable"}
              onPick={(v) => act.setBeta(s.id, v === "beta")}
              options={[
                { value: "stable", label: "Stable" },
                { value: "beta", label: "Beta" },
              ]}
            />
          }
        >
          <span className="text-muted-foreground">{s.release ? `Runs v${s.release}` : "Not known yet"}</span>
        </Fact>
        {s.status === "connected" && (
          <div
            className={cn(
              "mt-1 flex min-h-11 items-center gap-2 rounded-lg px-3 py-1.5 text-ui",
              s.latest || s.restarting ? "bg-accent-update/8" : "bg-surface-well/50",
            )}
          >
            <span className="min-w-0 flex-1">
              {s.restarting
                ? "Updated. Restarts once its agents finish."
                : s.latest
                  ? `v${s.latest} is out.`
                  : checking === "current"
                    ? "Up to date."
                    : <span className="text-muted-foreground">Checked hourly.</span>}
            </span>
            {s.latest || s.restarting ? (
              <UpdateActions server={s} />
            ) : (
              <Button
                variant="ghost"
                size="sm"
                disabled={checking === "busy"}
                onClick={() => {
                  setChecking("busy");
                  void act.check(s.id).then((latest) => setChecking(latest ? null : "current"));
                }}
              >
                {checking === "busy" && <Spinner className="size-3.5" />}
                Check now
              </Button>
            )}
          </div>
        )}
      </Section>

      <div className="flex items-center gap-2 border-t border-border/60 pt-4">
        <span className="min-w-0 flex-1 text-ui text-muted-foreground">Its agents keep running there.</span>
        {removing ? (
          <CancelOrConfirm
            verb="Remove"
            autoFocus
            onCancel={() => setRemoving(false)}
            onConfirm={() => {
              act.remove(s.id);
              onRemoved();
            }}
          />
        ) : (
          <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setRemoving(true)}>
            Remove server
          </Button>
        )}
      </div>
    </>
  );
}
