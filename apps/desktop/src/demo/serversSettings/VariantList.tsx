import { useState, type FormEvent, type ReactNode } from "react";
import { CheckOutline18, ChevronDownOutline12, PlusOutline18 } from "@/components/icons/nucleo";
import Segmented from "@/components/Segmented";
import { CancelOrConfirm } from "@/components/settings/InRowConfirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Spinner from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { WAKE_PLACEHOLDER } from "@/lib/wake";
import type { ServerInfo } from "@/types/events";
import { Dot, FixAction, pageLog, RemoteStrip, SURFACE, toneText, UpdateActions, useEnter } from "./parts";
import { act, addressOf, statusOf, useWorld } from "./world";

/// B: one inset list per group, a row per machine, and every setting a row
/// owns drawn open under it on click — nothing behind a ⋯. Closed, a row is
/// one line: name, address, status, switch.
export default function VariantList() {
  const { servers, remote } = useWorld();
  const enter = useEnter();
  const [open, setOpen] = useState<string | null>(servers.find((s) => s.latest)?.id ?? null);
  const toggle = (id: string) => setOpen((was) => (was === id ? null : id));

  return (
    <div className="flex flex-col gap-7">
      <Group title="This Mac">
        <Item
          open={open === "local"}
          onToggle={() => toggle("local")}
          tone="ok"
          name="Background server"
          detail="Runs your sessions, with Carbon open or closed"
          plainDetail
          status={remote.on ? (remote.address ? "Remote access on" : "Starting remote access…") : "Local only"}
        >
          <Setting
            label="Remote access"
            description="Other Macs and your iPhone reach this Mac's sessions while it is awake."
            control={<Switch aria-label="Remote access" checked={remote.on} onCheckedChange={(on) => void act.setRemote(on)} />}
          />
          {remote.on && (remote.address ? <RemoteStrip remote={remote} className={enter} /> : <Starting />)}
        </Item>
      </Group>

      <Group
        title="Remote servers"
        action={
          <Button variant="ghost" size="sm" onClick={() => pageLog("Add server opens the existing dialog.")}>
            <PlusOutline18 data-icon="inline-start" className="size-3.5" />
            Add server
          </Button>
        }
      >
        {servers.length === 0 && (
          <p className="px-3.5 py-4 text-ui text-muted-foreground">
            None yet. Add a machine you can SSH into, or a Mac with remote access on.
          </p>
        )}
        {servers.map((s) => (
          <ServerItem key={s.id} server={s} open={open === s.id} onToggle={() => toggle(s.id)} />
        ))}
      </Group>
    </div>
  );
}

function Group({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex h-7 items-center justify-between">
        <h2 className="text-ui font-medium">{title}</h2>
        {action}
      </div>
      {/* The edge is a shadow ring; the lines between rows stay borders, since they divide. */}
      <div className={cn("divide-y divide-border/60 overflow-hidden rounded-xl", SURFACE)}>{children}</div>
    </section>
  );
}

function Item({
  open,
  onToggle,
  tone,
  name,
  detail,
  plainDetail = false,
  status,
  statusTone,
  badge,
  control,
  below,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  tone: ReturnType<typeof statusOf>["tone"];
  name: string;
  detail: string;
  /// A sentence rather than an address, so not in mono.
  plainDetail?: boolean;
  status: string;
  statusTone?: ReturnType<typeof statusOf>["tone"];
  badge?: ReactNode;
  control?: ReactNode;
  /// Drawn under the row whether or not it is open: a failure waits for nobody.
  below?: ReactNode;
  children: ReactNode;
}) {
  const enter = useEnter();
  return (
    <div>
      <div className="flex min-h-12 items-center gap-3 pr-3.5">
        {/* The whole left of the row opens it; the switch stays its own target. */}
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 self-stretch py-2 pl-3.5 text-left outline-none focus-visible:bg-sidebar-accent/60"
        >
          {/* Rotation only, at hover speed: rows are opened often, and the
              open panel below is what says the row is open. */}
          <ChevronDownOutline12
            className={cn("size-3 shrink-0 text-muted-foreground transition-[rotate] duration-150 ease-out", !open && "-rotate-90")}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            {/* The dot rides the name's line, not the middle of two: it is the name's status. */}
            <span className="flex items-center gap-2">
              <Dot tone={tone} />
              <span className="truncate text-ui font-medium">{name}</span>
              {badge}
            </span>
            <span className={cn("truncate pl-3.5 text-muted-foreground", plainDetail ? "text-ui" : "font-mono text-code")}>{detail}</span>
          </span>
          <span className={cn("shrink-0 text-ui", statusTone ? toneText(statusTone) : "text-muted-foreground")}>{status}</span>
        </button>
        {control}
      </div>
      {below && <div className={cn("flex flex-wrap items-center gap-2 pr-3.5 pb-3 pl-[3.25rem] text-ui text-destructive", enter)}>{below}</div>}
      {open && (
        <div className={cn("flex flex-col gap-4 border-t border-border/60 bg-surface-well/40 py-3.5 pr-3.5 pl-[3.25rem]", enter)}>{children}</div>
      )}
    </div>
  );
}

