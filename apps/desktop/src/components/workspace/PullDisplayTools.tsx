import type { ReactNode } from "react";
import { Check, ChevronsDownUp, ChevronsUpDown, CornerDownLeft, PanelsTopLeft, SlidersVertical, SwatchBook } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem as Item, DropdownMenuTrigger,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toggleReview, type Display } from "./pullDisplayState";

export function PullSub({ label, value, icon, children }: {
  label: string; value?: string; icon: ReactNode; children: ReactNode;
}) {
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger>{icon}{label}<span className="ml-auto text-muted-foreground">{value}</span></DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="pull-menu min-w-40">{children}</DropdownMenuSubContent>
  </DropdownMenuSub>;
}

export function Tool({ label, selected, onClick, children }: {
  label: string; selected?: boolean; onClick: () => void; children: ReactNode;
}) {
  return <Tooltip>
    <TooltipTrigger asChild><button className="pull-icon" aria-label={label} aria-pressed={selected} onClick={onClick}>{children}</button></TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>;
}

export function toggle(set: Set<string>, path: string) {
  if (set.has(path)) set.delete(path);
  else set.add(path);
}

export function DisplayTools({ files, display: d, refresh }: {
  files: { path: string }[]; display: Display; refresh: () => void;
}) {
  const expand = d.collapsed.size > 0;
  const pick = (key: "split" | "blue", choices: string[]) => choices.map((text, i) =>
    <Item key={text} onSelect={() => { d[key] = !!i; refresh(); }}>
      {text}{d[key] === !!i && <Check className="ml-auto" />}
    </Item>);
  return <>
    <Tool label={expand ? "Expand all" : "Collapse all"} onClick={() => {
      d.collapsed = new Set(expand ? [] : files.map(f => f.path));
      refresh();
    }}>{expand ? <ChevronsUpDown /> : <ChevronsDownUp />}</Tool>
    <DropdownMenu>
      <DropdownMenuTrigger className="pull-icon" aria-label="Display settings"><SlidersVertical /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="pull-menu w-56">
        <PullSub label="Layout" icon={<PanelsTopLeft />} value={d.split ? "Split" : "Unified"}>
          {pick("split", ["Unified", "Split"])}
        </PullSub>
        <PullSub label="Colors" icon={<SwatchBook />} value={d.blue ? "Blue/orange" : "Red/green"}>
          {pick("blue", ["Red/green", "Blue/orange"])}
        </PullSub>
        <Item onSelect={() => { d.wrap = !d.wrap; refresh(); }}><CornerDownLeft />Wrap lines{d.wrap && <Check className="ml-auto" />}</Item>
      </DropdownMenuContent>
    </DropdownMenu>
  </>;
}

export function Reviewed({ display, refresh, path, section = false }: {
  display: Display; refresh: () => void; path: string; section?: boolean;
}) {
  const checked = (section ? display.sections : display.reviewed).has(path);
  return <label className="change-reviewed">
    <input type="checkbox" aria-label={"Reviewed " + (section ? "section " : "") + path} checked={checked}
      onChange={() => { toggleReview(display, path, section); refresh(); }} />
    <span>Reviewed</span>
  </label>;
}
