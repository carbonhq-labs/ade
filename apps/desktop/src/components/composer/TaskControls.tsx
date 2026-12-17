import { useState, type ReactNode } from "react";
import { Check, ChevronRight, Database, Folder, FolderPlus, Globe, LockKeyhole, Pin, Plus, Puzzle, SlidersVertical, Tag, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuItem as Item, DropdownMenuSeparator as Divider } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { panels, ProjectEnvironment, type Panel } from "@/components/cloud/ProjectEnvironment";
import { readLocalStorage } from "@/hooks/useLocalStorage";
import { organization, THREAD_FOLDERS_KEY, sizeAllowed, type TaskOptions } from "@/lib/taskOptions";
import type { Overview, Project, Workspace } from "@/lib/workspaceCloud";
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
function Labels({ kind, options, change, w }: { kind: "folders" | "tags"; options: TaskOptions; change: Change; w?: Workspace }) {
  const [query, setQuery] = useState("");
  const name = query.trim();
  const folders = kind === "folders";
  const personal = Object.values(organization()).flatMap(item => item[kind]);
  if (folders) personal.push(...readLocalStorage<string[]>(THREAD_FOLDERS_KEY, []));
  const shared = w ? [...w.machines, ...w.transcripts ?? []].flatMap(item => item.labels?.[kind] ?? []) : [];
  const selected = options[kind] ?? [];
  const together = options.sharedFolders ?? [];
  const items = [...new Set([...selected, ...personal, ...shared, ...folders ? together : []])];
  const matches = items.filter(s => s.toLowerCase().includes(name.toLowerCase()));
  function pick(value: string, team = false) {
    if (!value) return;
    if (team) change({ sharedFolders: toggle(together, value), folders: selected.filter(n => n !== value) });
    else change({ [kind]: toggle(selected, value) });
    setQuery("");
  }
  return <Sub icon={folders ? <Folder /> : <Tag />} title={folders ? "Folder" : "Tags"} value={count(folders ? [...selected, ...together] : selected)}>
    <input className="mx-2 mb-1 h-8 w-[calc(100%-1rem)] border-b border-border outline-none" value={query} maxLength={48}
      placeholder={"Search or create " + (folders ? "folder" : "tag")} aria-label={"Search " + kind}
      onChange={event => setQuery(event.target.value)} onKeyDown={e => {
        if (e.key === "Escape" || e.key.startsWith("Arrow")) return;
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); pick(name); }
      }} />
    {!matches.length && !name && <p className="px-2 py-1 text-muted-foreground">No {kind} yet</p>}
    {matches.map(value => {
      const team = folders && (together.includes(value) || shared.includes(value) && !selected.includes(value));
      return <Item key={value} onSelect={e => { e.preventDefault(); pick(value, team); }}>
        {team ? <Users /> : folders ? <Folder /> : <Tag />}<span className="truncate">{value}</span>
        {(team ? together : selected).includes(value) && <Check className="ml-auto" />}
      </Item>;
    })}
    {name && !items.includes(name) && <Item onSelect={e => { e.preventDefault(); pick(name); }}><Plus />Create “{name}”</Item>}
    {name && folders && w && !together.includes(name) && <Item onSelect={e => { e.preventDefault(); pick(name, true); }}>
      <Users />Add shared folder “{name}”
    </Item>}
  </Sub>;
}

