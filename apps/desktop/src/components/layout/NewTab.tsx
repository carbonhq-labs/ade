import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type SVGProps } from "react";

import FileIcon from "@/components/FileIcon";
import ShortcutKeys from "@/components/ShortcutKeys";
import { BookOpenOutline18 } from "@/components/icons/nucleo/BookOpenOutline18";
import { BullseyeOutline18 } from "@/components/icons/nucleo/BullseyeOutline18";
import { CheckListOutline18 } from "@/components/icons/nucleo/CheckListOutline18";
import { ChevronDownOutline18 } from "@/components/icons/nucleo/ChevronDownOutline18";
import { ChevronUpGlyph18 } from "@/components/icons/nucleo/ChevronUpGlyph18";
import { DotsOutline18 } from "@/components/icons/nucleo/DotsOutline18";
import { FilesOutline18 } from "@/components/icons/nucleo/FilesOutline18";
import { GlobeOutline18 } from "@/components/icons/nucleo/GlobeOutline18";
import { MagnifierOutline18 } from "@/components/icons/nucleo/MagnifierOutline18";
import { PageOutline18 } from "@/components/icons/nucleo/PageOutline18";
import { PenNib2Outline18 } from "@/components/icons/nucleo/PenNib2Outline18";
import { PinTackGlyph18 } from "@/components/icons/nucleo/PinTackGlyph18";
import { PinTackOutline18 } from "@/components/icons/nucleo/PinTackOutline18";
import { SlideshowOutline18 } from "@/components/icons/nucleo/SlideshowOutline18";
import { SlidersOutline18 } from "@/components/icons/nucleo/SlidersOutline18";
import { SquarePlusMinusOutline18 } from "@/components/icons/nucleo/SquarePlusMinusOutline18";
import { TerminalOutline18 } from "@/components/icons/nucleo/TerminalOutline18";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useFileSearch } from "@/hooks/useFileSearch";
import {
  menuTools, moveTool, pinnedTools, readQuery, readUrl, togglePin, useNewTabLayout,
  type NewTabContext, type NewTabTool,
} from "@/lib/newTab";
import type { ShortcutId } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

export const NEW_TAB_LABELS: Record<NewTabTool, string> = {
  changes: "Changes", terminal: "Terminal", browser: "Browser", files: "Files", page: "Page",
  slides: "Slides", design: "Design", docs: "Docs", issue: "Issue", plan: "Plan",
};

const ICONS: Record<NewTabTool, ComponentType<SVGProps<SVGSVGElement>>> = {
  changes: SquarePlusMinusOutline18, terminal: TerminalOutline18, browser: GlobeOutline18, files: FilesOutline18,
  page: PageOutline18, slides: SlideshowOutline18, design: PenNib2Outline18, docs: BookOpenOutline18,
  issue: BullseyeOutline18, plan: CheckListOutline18,
};

/// Only chords that do what the row does; a tool with none shows no caps.
const SHORTCUTS: Partial<Record<NewTabTool, ShortcutId>> = {
  terminal: "terminal.toggle",
  page: "page.new",
};

export function NewTabToolIcon({ tool, className = "size-4 shrink-0" }: { tool: NewTabTool; className?: string }) {
  const Icon = ICONS[tool];
  return <Icon aria-hidden className={className} />;
}

/// `open` may be a round trip, as creating a Page is; a refusal is shown here.
export type NewTabAction = { tool: NewTabTool; open: () => void | Promise<void> };

type Row = { id: string; kind: "url"; url: string } | { id: string; kind: "file"; path: string; name: string; dir: string };

