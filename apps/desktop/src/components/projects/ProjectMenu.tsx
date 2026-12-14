import { useEffect, useId, useRef, useState } from "react";
import { useCloudAccount } from "@/lib/workspaceCloud";
import { Cloud, Settings2, Check, Plus, Search, X } from "lucide-react";
import { Popover } from "radix-ui";
import { cn } from "@/lib/utils";

type Item = { name: string; detail?: string; muted?: boolean; path?: string };

const row = "flex h-[27px] w-full cursor-pointer items-center gap-[7px] rounded-full px-[9px] text-left text-xs outline-none";
const action = cn(row, "hover:bg-foreground/[0.065] focus-visible:bg-foreground/[0.065]");

type Props<T extends Item> = {
  workspace?: boolean;
  onCloud?: (id: string) => void; onManage?: () => void;
  icon: (item: T) => React.ReactNode;
  items: T[];
  current: T | null;
  onPick: (item: T | null) => void;
  onCreate: (name: string) => void;
};

export default function ProjectMenu<T extends Item>({ items, current, icon, onPick, onCreate, workspace, onCloud, onManage }: Props<T>) {
  const { w } = useCloudAccount();
  const id = useId();
  const activeRow = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const term = query.trim().toLowerCase();
  const matches = items.filter((item) => [item.name, item.detail].some((s) => s?.toLowerCase().includes(term)));

  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [active, query]);

  return (
    <Popover.Portal>
      <Popover.Content side="top" align="start" sideOffset={workspace ? 4 : 0} data-workspace={workspace || undefined} collisionPadding={8} aria-label="Project"
        onCloseAutoFocus={(event) => {
          // Switching menus already moved focus to the machine picker.
          if (document.activeElement !== document.body) event.preventDefault();
        }}
        className="z-50 flex max-h-(--radix-popover-content-available-height) w-[303px] max-w-(--radix-popover-content-available-width) flex-col overflow-auto rounded-2xl bg-popover px-1.5 pb-1.5 text-popover-foreground shadow-lg ring-1 ring-foreground/10 backdrop-blur-xl">
        <label className="mx-2 mb-1 flex h-[38px] shrink-0 items-center gap-1.5 border-b border-hairline px-px text-xs">
          <Search className="size-3.5 text-muted-foreground" strokeWidth={1.5} />
          <input role="combobox" aria-label="Search projects" aria-autocomplete="list" aria-expanded
            aria-controls={id} aria-activedescendant={matches[active] ? `${id}-${active}` : undefined}
            className="min-w-0 flex-1 outline-none placeholder:text-muted-foreground/80"
            placeholder="Search projects" value={query} onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                if (matches[active]) onPick(matches[active]);
              } else if (matches.length && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                event.preventDefault();
                const delta = event.key === "ArrowUp" ? -1 : 1;
                setActive((active + delta + matches.length) % matches.length);
              }
            }}
          />
        </label>
        <div id={id} role="listbox" aria-label="Projects" className="max-h-[243px] min-h-[27px] overflow-y-auto">
          {matches.map((item, index) => (
            <div key={item.path ?? item.name} id={`${id}-${index}`} role="option" aria-selected={item === current}
              ref={index === active ? activeRow : undefined}
              onMouseMove={() => setActive(index)} onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(item)}
              className={cn(row, index === active && "bg-foreground/[0.065] dark:bg-foreground/[0.075]")}>
              {icon(item)}
              <span className={cn("truncate", item.muted && "text-muted-foreground")}>{item.name}</span>
              {item.detail && <span className="-ml-1 truncate text-muted-foreground/80">{item.detail}</span>}
              {item === current && <Check className="ml-auto size-3.5 shrink-0" />}
            </div>
          ))}
          {!matches.length && <p role="status" className="px-2.5 py-1 text-xs text-muted-foreground">No projects found</p>}
        </div>
        {w?.plan && onCloud && <div className="max-h-40 shrink-0 overflow-y-auto">{w.projects.filter(p => !p.archived && [p.name, p.repo].some(s => s?.toLowerCase().includes(term))).map(p =>
          <button type="button" className={action} key={p.id} onClick={() => onCloud(p.id)}><Cloud className="size-3.5 shrink-0" />
            <span className="truncate">{p.name || p.repo}</span>
            {p.name && p.repo && p.name !== p.repo && <span className="truncate text-muted-foreground">{p.repo}</span>}
            <span className="ml-auto text-muted-foreground">Cloud</span></button>)}</div>}
        {w?.plan && onManage && <button type="button" className={action} onClick={onManage}><Settings2 className="size-3.5" />Manage projects</button>}
        <div className="mx-2 mt-[5px] mb-1 shrink-0 border-t border-hairline" />
        <button type="button" className={cn(action, "shrink-0 text-muted-foreground")} onClick={() => onCreate(query.trim())}>
          <Plus className="size-3.5" />New project
        </button>
        <button type="button" className={cn(action, "shrink-0")} aria-pressed={!current} onClick={() => onPick(null)}>
          <X className="size-3.5 text-muted-foreground" />Don't work in a project
          {!current && <Check className="ml-auto size-3.5" />}
        </button>
      </Popover.Content>
    </Popover.Portal>
  );
}
