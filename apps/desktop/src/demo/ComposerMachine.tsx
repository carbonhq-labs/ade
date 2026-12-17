import { useEffect, useState } from "react";
import { ChevronUp, Cloud, GitBranch, MonitorSmartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { SessionIndexItem } from "@/types/events";
import type { Team } from "./threadTeam";
import { cloudMachine, devices } from "./workspaceMachines";

const dot = <span className="size-1.5 shrink-0 rounded-full bg-accent-add" />;
const row = "min-h-7 gap-2 rounded-lg px-2 text-ui [&_svg]:size-3.5 [&_svg]:text-muted-foreground/70";

function Meter({ label, value, samples }: { label: string; value: string; samples: number[] }) {
  return <div>
    <div className="flex justify-between"><span>{label}</span><span className="text-foreground/65">{value}</span></div>
    <svg aria-hidden="true" className="block h-7 w-full opacity-75" viewBox="0 0 264 28" preserveAspectRatio="none">
      {samples.map((sample, x) => <rect key={x} x={x * 4} y={28 - Math.ceil(sample * 28)}
        width="2" height={Math.ceil(sample * 28)} fill="#4869f6" />)}
    </svg>
  </div>;
}

function CloudUsage({ cloning }: { cloning: boolean }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick(n => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const cpu = Array.from({ length: 66 }, (_, i) => {
    const t = tick + i - 65;
    return Math.round((cloning ? 33 : 12) + 5 * Math.sin(t) + 3 * Math.sin(t / 4));
  });
  return <>
    <div className="border-y border-foreground/10 px-3 py-2 text-xs text-muted-foreground">
      {cloning ? "Awake · setting up from snapshot" : "Awake · ready"}
    </div>
    <div className="grid gap-2 px-3 pt-2.5 pb-3.5 text-xs text-muted-foreground tabular-nums">
      <Meter label="CPU" value={cpu.at(-1) + "%"} samples={cpu.map(n => n / 100)} />
      <Meter label="Memory" value="0.4 of 15.6 GB" samples={Array(66).fill(0.4 / 15.6)} />
      <div>
        <div className="flex justify-between"><span>Disk</span><span className="text-foreground/65">14.7 of 64 GB</span></div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-foreground/10">
          <div className="h-full bg-[#4869f6]" style={{ width: 14.7 / 64 * 100 + "%" }} />
        </div>
      </div>
    </div>
  </>;
}

export default function ComposerMachine({ team, thread }: { team: Team; thread: SessionIndexItem }) {
  const [open, setOpen] = useState(false);
  const { sessionId, worktreeName } = thread;
  const target = team.moving.get(sessionId)?.target;
  const cloning = target === "cloud";
  const current = team.machine(sessionId);
  const { id, name, icon: Icon } = cloning ? cloudMachine : current;
  const cloud = id === "cloud";
  const label = cloning ? "Cloning repositories" : target ? "Moving…" : name;
  const detail = worktreeName ? "Worktree · " + worktreeName : "Current checkout";
  const status = cloud ? (cloning ? "cloning repositories" : "awake") : (worktreeName ? "worktree " + worktreeName : "current checkout");
  const tooltip = name + ", " + status;
  const blocked = !target && team.busy(thread);
  const cancel = <DropdownMenuItem className={row} onSelect={() => team.cancelMove(thread)}><X />Cancel handoff</DropdownMenuItem>;

  return <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="sm" aria-label={tooltip}
            className="conversation-machine h-6 min-w-0 shrink gap-1.5 px-2 text-ui text-foreground aria-expanded:bg-muted">
            <Icon className="size-3.5" />
            <span className="truncate" aria-live="polite">{label}</span>
            {dot}<ChevronUp className="size-3 text-muted-foreground/60" />
          </Button>
        </DropdownMenuTrigger>
      </TooltipTrigger>
      {!open && <TooltipContent side="top">{tooltip}</TooltipContent>}
    </Tooltip>
    <DropdownMenuContent side="top" align="start" collisionPadding={8} aria-label="Machine"
      className="w-72 rounded-xl p-0 text-ui shadow-lg">
      <div className="px-3 py-2 leading-4">
        <div className="flex items-center gap-1.5">
          <span className="mr-auto truncate">{cloud ? "Large" : name}</span>
          {dot}{cloud && <span className="text-muted-foreground">Awake</span>}
        </div>
        <div className="truncate text-xs text-muted-foreground">{cloud ? "4 vCPU · 16 GB · 64 GB disk" : detail}</div>
      </div>
      {cloud && <CloudUsage cloning={cloning} />}
      <div className="grid gap-0.5 border-t border-foreground/10 p-1">
        {target && !cloning ? cancel : <>
          {!cloud && <DropdownMenuItem className={row} disabled={blocked} onSelect={() => team.handoff(thread, "cloud")}>
            <Cloud />Move to cloud
          </DropdownMenuItem>}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className={row} disabled={blocked}>
              <MonitorSmartphone />{cloud ? "Move to a device" : "Move to another device"}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="grid w-60 gap-0.5 rounded-xl" align="end" collisionPadding={8}>
              {devices.filter(device => device.id !== id).map(device => {
                const server = team.servers.find(device.id);
                if (server && server.status !== "connected") {
                  const waking = server.status === "waking";
                  return <DropdownMenuItem key={device.id} className={row} disabled={waking}
                    aria-label={`${waking ? "Waking" : "Wake"} ${device.name}`} onSelect={event => {
                      event.preventDefault();
                      team.servers.wake(device.id);
                    }}>
                    <device.icon />
                    <span className="min-w-0 flex-1">{device.name}
                      <span className="block text-xs text-muted-foreground">{waking ? "Connecting…" : "Asleep"}</span>
                    </span>
                    <span className="rounded-full border bg-card px-2.5 py-1 text-xs">{waking ? "Waking…" : "Wake"}</span>
                  </DropdownMenuItem>;
                }
                const back = cloning && device.id === current.id;
                return <DropdownMenuItem key={device.id} className={row} onSelect={() => {
                  if (cloning) team.cancelMove(thread);
                  if (!back) team.handoff(thread, device.id);
                }}>
                  <device.icon />
                  <span className="min-w-0 flex-1">{device.name}
                    <span className="block truncate text-xs text-muted-foreground">{back ? "Cancel handoff" : detail}</span>
                  </span>
                  {dot}
                </DropdownMenuItem>;
              })}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {!cloud && <DropdownMenuItem className={row} disabled={blocked} onSelect={() => team.handoff(thread, worktreeName ? "checkout" : "worktree")}>
            <GitBranch />{worktreeName ? "Move to current checkout" : "Move to a new worktree"}
          </DropdownMenuItem>}
        </>}
        {blocked && <p className="px-2 py-1 text-xs text-muted-foreground">Stop the turn before moving.</p>}
      </div>
    </DropdownMenuContent>
  </DropdownMenu>;
}
