import { useState, type ReactNode } from "react";
import { DotsOutline18, LaptopOutline18, PlusOutline18, ServerOutline18 } from "@/components/icons/nucleo";
import { CancelOrConfirm } from "@/components/settings/InRowConfirm";
import { SpaceNameField } from "@/components/settings/SpacesSettings";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import Spinner from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { ServerInfo } from "@/types/events";
import { Dot, FixAction, pageLog, releaseOf, RemoteStrip, SURFACE, toneText, UpdateActions, useEnter, WakeEditor } from "./parts";
import { act, addressOf, statusOf, useWorld } from "./world";

/// A: one card per machine. This Mac on top with remote access as a switch
/// inside it, then the remote servers under a heading of their own. Status is
/// a word under the name, never only a dot; trouble and updates draw as a
/// band inside the card that owns them.
export default function VariantCards() {
  const { servers, remote } = useWorld();
  const enter = useEnter();
  return (
    <div className="flex flex-col gap-7">
      <Card>
        <Header
          icon={<LaptopOutline18 className="size-4" />}
          tone="ok"
          name="This Mac"
          status="Runs your sessions, with Carbon open or closed"
        />
        <div className="flex flex-col gap-2.5 border-t border-border/60 px-3.5 py-3">
          <div className="flex items-center gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-ui font-medium">Remote access</span>
              <span className="text-ui text-muted-foreground">
                {remote.on && !remote.address ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Spinner className="size-3" />
                    Starting. The first time takes about 30 seconds.
                  </span>
                ) : (
                  "Lets your other Macs and your iPhone reach this Mac's sessions while it is awake."
                )}
              </span>
            </div>
            <Switch aria-label="Remote access" checked={remote.on} onCheckedChange={(on) => void act.setRemote(on)} />
          </div>
          {remote.on && remote.address && <RemoteStrip remote={remote} className={enter} />}
        </div>
      </Card>

      <section className="flex flex-col gap-3">
        <div className="flex h-7 items-center">
          <h2 className="text-ui font-medium">Remote servers</h2>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => pageLog("Add server opens the existing dialog.")}>
            <PlusOutline18 data-icon="inline-start" className="size-3.5" />
            Add server
          </Button>
        </div>
        {servers.length === 0 ? (
          <div className="flex flex-col items-center gap-1 rounded-xl border border-dashed border-border px-6 py-8 text-center">
            <span className="text-ui font-medium">No remote servers yet</span>
            <span className="max-w-80 text-ui text-muted-foreground">
              Add a machine you can SSH into, or another Mac with remote access on, and run sessions there.
            </span>
          </div>
        ) : (
          servers.map((s) => <ServerCard key={s.id} server={s} />)
        )}
      </section>
    </div>
  );
}

function Card({ children, dim = false }: { children: ReactNode; dim?: boolean }) {
  return (
    // Off, the card keeps its ring and drops its fill: still there, not in play.
    <div className={cn("overflow-hidden rounded-xl", SURFACE, dim && "bg-transparent")}>
      {children}
    </div>
  );
}

function Header({
  icon,
  tone,
  name,
  status,
  statusClass,
  trailing,
}: {
  icon: ReactNode;
  tone: ReturnType<typeof statusOf>["tone"];
  name: ReactNode;
  status: ReactNode;
  statusClass?: string;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 px-3.5 py-3">
      <span className="relative flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-well text-muted-foreground">
        {icon}
        <Dot tone={tone} className="absolute -right-0.5 -bottom-0.5 size-2 ring-2 ring-card" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-ui font-medium">{name}</span>
        <span className={cn("truncate text-ui text-muted-foreground", statusClass)}>{status}</span>
      </div>
      {trailing}
    </div>
  );
}

function ServerCard({ server: s }: { server: ServerInfo }) {
  const status = statusOf(s);
  const enter = useEnter();
  const [renaming, setRenaming] = useState(false);
  const [wakeOpen, setWakeOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const problem = s.on && s.status === "disconnected" && s.error;

  const check = () => {
    setSaid("Checking for updates…");
    void act.check(s.id).then((latest) => {
      setSaid(latest ? null : "Up to date.");
      if (!latest) setTimeout(() => setSaid(null), 3000);
    });
  };

  return (
    <Card dim={!s.on}>
      {renaming ? (
        <div className="px-3.5 py-3">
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
        <Header
          icon={<ServerOutline18 className="size-4" />}
          tone={status.tone}
          name={s.name}
          status={
            <>
              <span className={toneText(status.tone)}>{status.label}</span>
              {s.on && s.status === "connected" && ` · ${releaseOf(s)}`}
            </>
          }
          trailing={
            removing ? (
              <CancelOrConfirm verb="Remove" autoFocus onCancel={() => setRemoving(false)} onConfirm={() => act.remove(s.id)} />
            ) : (
              <div className="flex items-center gap-1.5">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={`${s.name} options`}>
                      <DotsOutline18 className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-40">
                    <DropdownMenuItem onSelect={() => setRenaming(true)}>Rename</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setWakeOpen(true)}>{s.wake ? "Edit wake command" : "Add wake command"}</DropdownMenuItem>
                    {s.status === "connected" && <DropdownMenuItem onSelect={check}>Check for updates</DropdownMenuItem>}
                    <DropdownMenuItem onSelect={() => act.setBeta(s.id, !s.beta)}>{s.beta ? "Leave beta" : "Join beta"}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(true)}>Remove</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Switch aria-label={`Connect to ${s.name}`} checked={s.on} onCheckedChange={(on) => void act.setOn(s.id, on)} />
              </div>
            )
          }
        />
      )}

      {problem && (
        <Band tone="bad" className={enter}>
          <span className="min-w-0 flex-1">{s.error}</span>
          <FixAction server={s} fix={s.fix} />
        </Band>
      )}
      {(said || (s.status === "connected" && (s.latest || s.restarting))) && (
        <Band tone="update" className={enter}>
          <span className="min-w-0 flex-1">
            {said ?? (s.restarting ? "Updated. Restarts once its agents finish." : `v${s.latest} is out on the ${s.beta ? "beta" : "stable"} channel.`)}
          </span>
          {!said && <UpdateActions server={s} />}
        </Band>
      )}

      <div className="flex flex-col gap-1 border-t border-border/60 px-3.5 py-2.5 text-ui">
        <Line label="Address">
          <code className="truncate font-mono text-code text-foreground">{addressOf(s)}</code>
        </Line>
        {wakeOpen ? (
          <div className="py-1">
            <WakeEditor serverId={s.id} initial={s.wake} onDone={() => setWakeOpen(false)} />
          </div>
        ) : (
          <Line
            label="Wakes with"
            action={
              <Button variant="ghost" size="xs" onClick={() => setWakeOpen(true)}>
                {s.wake ? "Edit" : "Add"}
              </Button>
            }
          >
            {s.wake ? (
              <code className="truncate font-mono text-code text-foreground">{s.wake}</code>
            ) : (
              <span className="text-muted-foreground">Nothing. Start it yourself when it's asleep.</span>
            )}
          </Line>
        )}
      </div>
    </Card>
  );
}

function Line({ label, children, action }: { label: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center gap-3">
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

/// A strip across the card for what wants the reader: red for a failure,
/// the update colour for an offer.
function Band({ tone, className, children }: { tone: "bad" | "update"; className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "flex min-h-11 items-center gap-2 border-t px-3.5 py-2 text-ui",
        className,
        tone === "bad" ? "border-destructive/20 bg-destructive/6 text-destructive" : "border-accent-update/20 bg-accent-update/8 text-foreground",
      )}
    >
      {children}
    </div>
  );
}
