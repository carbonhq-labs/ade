import { useEffect, useEffectEvent, useContext, useState, type ReactNode } from "react";
import { Ellipsis, Plus, Search, SquarePen } from "lucide-react";
import { WorkspaceData } from "./data";
import { ThreadActivity } from "./ThreadActivity";
import AgentIcon from "@/components/AgentIcon";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import { atomPreview, type Atom } from "@/components/atoms/types";
import LogoOrb from "@/components/LogoOrb";
import { HoverCard } from "radix-ui";
import { useWarmHoverCard } from "@/hooks/useWarmHoverCard";
import { useWorkspacePreview, type PreviewHeroProps } from "@/components/WorkspacePreview";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSessionDerived } from "@/lib/sessionStore";
import { relativeTime } from "@/lib/format";



function Logo({ avatar, size }: { avatar: string; size: number }) {
  return avatar === "carbon" ? <LogoOrb state="idle" size={size} /> :
    <img alt="" className="rounded-[22%]" width={size} height={size} src={avatar} />;
}

export function WorkspaceLogo({ size }: { size: number }) {
  return <Logo avatar="carbon" size={size} />;
}

function Action({ label, icon, onClick }: { label: string; icon: ReactNode; onClick: () => void }) {
  return <Tooltip><TooltipTrigger asChild>
    <Button variant="ghost" size="icon-xs" aria-label={label} className="text-muted-foreground" onClick={onClick}>{icon}</Button>
  </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
}

function AtomRow({ atom, selected, onSelect }: Pick<PreviewHeroProps, "selected" | "onSelect"> & { atom: Atom }) {
  const preview = useSessionDerived(atom.sessionId, atomPreview);
  const last = useSessionDerived(atom.sessionId, events => events.at(-1)?.ts);
  const workspace = useContext(WorkspaceData);
  const item = workspace?.items.find(t => t.sessionId === atom.sessionId);
  const loadedStatus = useSessionDerived(atom.sessionId, (_, session) => session?.status);
  const active = (workspace?.status[atom.sessionId] ?? loadedStatus ?? item?.status) === "in_progress";
  const age = relativeTime(last ?? item?.modified ?? atom.created);
  const listed = !!item;
  const warm = useEffectEvent(() => workspace?.prefetch(atom.sessionId));
  useEffect(() => {
    if (listed) warm();
  }, [atom.sessionId, listed]);
  const card = useWarmHoverCard();
  const ui = useWorkspacePreview();
  return <HoverCard.Root open={card.open} onOpenChange={card.onOpenChange} openDelay={0} closeDelay={100}>
    <HoverCard.Trigger asChild onFocus={e => e.preventDefault()} onPointerLeave={card.onTriggerLeave}
      onPointerDown={() => card.onOpenChange(false)}>
      <button aria-current={selected === atom.sessionId} className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-sidebar-accent/50 aria-current:bg-sidebar-accent"
        onClick={() => onSelect(atom.sessionId)}>
        <span className="relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-[5px]">
          <AtomAvatar look={atom.look} size={32} presence={active ? "working" : "idle"} />
          <span className="absolute right-0 bottom-0 rounded-tl bg-background p-px"><AgentIcon harness={atom.harness} className="size-2.5" /></span>
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex items-center justify-between gap-2 text-sm leading-5 text-foreground/80">
            <span className="truncate">{atom.name}</span>
            {active ? <ThreadActivity sessionId={atom.sessionId} label="Working" /> : <span className="text-xs text-muted-foreground">{age}</span>}
          </span>
          <span className="thread-fade text-xs leading-4 text-muted-foreground">{(preview || atom.role || "Start a conversation").replace(/\[([^\]]+)\]\((?:thread|report):[^)]+\)/g, "$1")}</span>
        </span>
      </button>
    </HoverCard.Trigger>
    <HoverCard.Portal>
      <HoverCard.Content ref={card.cardRef} side="right" align="start" sideOffset={8} collisionPadding={12}
        className="z-50 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0">
        {ui && <ui.SessionPreview sessionId={atom.sessionId} />}
      </HoverCard.Content>
    </HoverCard.Portal>
  </HoverCard.Root>;
}

export function ThreadHero({ atoms, onNew, onSearch, onCreate, onManage, ...row }: PreviewHeroProps) {
  const [collapsed, setCollapsed] = useState(false);
  return <div className="thread-hero flex max-h-[45%] shrink-0 flex-col px-2">
    <div className="flex h-11 shrink-0 items-center gap-1 pr-0 pl-2">
      <div className="mr-auto"><WorkspaceLogo size={20} /></div>
      <Action label="Search" icon={<Search className="size-3.5" />} onClick={onSearch} />
      <Action label="New Task" icon={<SquarePen className="size-3.5" />} onClick={onNew} />
    </div>
    <div className="mt-3 mb-2 flex shrink-0 items-center gap-1 pl-2 text-ui">
      <h2 className="mr-auto"><button aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>Atoms</button></h2>
      <Action label="New Atom" icon={<Plus />} onClick={onCreate} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label="Atom options" className="text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={onCreate}><Plus />New Atom</DropdownMenuItem>
          {onManage && <DropdownMenuItem onSelect={onManage}>Manage Atoms</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => setCollapsed(!collapsed)}>{collapsed ? "Show Atoms" : "Hide Atoms"}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {!collapsed && <div className="min-h-0 overflow-auto">{atoms.map(atom => <AtomRow key={atom.id} atom={atom} {...row} />)}</div>}

  </div>;
}
