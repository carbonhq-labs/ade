import type { ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
export { Mark } from "@/components/automations/TriggerMark";

export function IconButton({ label, children, onClick }: { label: string; children: ReactNode; onClick: () => void }) {
  return <Tooltip><TooltipTrigger asChild>
    <Button type="button" size="icon-sm" variant="ghost" className="shrink-0 rounded-full text-muted-foreground" aria-label={label} onClick={onClick}>{children}</Button>
  </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
}

export function Pick<T extends string>({ label, options, selected, onPick, renderIcon, children, compact, end }: {
  label: string; options: readonly T[]; selected?: string; onPick: (value: T) => void;
  renderIcon?: (value: T) => ReactNode;
  children?: ReactNode; compact?: boolean; end?: boolean;
}) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button type="button" aria-label={label + (selected ? ", " + selected : "")} className={compact ? "auto-value" : "auto-pill"}>
        {children ?? selected}{!compact && <ChevronDown className="size-3! text-muted-foreground" />}
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align={end ? "end" : "start"} className="workspace-menu min-w-44">
      <DropdownMenuLabel className="text-xs text-muted-foreground">{label}</DropdownMenuLabel>
      {options.map(option => <DropdownMenuItem key={option} onSelect={() => onPick(option)}>
        {renderIcon && <span aria-hidden>{renderIcon(option)}</span>}{option}{option === selected && <Check className="ml-auto" />}
      </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}
