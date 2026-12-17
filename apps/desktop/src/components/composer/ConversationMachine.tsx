import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, ChevronUp, Cloud, Server, Laptop, Link2, MonitorSmartphone } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { serverName, useLocalServer, useServers } from "@/lib/servers";
import { invoke, LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import MachineUsage from "./MachineUsage";

export type MachineChoice = {
  name: string;
  detail?: string;
  local?: boolean;
  disabled?: boolean;
  select: (name: string) => void;
};

export type MachineMenu = {
  choices: MachineChoice[];
  link?: () => void;
  settings?: () => void;
  progress?: string;
  blocked?: string;
};

const menuWidth = 288;
const deviceWidth = 256;
const padding = 10;
const row = "rounded-lg! [&+&]:mt-0.5 min-h-7 gap-2 px-2 text-ui [&_svg]:size-3.5 [&_svg]:text-muted-foreground";

function Destinations({ menu, localName }: { menu: MachineMenu; localName: string }) {
  const manage = !menu.choices.some(choice => !choice.disabled) && menu.settings;
  return <>
    {menu.choices.map(choice => {
      const Device = choice.local ? Laptop : choice.name === "Cloud" ? Cloud : Server;
      const name = choice.local && localName ? localName : choice.name;
      return <DropdownMenuItem key={choice.name} className={row} disabled={choice.disabled} onSelect={() => choice.select(name)}>
        <Device />
        <span className="min-w-0">
          <span className="block truncate">{name}</span>
          {choice.detail && <span className="block truncate text-xs text-muted-foreground">{choice.detail}</span>}
        </span>
      </DropdownMenuItem>;
    })}
    {!menu.choices.length && <DropdownMenuLabel>Link this project on another machine to continue.</DropdownMenuLabel>}
    {!!menu.choices.length && (menu.link || manage) && <DropdownMenuSeparator />}
    {menu.link && <DropdownMenuItem className={row} onSelect={menu.link}><Link2 />Link another machine</DropdownMenuItem>}
    {manage && <DropdownMenuItem className={row} onSelect={manage}><MonitorSmartphone />Manage machines</DropdownMenuItem>}
  </>;
}

export function MoveProgress({ name }: { name: string }) {
  return (
    <div role="status" className="mb-3 flex items-center gap-3 text-ui text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      <MonitorSmartphone className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">Moving to <span className="font-medium text-foreground">{name}</span></span>
    </div>
  );
}

export default function ConversationMachine({ server, menu }: { server: string; menu?: MachineMenu }) {
  const local = useLocalServer();
  const remotes = useServers();
  const machine = server === LOCAL ? local : remotes.find(s => s.id === server);
  const [localName, setLocalName] = useState("");
  const cloud = server.startsWith("cloud-");
  const Icon = server === LOCAL ? Laptop : cloud ? Cloud : Server;
  const name = cloud ? "Cloud" : server === LOCAL && localName ? localName : serverName(server);
  const label = [name, machine?.status].filter(Boolean).join(" · ");
  const status = menu?.progress ?? (machine?.status === "waking" ? "Waking" : machine?.status === "connecting" ? "Connecting" : null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [inline, setInline] = useState(false);
  const showLocal = (server === LOCAL && !!menu) || (open && !!menu?.choices.some(choice => choice.local));
  useEffect(() => {
    if (!showLocal || localName || local?.status !== "connected") return;
    let active = true;
    async function loadName() {
      const value = await invoke<string>("local_machine_name", {}, LOCAL);
      if (active && value && value !== "Carbon server") setLocalName(value);
    }
    void loadName().catch(() => {});
    return () => { active = false; };
  }, [showLocal, localName, local?.status]);
  useLayoutEffect(() => {
    if (!open) return;
    function measure() {
      const x = trigger.current?.getBoundingClientRect().left ?? 0;
      const left = Math.max(padding, Math.min(x, window.innerWidth - menuWidth - padding));
      setInline(Math.max(left, window.innerWidth - left - menuWidth) < deviceWidth + padding);
    }
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);
  const connected = machine?.status === "connected";
  const dot = machine?.status && <span className={cn("size-1.5 shrink-0 rounded-full", connected ? "bg-accent-add" : "bg-muted-foreground")} />;
  const action = server === LOCAL ? "Continue on another machine" : "Move to a device";
  const destinations = menu && <Destinations menu={menu} localName={localName} />;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button ref={trigger} type="button" variant="ghost" size="sm" aria-label={label}
              className="conversation-machine min-w-0 max-w-52 gap-1.5 px-1.5 text-ui text-muted-foreground aria-expanded:bg-muted aria-expanded:text-foreground">
              <Icon className="size-3.5" />
              <span className="truncate">{status ?? name}</span>
              {dot}<ChevronUp className="size-3! opacity-60" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        {!open && <TooltipContent>{label}</TooltipContent>}
      </Tooltip>
      <DropdownMenuContent side="top" sideOffset={6} collisionPadding={padding} aria-label="Machine"
        style={{ width: menuWidth }} className="p-0 text-ui shadow-lg">
        <div className="flex items-center gap-1.5 px-3 py-2">
          <span className="mr-auto truncate font-medium">{name}</span>
          {dot}<span className="text-muted-foreground">{status ?? (connected ? "Awake" : machine ? "Offline" : null)}</span>
        </div>
        {connected && server !== LOCAL && <MachineUsage key={server} server={server} />}
        {menu && <div className="border-t p-1">
          {menu.blocked || menu.progress ? <p className="px-2 py-1 text-muted-foreground">{menu.blocked || menu.progress}</p>
            : inline ? <>
              <DropdownMenuLabel>{action}</DropdownMenuLabel>
              {destinations}
            </> : <DropdownMenuSub>
              <DropdownMenuSubTrigger className={row} trailingIcon={<ChevronRight className="ml-auto size-3! opacity-60" />}>
                <MonitorSmartphone />{action}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent align="end" alignOffset={-4} sideOffset={1} collisionPadding={padding}
                style={{ width: deviceWidth }} aria-label={action}>
                {destinations}
              </DropdownMenuSubContent>
            </DropdownMenuSub>}
        </div>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
