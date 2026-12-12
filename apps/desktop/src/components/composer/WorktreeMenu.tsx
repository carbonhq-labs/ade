import { Ellipsis, Split } from "lucide-react";
import { DropdownMenu as Menu } from "radix-ui";

import ShortcutKeys from "@/components/ShortcutKeys";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { BranchList } from "@/types/events";
import BranchSelector from "./BranchSelector";

export default function WorktreeMenu({
  useWorktree, onToggleWorktree, branches, branch, onSelectBranch, onOpenBranches, disabled,
}: {
  useWorktree: boolean;
  onToggleWorktree: () => void;
  branches: BranchList | null;
  branch: string | null;
  onSelectBranch: (branch: string) => void;
  onOpenBranches: () => void;
  disabled?: boolean;
}) {
  return (
    <DropdownMenu onOpenChange={(open) => open && onOpenBranches()}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Additional settings"
              disabled={disabled}
              className="rounded-full text-muted-foreground"
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">Additional settings</TooltipContent>
      </Tooltip>

      <DropdownMenuContent side="top" align="end" collisionPadding={8} className="w-64">
        <DropdownMenuLabel className="px-2 text-ui">Additional settings</DropdownMenuLabel>
        <Tooltip>
          <TooltipTrigger asChild>
            <Menu.CheckboxItem
              checked={useWorktree}
              onCheckedChange={onToggleWorktree}
              onSelect={(event) => event.preventDefault()}
              className="flex h-7 cursor-pointer items-center gap-2 rounded-md px-2 text-ui outline-hidden select-none focus:bg-accent focus:text-accent-foreground"
            >
              <Split className="size-4 rotate-90" strokeWidth={1.5} />
              New worktree
              <span
                aria-hidden
                className="ml-auto flex h-4 w-7 items-center rounded-full bg-muted-foreground/30 p-px motion-safe:transition-colors in-aria-checked:bg-foreground"
              >
                <span className="size-3.5 rounded-full bg-background motion-safe:transition-transform in-aria-checked:translate-x-3" />
              </span>
            </Menu.CheckboxItem>
          </TooltipTrigger>
          <TooltipContent side="left">Toggle worktree <ShortcutKeys ids={["worktree.toggle"]} /></TooltipContent>
        </Tooltip>
        {branches && (
          <BranchSelector branches={branches} useWorktree={useWorktree} value={branch} onSelect={onSelectBranch} />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
