import {
  CheckOutline12,
  FlagOutline18,
  Globe2Outline12,
  PenOutline12,
  FilesGlyph18,
} from "@/components/icons/nucleo";
import { pageEntries, pageIcons, movePage } from "./model.js";
import { useRef, useState } from "react";
import type { Document } from "./document";
import type { Change } from "./CanvasTheme";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";

const pageGlyphs = { flag: FlagOutline18, globe: Globe2Outline12, pen: PenOutline12, none: FilesGlyph18 };

export function PageList({
  doc,
  active,
  change,
  activate,
  renaming,
  rename,
}: {
  doc: Document;
  active: string;
  change: Change;
  activate: (id: string) => void;
  renaming: string | null;
  rename: (id: string | null) => void;
}) {
  const dragStart = useRef<{ id: string; y: number } | null>(null);
  const consumedClick = useRef(false);
  const [drop, setDrop] = useState<{ id: string; edge: "before" | "after" } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const destination = (x: number, y: number) => {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-page-entry]");
    if (!row || !list.current?.contains(row) || !row.dataset.pageEntry) return null;
    const bounds = row.getBoundingClientRect();
    return {
      id: row.dataset.pageEntry,
      edge: y < bounds.top + bounds.height / 2 ? ("before" as const) : ("after" as const),
    };
  };
  return (
    <div ref={list} className="ce-pages">
      {pageEntries(doc).map((entry) => {
        const edge = drop?.id === entry.id ? drop.edge : undefined;
        if (!("page" in entry))
          return (
            <div
              key={entry.id}
              role="separator"
              data-page-entry={entry.id}
              data-edge={edge}
              className="ce-page-divider"
            >
              <hr />
            </div>
          );
        const p = entry.page;
        const Glyph = pageGlyphs[p.icon ?? "none"];
        return renaming === p.id ? (
          <input
            key={p.id}
            className="ce-search"
            aria-label="Page name"
            autoFocus
            defaultValue={p.name}
            onFocus={(e) => e.target.select()}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== p.name)
                change((d) => ({
                  ...d,
                  pages: d.pages.map((item) => (item.id === p.id ? { ...item, name } : item)),
                }));
              rename(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                e.currentTarget.value = p.name;
                e.currentTarget.blur();
              }
            }}
          />
        ) : (
          <div className="ce-row" key={p.id} data-page-entry={p.id} data-edge={edge}>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button aria-label={`Choose icon for ${p.name}`}>
                  <Glyph width={14} height={14} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuRadioGroup
                  value={p.icon ?? "none"}
                  onValueChange={(value) => {
                    const icon = pageIcons.find((item) => item === value);
                    change((d) => ({
                      ...d,
                      pages: d.pages.map((item) => (item.id === p.id ? { ...item, icon } : item)),
                    }));
                  }}
                >
                  {(["none", ...pageIcons] as const).map((icon) => {
                    const Icon = pageGlyphs[icon];
                    return (
                      <DropdownMenuRadioItem key={icon} value={icon}>
                        <Icon width={14} height={14} />
                        {icon}
                      </DropdownMenuRadioItem>
                    );
                  })}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              className="ce-page-name"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                consumedClick.current = false;
                dragStart.current = { id: p.id, y: e.clientY };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (dragStart.current?.id !== p.id) return;
                if (Math.abs(dragStart.current.y - e.clientY) >= 4) consumedClick.current = true;
                if (consumedClick.current) setDrop(destination(e.clientX, e.clientY));
              }}
              onPointerUp={(e) => {
                if (dragStart.current?.id !== p.id || !consumedClick.current) return;
                const target = destination(e.clientX, e.clientY);
                if (target) change((d) => movePage(d, p.id, { [target.edge]: target.id }));
              }}
              onLostPointerCapture={() => {
                dragStart.current = null;
                setDrop(null);
              }}
              aria-current={active === p.id ? "page" : undefined}
              onClick={(e) => {
                if ((!consumedClick.current || e.detail === 0) && active !== p.id) activate(p.id);
              }}
              onKeyDown={(e) => {
                if (!e.altKey || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
                e.preventDefault();
                const entries = pageEntries(doc);
                const index =
                  entries.findIndex((entry) => entry.id === p.id) + (e.key === "ArrowUp" ? -1 : 1);
                if (entries[index]) change((d) => movePage(d, p.id, { index }));
              }}
              onDoubleClick={() => rename(p.id)}
            >
              {p.name}
            </button>
            {active === p.id && <CheckOutline12 />}
          </div>
        );
      })}
    </div>
  );
}