export default function TaskControls({ options, change, overview, w, project, base, onBase, branches, onMcp }: {
  options: TaskOptions; change: Change; overview?: Overview; w?: Workspace; project?: Project;
  base?: string | null; onBase: (ref: string) => void; branches?: BranchList | null; onMcp: () => void;
}) {
  const [panel, setPanel] = useState<Panel>();
  const { cloud, users = [], audience = "private" } = options;
  const sizes = overview?.sizes ?? [];
  const standard = w && (sizes.find(s => s.id === project?.size && sizeAllowed(w, s)) ?? sizes.find(s => s.id === "large" && sizeAllowed(w, s)) ?? sizes.find(s => sizeAllowed(w, s)));
  const size = sizes.find(s => s.id === options.size) ?? standard;
  const specs = (s?: typeof sizes[number]) => s ? s.cpu + " CPU / " + s.ram + " GB" : "Unavailable";
  const selected = base ?? branches?.defaultBase ?? branches?.current ?? "HEAD";
  const origin = selected.startsWith("origin/");
  const local = selected.replace(/^origin\//, "");
  const refs = branches?.worktreeBases ?? [];
  const memberList = w?.members.filter(m => m.id !== overview?.user.id) ?? [];
  return <>
    <DropdownMenu>
      <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Task options"
          className="rounded-full text-muted-foreground transition-colors data-[state=open]:bg-accent data-[state=open]:text-foreground">
          <SlidersVertical />
        </Button>
      </DropdownMenuTrigger></TooltipTrigger><TooltipContent>Task options</TooltipContent></Tooltip>
      <DropdownMenuContent align="start" side="bottom" collisionPadding={8} className={menu}>
        {w && <>
          <Sub icon={audience === "private" ? <LockKeyhole /> : <Globe />} title="Access"
            value={audience === "workspace" ? "Everyone" : audience === "specific" ? "Specific people" : "Only me"}>
            <Item onSelect={() => change({ audience: "private", users: [] })}><LockKeyhole />Only me{audience === "private" && <Check className="ml-auto" />}</Item>
            <Item onSelect={() => change({ audience: "workspace", users: [] })}><Globe /><span className="truncate">Everyone at {w.name}</span>{audience === "workspace" && <Check className="ml-auto" />}</Item>
            <Item disabled={!memberList.length} onSelect={e => { e.preventDefault(); change({ audience: "specific" }); }}>
              <Users />Only specific people{audience === "specific" && <Check className="ml-auto" />}
            </Item>
            {audience === "specific" && memberList.map(person => <Item key={person.id} onSelect={e => {
              e.preventDefault(); change({ users: toggle(users, person.id) });
            }}><span className="truncate">{person.name || person.email}</span>{users.includes(person.id) && <Check className="ml-auto" />}</Item>)}
            <p className="px-2 py-1.5 text-xs text-muted-foreground">{cloud ? "Members with project access can direct this task and use your model connection and variables." :
              "Read-only sharing includes messages, tool inputs and outputs. They may contain secrets."}</p>
          </Sub>
          <Divider />
        </>}
        {cloud && w && <>
          <Sub icon={<Database />} title="Machine size" value={specs(size)}>
            <Item onSelect={() => change({ size: undefined })}>Default<span className="ml-auto text-muted-foreground">{specs(standard)}</span>{!options.size && <Check />}</Item>
            <Divider />
            {sizes.map(s => <Item key={s.id} disabled={!sizeAllowed(w, s)} onSelect={() => change({ size: s.id })}>
              {specs(s)}<span className="ml-auto text-muted-foreground">{s.available === false ? "Unavailable" : s.weight + "× min"}</span>
              {!sizeAllowed(w, { ...s, available: true }) && <span className="flex items-center gap-1 rounded-full border border-border px-1.5 text-xs capitalize"><LockKeyhole className="size-3" />{s.plan}</span>}
              {options.size === s.id && <Check />}
            </Item>)}
          </Sub>
          <Divider />
          {(Object.keys(panels) as Panel[]).map(key => {
            const { icon: Icon, label } = panels[key];
            return <Item key={key} disabled={!project} onSelect={() => setPanel(key)}><Icon />{label}</Item>;
          })}
        </>}
        {!cloud && branches && <>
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
        {!cloud && <Item onSelect={onMcp}><Puzzle />MCP servers</Item>}
        <Divider />
        <Item onSelect={() => change({ pinned: !options.pinned })}><Pin />{options.pinned ? "Unpin" : "Pin"}{options.pinned && <Check className="ml-auto" />}</Item>
        <Labels kind="folders" options={options} change={change} w={w} />
        <Labels kind="tags" options={options} change={change} w={w} />
      </DropdownMenuContent>
    </DropdownMenu>
    {panel && project && w && overview && <ProjectEnvironment key={project.id} panel={panel} project={project} workspace={w.id} overview={overview} w={w}
      close={() => setPanel(undefined)} owner={project.creator === overview?.user.id} simulated={!!overview?.local} />}
  </>;
}