function ServerItem({ server: s, open, onToggle }: { server: ServerInfo; open: boolean; onToggle: () => void }) {
  const status = statusOf(s);
  const [removing, setRemoving] = useState(false);
  const [checking, setChecking] = useState<"busy" | "current" | null>(null);
  const failed = s.on && s.status === "disconnected" && s.error;

  return (
    <Item
      open={open}
      onToggle={onToggle}
      tone={status.tone}
      name={s.name}
      detail={addressOf(s)}
      status={status.label}
      statusTone={status.tone}
      badge={
        <>
          {s.beta && <Pill>Beta</Pill>}
          {s.status === "connected" && s.latest && <Pill tone="update">Update</Pill>}
        </>
      }
      control={<Switch aria-label={`Connect to ${s.name}`} checked={s.on} onCheckedChange={(on) => void act.setOn(s.id, on)} />}
      below={
        failed && (
          <>
            <span className="min-w-0 flex-1">{s.error}</span>
            <FixAction server={s} fix={s.fix} />
          </>
        )
      }
    >
      <Setting label="Name" description="Drawn after its projects' names in the sidebar." stacked>
        <InlineText key={`name-${s.name}`} initial={s.named ? s.name : ""} placeholder={addressOf(s)} onSave={(v) => act.rename(s.id, v)} ariaLabel="Name" />
      </Setting>
      <Setting
        label="Wake command"
        description="Run on this Mac when a session needs the server and it's asleep. Leave empty if it never sleeps."
        stacked
      >
        <InlineText key={`wake-${s.wake}`} initial={s.wake ?? ""} placeholder={WAKE_PLACEHOLDER} onSave={(v) => act.setWake(s.id, v)} mono ariaLabel="Wake command" />
      </Setting>
      <Setting
        label="Release channel"
        description={s.release ? `Runs v${s.release}. Beta gets new releases first.` : "Beta gets new releases first."}
        control={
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
      />
      {s.status === "connected" && (
        <Setting
          label="Updates"
          description={
            s.restarting
              ? "Updated. It restarts once its agents finish."
              : s.latest
                ? `v${s.latest} is out.`
                : checking === "current"
                  ? "Up to date."
                  : "Carbon checks every hour."
          }
          control={
            s.restarting || s.latest ? (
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
                {checking === "busy" ? <Spinner className="size-3.5" /> : null}
                Check now
              </Button>
            )
          }
        />
      )}
      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="text-ui text-muted-foreground">Its agents keep running there after you remove it.</span>
        {removing ? (
          <CancelOrConfirm verb="Remove" autoFocus onCancel={() => setRemoving(false)} onConfirm={() => act.remove(s.id)} />
        ) : (
          <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setRemoving(true)}>
            Remove server
          </Button>
        )}
      </div>
    </Item>
  );
}

function Setting({
  label,
  description,
  control,
  stacked = false,
  children,
}: {
  label: string;
  description: ReactNode;
  control?: ReactNode;
  stacked?: boolean;
  children?: ReactNode;
}) {
  const text = (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="text-ui font-medium">{label}</span>
      <span className="text-ui text-muted-foreground">{description}</span>
    </div>
  );
  if (stacked) {
    return (
      <div className="flex flex-col gap-2">
        {text}
        {children}
      </div>
    );
  }
  return (
    <div className="flex items-center gap-4">
      {text}
      {control}
    </div>
  );
}

/// A field that saves on Enter or a click on its check, and says so by the
/// check turning up only once the text differs.
function InlineText({
  initial,
  placeholder,
  onSave,
  mono = false,
  ariaLabel,
}: {
  initial: string;
  placeholder: string;
  onSave: (value: string) => void;
  mono?: boolean;
  ariaLabel: string;
}) {
  const [text, setText] = useState(initial);
  const dirty = text !== initial;
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (dirty) onSave(text);
  };
  return (
    <form onSubmit={save} className="flex gap-1.5">
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setText(initial)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        spellCheck={false}
        className={cn(mono && "font-mono text-code")}
      />
      {dirty && (
        <Button type="submit" variant="secondary" size="sm" className="h-8">
          <CheckOutline18 data-icon="inline-start" className="size-3.5" />
          Save
        </Button>
      )}
    </form>
  );
}

function Pill({ children, tone }: { children: ReactNode; tone?: "update" }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-md px-1.5 py-px text-xs font-medium",
        tone === "update" ? "bg-accent-update/15 text-accent-update" : "bg-surface-well text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

function Starting() {
  return (
    <span className="inline-flex items-center gap-1.5 text-ui text-muted-foreground">
      <Spinner className="size-3" />
      Starting remote access. The first time takes about 30 seconds.
    </span>
  );
}
