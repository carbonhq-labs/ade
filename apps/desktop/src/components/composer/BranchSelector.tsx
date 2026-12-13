import { useRef, useState } from "react";
import { ChevronDown, ChevronRight, Search } from "lucide-react";

import GitBranchIcon from "@/components/icons/GitBranchIcon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import type { BranchList } from "@/types/events";

export default function BranchSelector({
  branches, useWorktree, value, onSelect, workspace,
}: {
  branches: BranchList;
  workspace?: { onOpen: () => void; disabled: boolean };
  useWorktree: boolean;
  value: string | null;
  onSelect: (branch: string) => void;
}) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { current, defaultBase, dirty } = branches;
  // Older servers only supply checkout names, which can include remote-only branches.
  const choices = useWorktree ? branches.worktreeBases ?? [current] : branches.branches;
  const selected = value ?? (useWorktree ? defaultBase ?? current ?? "HEAD" : current);
  const names = new Set([useWorktree ? defaultBase : null, current, ...choices].filter((name): name is string => !!name));
  if (useWorktree && selected) names.add(selected);
  const term = query.trim().toLowerCase();
  const matches = [...names].filter((name) => name.toLowerCase().includes(term));
  if (!branches.branches.length && !defaultBase) return null;

  const onOpenChange = (open: boolean) => {
    if (!open) return setQuery("");
    workspace?.onOpen();
    requestAnimationFrame(() => input.current?.focus());
  };
  const content = (
    <>
      <label className="mx-2 flex h-8 shrink-0 items-center gap-1.5 border-b border-border text-muted-foreground">
        <Search className="size-3.5" />
        <input
          ref={input}
          aria-label="Search branches"
          placeholder="Search branches"
          className="min-w-0 flex-1 bg-transparent text-ui text-foreground outline-none placeholder:text-muted-foreground"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Tab") return;
            if (!workspace && event.key === "ArrowLeft" && !event.currentTarget.selectionEnd) return;
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            if (!["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
            event.preventDefault();
            const items = list.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
            if (!items?.length) return;
            if (event.key === "Enter") items[0].click();
            else if (event.key === "ArrowDown") items[0].focus();
            else items[items.length - 1].focus();
          }}
        />
      </label>
      <div
        className="mt-1 max-h-52 overflow-y-auto"
        style={workspace ? undefined : { height: `${names.size * 1.75 + (!useWorktree && dirty ? 1.75 : 0)}rem` }}
        ref={list}
      >
        {!useWorktree && dirty > 0 && (
          <DropdownMenuLabel className="text-ui font-normal">
            {dirty} uncommitted {dirty === 1 ? "change" : "changes"}
          </DropdownMenuLabel>
        )}
        <DropdownMenuRadioGroup value={selected ?? ""} onValueChange={onSelect}>
          {matches.map((name) => (
            <DropdownMenuRadioItem key={name} value={name} className="h-7 cursor-pointer gap-2 px-2 pr-8 text-ui">
              <GitBranchIcon />
              <span className="truncate" title={name}>{name}</span>
              {workspace && useWorktree && name === defaultBase && <span className="ml-auto text-muted-foreground">Default</span>}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {!matches.length && <p className="px-2 py-1 text-ui text-muted-foreground">No branches found</p>}
      </div>
    </>
  );

  if (workspace) return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger type="button" disabled={workspace.disabled} className="destination-picker"
        aria-label={`${useWorktree ? "Worktree base" : "Switch branches"}, ${selected ?? "detached"}`}>
        <GitBranchIcon /><span className="truncate">{selected ?? "detached"}</span><ChevronDown />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" collisionPadding={8} className="flex w-[303px] flex-col pt-0">
        {content}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <DropdownMenuSub onOpenChange={onOpenChange}>
      <DropdownMenuSubTrigger
        className="h-7 cursor-pointer gap-2 px-2 text-ui"
        trailingIcon={<ChevronRight className="size-3.5 text-muted-foreground" />}
      >
        <GitBranchIcon />
        Branch
        <span className="ml-auto min-w-0 truncate text-muted-foreground" title={selected ?? undefined}>
          {selected ?? "detached"}{selected && selected === current && " (current)"}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        align="end"
        alignOffset={-4}
        sideOffset={10}
        collisionPadding={8}
        className="flex w-[260px] flex-col overflow-hidden"
      >
        {content}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