/// The New tab: one place to start whatever comes next in a session or an
/// Atom. A search field that finds the session's files or takes a URL, and
/// the reader's pinned tools as cards, with every tool one ⋯ away. Keyed by
/// its view, so each New tab starts empty.
export default function NewTab({ context, active, cwd, tools, openFile, openUrl, close }: {
  context: NewTabContext;
  /// On screen: the field takes focus each time the tab is shown.
  active: boolean;
  /// Where file search looks; null makes the field URL-only, as in an Atom,
  /// which has no Files.
  cwd: string | null;
  /// The tools this context can open, each turning the New tab into its tab.
  tools: NewTabAction[];
  /// Takes an absolute path.
  openFile: (path: string) => void;
  openUrl: (url: string) => void;
  close: () => void;
}) {
  const { layout, set, reset } = useNewTabLayout(context);
  const available = tools.map((t) => t.tool);
  const toolLabel = (tool: NewTabTool) => context === "board" && tool === "design" ? "Canvas" : NEW_TAB_LABELS[tool];
  const [failure, setFailure] = useState<string | null>(null);
  const openTool = (tool: NewTabTool) => {
    setFailure(null);
    void tools.find((t) => t.tool === tool)?.open()
      ?.catch((reason) => setFailure(`Couldn't open ${toolLabel(tool)}: ${String(reason)}`));
  };
  const pinned = pinnedTools(layout, available);
  const menu = menuTools(layout, available);
  const [customizing, setCustomizing] = useState(false);

  const [text, setText] = useState("");
  const field = useRef<HTMLInputElement>(null);
  // A frame late: the mini chat's composer mounts with the New tab and takes
  // focus on mount, and the field is where a New tab's typing belongs.
  const focus = () => requestAnimationFrame(() => field.current?.focus());
  useEffect(() => {
    if (active) focus();
  }, [active]);

  const urlOnly = cwd === null;
  const typed = text.trim();
  const files = useFileSearch(cwd, typed && !urlOnly ? typed : null);
  const query = readQuery(text, files.map((f) => f.name));
  const onlyUrl = urlOnly ? readUrl(text) : null;
  const rows = useMemo<Row[]>(() => {
    if (urlOnly) return onlyUrl ? [{ id: "url", kind: "url", url: onlyUrl }] : [];
    if (query.kind === "empty") return [];
    const fileRows: Row[] = files.map((f) => ({ id: `file:${f.path}`, kind: "file", path: f.path, name: f.name, dir: f.dir }));
    if (query.kind === "files") return fileRows;
    const url: Row = { id: "url", kind: "url", url: query.url };
    return query.first ? [url, ...fileRows] : [...fileRows, url];
  }, [urlOnly, onlyUrl, query.kind, query.kind === "url" ? query.url : "", query.kind === "url" && query.first, files]);
  const prompt = urlOnly ? "Enter a URL" : "Search files or enter a URL";
  const FieldIcon = urlOnly ? GlobeOutline18 : MagnifierOutline18;
  const [lit, setLit] = useState(0);
  useEffect(() => setLit(0), [rows]);
  const listId = useId();

  const pick = (row: Row | undefined) => {
    if (!row) return;
    if (row.kind === "url") openUrl(row.url);
    // Matches are relative to the indexed folder; Files opens absolute paths.
    else if (cwd) openFile(`${cwd}/${row.path}`);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pt-[22vh] pb-24">
      <div className="w-full max-w-[36rem]">
        <div className="relative">
          <div className="flex h-12 items-center gap-2.5 rounded-full bg-foreground/6 px-5 ring-1 ring-hairline transition-shadow focus-within:ring-ring/60">
            <FieldIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <input
              ref={field}
              role="combobox"
              aria-label={prompt}
              aria-expanded={rows.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={rows[lit] ? `${listId}-${lit}` : undefined}
              placeholder={prompt}
              value={text}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => setText(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  if (rows.length) setLit((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  pick(rows[lit]);
                } else if (e.key === "Escape") {
                  // Kept from the window, where Escape takes a fullscreen window back.
                  e.preventDefault();
                  e.stopPropagation();
                  close();
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
          </div>
          {rows.length > 0 && (
            <ul
              id={listId}
              role="listbox"
              aria-label="Results"
              className="absolute inset-x-0 top-full z-20 mt-2 max-h-80 overflow-y-auto rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl"
            >
              {rows.map((row, i) => (
                <li
                  key={row.id}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === lit}
                  // Pressed before the field blurs, so the pick lands.
                  onPointerDown={(e) => e.preventDefault()}
                  onPointerMove={() => setLit(i)}
                  onClick={() => pick(row)}
                  className={cn(
                    "flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-ui",
                    i === lit && "bg-accent text-accent-foreground",
                  )}
                >
                  {row.kind === "url" ? (
                    <>
                      <GlobeOutline18 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 truncate">{row.url.replace(/^https?:\/\//, "")}</span>
                      <span className="ml-auto shrink-0 text-muted-foreground">Open in Browser</span>
                    </>
                  ) : (
                    <>
                      <FileIcon path={row.path} className="size-3.5 shrink-0" />
                      <span className="shrink-0">{row.name}</span>
                      <span className="min-w-0 truncate text-muted-foreground" title={row.path}>{row.dir}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <section aria-labelledby={`${listId}-open`} className="mt-10">
          <div className="mb-3 flex h-7 items-center">
            <h2 id={`${listId}-open`} className="text-ui text-muted-foreground">Open</h2>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="All tools" className="ml-auto text-muted-foreground">
                  <DotsOutline18 className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                {menu.map((tool) => {
                  const on = layout.pinned.includes(tool);
                  const shortcut = SHORTCUTS[tool];
                  return (
                    <DropdownMenuItem
                      key={tool}
                      onSelect={() => openTool(tool)}
                      aria-keyshortcuts="P"
                      onKeyDown={(e) => {
                        // P pins the focused row, the menu's keyboard way to the pin.
                        if (e.key.toLowerCase() !== "p" || e.metaKey || e.ctrlKey || e.altKey) return;
                        e.preventDefault();
                        set(togglePin(layout, tool));
                      }}
                      className="group/row"
                    >
                      <NewTabToolIcon tool={tool} />
                      <span>{toolLabel(tool)}</span>
                      {on && <span className="sr-only">, pinned</span>}
                      <span className="ml-auto flex items-center gap-1.5">
                        {shortcut && <ShortcutKeys ids={[shortcut]} className="shrink-0" />}
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={on ? `Unpin ${toolLabel(tool)}` : `Pin ${toolLabel(tool)}`}
                          aria-pressed={on}
                          // Pointerdown reaches the row, or Radix turns the pointerup
                          // into a click on it and opens the tool too.
                          onPointerUp={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            set(togglePin(layout, tool));
                          }}
                          className={cn(
                            "flex size-5 items-center justify-center rounded-sm text-muted-foreground transition-opacity hover:text-foreground",
                            on ? "opacity-100" : "opacity-0 group-hover/row:opacity-100 group-data-highlighted/row:opacity-100",
                          )}
                        >
                          {on ? <PinTackGlyph18 className="size-3.5" /> : <PinTackOutline18 className="size-3.5" />}
                        </button>
                      </span>
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setCustomizing(true)}>
                  <SlidersOutline18 aria-hidden className="size-4 shrink-0" />
                  Customize
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={reset} className="text-muted-foreground">
                  Reset to default
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {pinned.length > 0 ? (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2">
              {pinned.map((tool) => (
                <li key={tool}>
                  <button
                    type="button"
                    onClick={() => openTool(tool)}
                    className="flex h-22 w-full cursor-pointer flex-col items-start justify-between rounded-xl bg-foreground/5 p-4 text-left text-ui font-medium text-foreground transition-colors outline-none hover:bg-foreground/8 focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <NewTabToolIcon tool={tool} className="size-4 shrink-0 text-muted-foreground" />
                    {toolLabel(tool)}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-ui text-muted-foreground">Nothing pinned. Pin a tool from the ⋯ menu.</p>
          )}
          {failure && <p role="alert" className="mt-3 text-ui text-destructive">{failure}</p>}
        </section>
      </div>

      <Dialog open={customizing} onOpenChange={setCustomizing}>
        <DialogContent className="max-w-96">
          <DialogHeader>
            <DialogTitle>Customize New tab</DialogTitle>
            <DialogDescription>
              Pinned tools show as cards, in this order. {context === "atom" ? "Saved for every Atom." : "Saved for every session."}
            </DialogDescription>
          </DialogHeader>
          <ul className="-mx-1 flex flex-col">
            {menu.map((tool, i) => {
              const on = layout.pinned.includes(tool);
              const label = toolLabel(tool);
              return (
                <li key={tool} className="flex h-9 items-center gap-2 rounded-md px-1">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-ui">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => set(togglePin(layout, tool))}
                      className="size-3.5 accent-(--primary)"
                    />
                    <NewTabToolIcon tool={tool} className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{label}</span>
                  </label>
                  <Button variant="ghost" size="icon-xs" aria-label={`Move ${label} up`} disabled={i === 0}
                    onClick={() => set(moveTool(layout, tool, -1, available))}>
                    <ChevronUpGlyph18 className="size-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon-xs" aria-label={`Move ${label} down`} disabled={i === menu.length - 1}
                    onClick={() => set(moveTool(layout, tool, 1, available))}>
                    <ChevronDownOutline18 className="size-3.5" />
                  </Button>
                </li>
              );
            })}
          </ul>
          <div className="flex justify-between">
            <Button variant="ghost" size="sm" onClick={reset}>Reset to default</Button>
            <Button size="sm" onClick={() => setCustomizing(false)}>Done</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
