import { useState, type ReactNode } from "react";
import { Check, ChevronRight, Folder, FolderPlus, Pin, Plus, Puzzle, SlidersVertical, Tag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuItem as Item, DropdownMenuSeparator as Divider } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { readLocalStorage } from "@/hooks/useLocalStorage";
import { organization, THREAD_FOLDERS_KEY, type TaskOptions } from "@/lib/taskOptions";
import type { BranchList } from "@/types/events";
import "./workspace.css";

const menu = "workspace-menu task-menu w-80 animate-none!";
const toggle = (list: string[] = [], name: string) => list.includes(name) ? list.filter(n => n !== name) : [...list, name];
const count = (list: string[]) => list.length > 1 ? String(list.length) : list[0];
function Sub({ icon, title, value, children }: { icon: ReactNode; title: string; value?: string; children: ReactNode }) {
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger trailingIcon={<ChevronRight className="size-3! text-muted-foreground" />}>
      {icon}{title}<span className="ml-auto max-w-36 truncate text-muted-foreground">{value}</span>
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent className={menu} collisionPadding={8} sideOffset={1}>{children}</DropdownMenuSubContent>
  </DropdownMenuSub>;
}

type Change = (changes: Partial<TaskOptions>) => void;
function Labels({ kind, options, change }: { kind: "folders" | "tags"; options: TaskOptions; change: Change }) {
  const [query, setQuery] = useState("");
  const name = query.trim();
  const folders = kind === "folders";
  const personal = Object.values(organization()).flatMap(item => item[kind]);
  if (folders) personal.push(...readLocalStorage<string[]>(THREAD_FOLDERS_KEY, []));
  const selected = folders ? [...options.folders ?? [], ...options.sharedFolders ?? []] : options.tags ?? [];
  const items = [...new Set([...selected, ...personal])];
  const matches = items.filter(s => s.toLowerCase().includes(name.toLowerCase()));
  function pick(value: string) {
    if (!value) return;
    change({ [kind]: toggle(selected, value), ...(folders ? { sharedFolders: [] } : {}) });
    setQuery("");
  }
  return <Sub icon={folders ? <Folder /> : <Tag />} title={folders ? "Folder" : "Tags"} value={count(selected)}>
    <input className="mx-2 mb-1 h-8 w-[calc(100%-1rem)] border-b border-border outline-none" value={query} maxLength={48}
      placeholder={"Search or create " + (folders ? "folder" : "tag")} aria-label={"Search " + kind}
      onChange={event => setQuery(event.target.value)} onKeyDown={e => {
        if (e.key === "Escape" || e.key.startsWith("Arrow")) return;
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); pick(name); }
      }} />
    {!matches.length && !name && <p className="px-2 py-1 text-muted-foreground">No {kind} yet</p>}
    {matches.map(value => {
      return <Item key={value} onSelect={e => { e.preventDefault(); pick(value); }}>
        {folders ? <Folder /> : <Tag />}<span className="truncate">{value}</span>
        {selected.includes(value) && <Check className="ml-auto" />}
      </Item>;
    })}
    {name && !items.includes(name) && <Item onSelect={e => { e.preventDefault(); pick(name); }}><Plus />Create “{name}”</Item>}
  </Sub>;
}

export default function TaskControls({ options, change, base, onBase, branches, onMcp }: {
  options: TaskOptions; change: Change;
  base?: string | null; onBase: (ref: string) => void; branches?: BranchList | null; onMcp: () => void;
}) {
  const selected = base ?? branches?.defaultBase ?? branches?.current ?? "HEAD";
  const origin = selected.startsWith("origin/");
  const local = selected.replace(/^origin\//, "");
  const refs = branches?.worktreeBases ?? [];
  return <>
    <DropdownMenu>
      <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Task options"
          className="rounded-full text-muted-foreground transition-colors data-[state=open]:bg-accent data-[state=open]:text-foreground">
          <SlidersVertical />
        </Button>
      </DropdownMenuTrigger></TooltipTrigger><TooltipContent>Task options</TooltipContent></Tooltip>
      <DropdownMenuContent align="start" side="bottom" collisionPadding={8} className={menu}>
        {branches && <>
          <Sub icon={<FolderPlus />} title="Worktree base" value={origin ? "Origin" : "Local"}>
            <Item disabled={!refs.includes("origin/" + local)} onSelect={() => onBase("origin/" + local)}>
              Origin<span className="ml-auto text-muted-foreground">Latest on the remote</span>{origin && <Check />}
            </Item>
            <Item disabled={!refs.includes(local) && !branches.current} onSelect={() => onBase(refs.includes(local) ? local : branches.current!)}>
              Local<span className="ml-auto text-muted-foreground">As checked out on this Mac</span>{!origin && <Check />}
            </Item>
          </Sub>
          <Divider />
        </>}
        <Item onSelect={onMcp}><Puzzle />MCP servers</Item>
        <Divider />
        <Item onSelect={() => change({ pinned: !options.pinned })}><Pin />{options.pinned ? "Unpin" : "Pin"}{options.pinned && <Check className="ml-auto" />}</Item>
        <Labels kind="folders" options={options} change={change} />
        <Labels kind="tags" options={options} change={change} />
      </DropdownMenuContent>
    </DropdownMenu>
  </>;
}
