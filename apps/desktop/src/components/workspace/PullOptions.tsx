import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, Plus } from "lucide-react";
import { Popover } from "radix-ui";

export function PullOptions({ field, options, selected, toggle, mark, busy, disabled }: {
  field: "reviewers" | "labels";
  options: string[];
  selected: string[];
  toggle: (name: string) => void;
  mark: (name: string) => ReactNode;
  busy?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const id = useId();
  const row = useRef<HTMLDivElement>(null);
  const people = field === "reviewers";
  const visible = selected.slice(0, people ? 5 : 1);
  const remaining = selected.length - visible.length;
  const term = query.trim().toLowerCase();
  const matches = options.filter(name => name.toLowerCase().includes(term));
  const search = "Search " + field;
  const add = "Add " + field;
  useEffect(() => {
    row.current?.scrollIntoView({ block: "nearest" });
  }, [active, query]);

  return <Popover.Root open={open} onOpenChange={next => {
    setOpen(next);
    setQuery("");
    setActive(-1);
  }}>
    <Popover.Trigger disabled={disabled} className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 hover:bg-muted aria-expanded:bg-muted [&>svg]:size-3" aria-label={selected.length ? "Edit " + field + ", " + selected.join(", ") : add}>
      {selected.length ? <>
        <span className="flex h-[18px] shrink-0 items-center -space-x-1 *:not-first:ring-1 *:ring-background">
          {visible.map(name => <span key={name} className="inline-flex rounded-full">{mark(name)}</span>)}
        </span>
        {visible.length === 1 && <span className="truncate">{selected[0]}</span>}
        {remaining > 0 && <span className="text-muted-foreground">+{remaining}</span>}
      </> : <><Plus />{add}</>}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content align="start" sideOffset={4} collisionPadding={8} aria-label={add}
        style={{ width: people ? 288 : 320 }}
        className="z-50 flex max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) flex-col overflow-hidden rounded-2xl bg-popover text-ui text-popover-foreground shadow-lg ring-1 ring-foreground/10 backdrop-blur-xl">
        <input role="combobox" aria-label={search} placeholder={search} aria-expanded aria-autocomplete="list"
          aria-controls={id} aria-activedescendant={matches[active] ? id + active : undefined}
          className="h-[37px] w-full shrink-0 border-b border-hairline px-3.5 outline-none placeholder:text-muted-foreground/70"
          value={query} onChange={e => { setQuery(e.target.value); setActive(e.target.value.trim() ? 0 : -1); }}
          onKeyDown={e => {
            if (busy || e.nativeEvent.isComposing || !matches.length) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setActive(e.key === "ArrowDown" ? (active + 1) % matches.length : active <= 0 ? matches.length - 1 : active - 1);
            } else if (e.key === "Enter" && matches[active]) {
              e.preventDefault();
              toggle(matches[active]);
            }
          }} />
        <div id={id} role="listbox" aria-label={field} aria-multiselectable aria-busy={busy}
          className="scrollbar-overlay max-h-[292px] min-h-0 overflow-y-auto p-1.5">
          {!matches.length ? (
            <div role="status" className="flex h-[60px] items-center justify-center gap-2 text-muted-foreground">
              No {field} found
            </div>
          ) : <>
            {people && <div className="px-2 pb-1 text-xs text-muted-foreground">Reviewers</div>}
            {matches.map((name, i) => (
              <div key={name} role="option" id={id + i} aria-selected={selected.includes(name)}
                ref={active === i ? row : undefined} onMouseMove={() => setActive(i)}
                onMouseDown={e => e.preventDefault()} onClick={() => !busy && toggle(name)}
                className={"flex h-7 cursor-pointer items-center gap-2 rounded-full px-2 select-none" + (active === i ? " bg-foreground/[0.075]" : "")}>
                {mark(name)}{name}
                {selected.includes(name) && <Check className="ml-auto size-3.5" />}
              </div>
            ))}
          </>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
