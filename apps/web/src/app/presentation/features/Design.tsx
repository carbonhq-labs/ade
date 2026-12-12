"use client";

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  ArrowUp, ChevronDown, ChevronRight, ChevronsDownUp, Circle, File, Frame, Hand, ImagePlus, Layers, Maximize, MessageSquare,
  Mic, Minus, MousePointer2, PenTool, Plus, Redo2, ShieldCheck, Square, SquareDashedMousePointer, Type, Undo2,
} from "lucide-react";

import { ClaudeGlyph } from "@/components/ClaudeGlyph";
import { ItemTab, AddTab } from "@/components/app/Tabs";
import { cx } from "@/components/app/Window";
import { FeatureWindow, type Navigate } from "./FeatureWindow";

type Kind = "frame" | "text" | "rect" | "ellipse" | "vector";
type Layer = {
  id: string; name: string; kind: Kind; parent?: string;
  x: number; y: number; w: number; h: number; fill: string; radius?: number; text?: string; ink?: string; size?: number;
};
type Box = { x: number; y: number; w: number; h: number };
type Line = { from: "you" | "agent"; text: string; crop?: string };

const PAGE_FILL = "#e4e2dd";
const BLUE = "#3d6bff";
const AGENT = "#d97757";
const SELECT = "#0d99ff";

// Positions are in stage pixels, the frames' children placed absolutely like the canvas's free frames.
const LAYERS: Layer[] = [
  { id: "home", name: "Home", kind: "frame", x: 270, y: 120, w: 300, h: 556, fill: "#f5f3ef", radius: 18 },
  { id: "title", name: "Title", kind: "text", parent: "home", x: 288, y: 168, w: 180, h: 28, fill: "", text: "Good morning", ink: "#141414", size: 22 },
  { id: "subtitle", name: "Subtitle", kind: "text", parent: "home", x: 288, y: 202, w: 180, h: 16, fill: "", text: "Three tasks need you today.", ink: "#5c5c5c", size: 11 },
  { id: "card", name: "Card", kind: "rect", parent: "home", x: 288, y: 236, w: 264, h: 132, fill: "#ef8350", radius: 14 },
  { id: "label", name: "Card label", kind: "text", parent: "home", x: 306, y: 252, w: 120, h: 40, fill: "", text: "Design review\n2:30 pm", ink: "#ffffff", size: 13 },
  { id: "row1", name: "Row 1", kind: "rect", parent: "home", x: 288, y: 384, w: 264, h: 46, fill: "#ffffff", radius: 10 },
  { id: "row2", name: "Row 2", kind: "rect", parent: "home", x: 288, y: 440, w: 264, h: 46, fill: "#ffffff", radius: 10 },
  { id: "blob", name: "Blob", kind: "ellipse", parent: "home", x: 488, y: 596, w: 62, h: 62, fill: "#7b5cf5" },
  { id: "detail", name: "Detail", kind: "frame", x: 610, y: 120, w: 300, h: 556, fill: "#1d1c1b", radius: 18 },
  { id: "back", name: "Back", kind: "text", parent: "detail", x: 628, y: 160, w: 80, h: 16, fill: "", text: "← Today", ink: "#e8e8e8", size: 11 },
  { id: "hero", name: "Hero", kind: "rect", parent: "detail", x: 628, y: 188, w: 264, h: 168, fill: BLUE, radius: 14 },
  { id: "heading", name: "Heading", kind: "text", parent: "detail", x: 628, y: 374, w: 200, h: 26, fill: "", text: "Design review", ink: "#ffffff", size: 19 },
  { id: "note", name: "Note", kind: "rect", x: 950, y: 150, w: 150, h: 104, fill: "#f6d866", radius: 2 },
  { id: "notetext", name: "Note text", kind: "text", parent: "note", x: 962, y: 164, w: 126, h: 60, fill: "", text: "Pick Ask, then drag over the orange card.", ink: "#3a3320", size: 11 },
];

const PAGES = ["Screens", "Poster", "Scratch"];
const KIND_ICON = { frame: Frame, text: Type, rect: Square, ellipse: Circle, vector: PenTool } satisfies Record<Kind, typeof Frame>;
const TOOLS: { tool: string; label: string; Icon: typeof Frame; more?: boolean }[] = [
  { tool: "select", label: "Move", Icon: MousePointer2 }, { tool: "hand", label: "Hand", Icon: Hand },
  { tool: "Frame", label: "Frame", Icon: Frame }, { tool: "Rectangle", label: "Rectangle", Icon: Square, more: true },
  { tool: "Pen", label: "Pen", Icon: PenTool, more: true }, { tool: "Text", label: "Text", Icon: Type },
  { tool: "Ask", label: "Ask", Icon: SquareDashedMousePointer },
];
const TOKENS = [
  { name: "brand", value: BLUE }, { name: "accent", value: "#ef8350" }, { name: "paper", value: "#f5f3ef" },
  { name: "ink", value: "#141414" }, { name: "note", value: "#f6d866" },
];

/// Design: the canvas editor as the app draws it, with Ask sending a crop to the canvas chat.
export function DesignFeature({ onNavigate }: { onNavigate: Navigate }) {
  const [tool, setTool] = useState("select");
  const [mode, setMode] = useState<"Design" | "Theme">("Design");
  const [page, setPage] = useState("Screens");
  const [selected, setSelected] = useState<string>();
  const [folded, setFolded] = useState<string[]>([]);
  const [cardFill, setCardFill] = useState("#ef8350");
  const [history, setHistory] = useState<string[]>([]);
  const [future, setFuture] = useState<string[]>([]);
  const [drag, setDrag] = useState<{ start: [number, number]; box: Box }>();
  const [crop, setCrop] = useState<{ box: Box; name: string; card: boolean }>();
  const [draft, setDraft] = useState("");
  const [thread, setThread] = useState<Line[]>([]);
  const [agent, setAgent] = useState<"off" | "moving" | "editing">("off");
  const [chatOpen, setChatOpen] = useState(true);
  const stage = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const layers = LAYERS.map((layer) => layer.id === "card" ? { ...layer, fill: cardFill } : layer);
  const layer = layers.find((item) => item.id === selected);
  const locked = agent !== "off";
  const onPage = page === "Screens";

  const point = (event: PointerEvent) => {
    const rect = stage.current!.getBoundingClientRect();
    const scale = rect.width / stage.current!.offsetWidth;
    return [(event.clientX - rect.left) / scale, (event.clientY - rect.top) / scale] as [number, number];
  };
  const hit = ([x, y]: [number, number]) =>
    [...layers].reverse().find((item) => x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h && item.kind !== "frame")
    ?? layers.find((item) => item.kind === "frame" && x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h);

  const down = (event: PointerEvent) => {
    if (locked || !onPage) return;
    const at = point(event);
    if (tool === "Ask") {
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({ start: at, box: { x: at[0], y: at[1], w: 0, h: 0 } });
      return;
    }
    if (tool === "select") setSelected(hit(at)?.id);
  };
  const move = (event: PointerEvent) => {
    if (!drag) return;
    const [x, y] = point(event);
    const [sx, sy] = drag.start;
    setDrag({ ...drag, box: { x: Math.min(x, sx), y: Math.min(y, sy), w: Math.abs(x - sx), h: Math.abs(y - sy) } });
  };
  const up = () => {
    if (!drag) return;
    const { box } = drag;
    setDrag(undefined);
    // A click without a drag asks about the layer under it.
    const target = box.w < 8 || box.h < 8 ? hit([box.x, box.y]) : undefined;
    const area = target ? { x: target.x, y: target.y, w: target.w, h: target.h } : box;
    if (area.w < 8 || area.h < 8) return;
    const named = target ?? hit([area.x + area.w / 2, area.y + area.h / 2]);
    const card = LAYERS.find((item) => item.id === "card")!;
    const onCard = area.x < card.x + card.w && area.x + area.w > card.x && area.y < card.y + card.h && area.y + area.h > card.y;
    setCrop({ box: area, name: named?.name ?? "Area", card: onCard });
    setDraft(onCard ? "Match this card to the Detail screen's blue" : "");
    setChatOpen(true);
    setTool("select");
    requestAnimationFrame(() => input.current?.focus());
  };

  const later = (ms: number, run: () => void) => { timers.current.push(window.setTimeout(run, ms)); };
  const send = () => {
    const text = draft.trim();
    if (!text || locked) return;
    setThread((all) => [...all, { from: "you", text, crop: crop?.name }]);
    setDraft("");
    setCrop(undefined);
    setSelected(undefined);
    // The scripted edit is the card's; anything else gets a reply and no edit.
    if (!crop?.card) {
      later(700, () => setThread((all) => [...all, { from: "agent", text: "This demo edits the orange card. Pick Ask and drag over it to try it." }]));
      return;
    }
    later(700, () => {
      setThread((all) => [...all, { from: "agent", text: "Matching the card to the Detail hero's blue." }]);
      setAgent("moving");
    });
    later(1500, () => setAgent("editing"));
    later(2600, () => {
      setHistory((all) => [...all, cardFill]);
      setFuture([]);
      setCardFill(BLUE);
    });
    later(3400, () => {
      setAgent("off");
      setSelected("card");
      setThread((all) => [...all, { from: "agent", text: "Done. Card uses #3D6BFF now, the same as Hero. Undo puts it back." }]);
    });
  };
  const undo = () => {
    const last = history.at(-1);
    if (!last || locked) return;
    setFuture((all) => [cardFill, ...all]);
    setHistory((all) => all.slice(0, -1));
    setCardFill(last);
  };
  const redo = () => {
    const next = future[0];
    if (!next || locked) return;
    setHistory((all) => [...all, cardFill]);
    setFuture((all) => all.slice(1));
    setCardFill(next);
  };
  const card = layers.find((item) => item.id === "card")!;

  return (
    <FeatureWindow place="design" onNavigate={onNavigate}
      tabs={<><ItemTab icon={<Layers className="size-3.5 shrink-0 text-muted-foreground" />} label="Pricing" active /><AddTab /></>}
      sidebar={
        <aside aria-label="Canvas navigation" className="flex w-60 min-w-0 flex-col text-ui">
          <header className="flex h-12 shrink-0 items-center gap-2 px-3">
            <Layers className="size-[15px] text-muted-foreground" /><strong className="truncate font-medium">Pricing</strong>
          </header>
          <div role="radiogroup" aria-label="Canvas navigation mode" className="mx-2 mb-2 grid grid-cols-2 rounded-lg bg-muted/40 p-0.5">
            {(["Design", "Theme"] as const).map((name) => (
              <button key={name} type="button" role="radio" aria-checked={mode === name} onClick={() => setMode(name)}
                className={cx("h-7 rounded-md", mode === name ? "bg-sidebar-accent text-foreground" : "text-muted-foreground hover:text-foreground")}>{name}</button>
            ))}
          </div>
          {mode === "Design" ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              <SectionHead action={<Plus className="size-3.5" />}>Pages</SectionHead>
              {PAGES.map((name) => (
                <button key={name} type="button" aria-current={page === name || undefined} onClick={() => { setPage(name); setSelected(undefined); }}
                  className={cx("mx-2 flex h-7 w-[calc(100%-16px)] items-center gap-2 rounded-md px-2 text-left", page === name ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/50")}>
                  <File className="size-3.5 text-muted-foreground" />{name}
                  {page === name && <span className="ml-auto text-muted-foreground">✓</span>}
                </button>
              ))}
              <div className="mt-2 border-t border-border/60 pt-1">
                <SectionHead action={<ChevronsDownUp className="size-3.5" />}>Layers</SectionHead>
                {onPage ? layers.filter((item) => !item.parent || !folded.includes(item.parent)).map((item) => {
                  const Icon = KIND_ICON[item.kind];
                  const parent = layers.some((child) => child.parent === item.id);
                  const closed = folded.includes(item.id);
                  return (
                    <div key={item.id} className={cx("mx-2 flex h-[26px] items-center rounded-md", selected === item.id ? "bg-[#0d99ff]/25" : "hover:bg-sidebar-accent/50")}
                      style={{ paddingLeft: item.parent ? 26 : 4 }}>
                      {parent ? (
                        <button type="button" aria-label={closed ? `Open ${item.name}` : `Fold ${item.name}`} aria-expanded={!closed}
                          onClick={() => setFolded((all) => closed ? all.filter((id) => id !== item.id) : [...all, item.id])}
                          className="grid size-4 place-items-center text-muted-foreground">
                          {closed ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
                        </button>
                      ) : <span className="w-4" />}
                      <button type="button" disabled={locked} onClick={() => setSelected(item.id)} className="flex min-w-0 flex-1 items-center gap-2 px-1 text-left">
                        <Icon className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{item.name}</span>
                      </button>
                    </div>
                  );
                }) : <p className="px-4 py-1 text-muted-foreground">No layers on this page.</p>}
              </div>
            </div>
          ) : (
            <div className="px-2">
              <SectionHead>Colors</SectionHead>
              {TOKENS.map((token) => (
                <div key={token.name} className="flex h-8 items-center gap-2 px-2">
                  <span className="size-4 rounded-sm border border-border" style={{ background: token.value }} />
                  <span>{token.name}</span><span className="ml-auto font-mono text-xs text-muted-foreground">{token.value}</span>
                </div>
              ))}
              <SectionHead>Radius</SectionHead>
              {[["card", "14px"], ["row", "10px"]].map(([name, value]) => (
                <div key={name} className="flex h-8 items-center gap-2 px-2"><span>{name}</span><span className="ml-auto font-mono text-xs text-muted-foreground">{value}</span></div>
              ))}
            </div>
          )}
        </aside>
      }
      main={
        <div className="flex min-h-0 min-w-0 flex-1">
          <div className="relative min-w-0 flex-1 overflow-hidden" style={{ background: PAGE_FILL }}>
            <div ref={stage} aria-label="Canvas" className={cx("absolute inset-0", tool === "Ask" ? "cursor-crosshair" : tool === "hand" ? "cursor-grab" : "cursor-default")}
              onPointerDown={down} onPointerMove={move} onPointerUp={up}>
              {onPage && layers.filter((item) => item.kind === "frame").map((item) => (
                <span key={item.id} className="absolute text-[11px] text-[#6b6b66]" style={{ left: item.x, top: item.y - 18 }}>{item.name}</span>
              ))}
              {onPage && layers.map((item) => <Shape key={item.id} layer={item} shimmer={item.id === "card" && agent === "editing"} />)}
              {onPage && layer && !locked && <Selection box={layer} />}
              {agent !== "off" && <Selection box={card} color={AGENT} label="Claude" />}
              {drag && <div className="absolute border border-dashed" style={{ left: drag.box.x, top: drag.box.y, width: drag.box.w, height: drag.box.h, borderColor: SELECT, background: `${SELECT}14` }} />}
              {crop && <div className="pointer-events-none absolute rounded-sm border-2 border-dashed" style={{ left: crop.box.x - 3, top: crop.box.y - 3, width: crop.box.w + 6, height: crop.box.h + 6, borderColor: SELECT }} />}
              <AgentCursor at={agent === "off" ? undefined : agent === "moving" ? [card.x + 40, card.y + 30] : [card.x + card.w - 40, card.y + card.h - 24]} />
              {!onPage && <p className="absolute inset-x-0 top-1/2 text-center text-ui text-[#6b6b66]">Nothing on {page} yet.</p>}
            </div>

            <div role="toolbar" aria-label="Canvas tools"
              className="absolute top-2.5 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-xl border border-border bg-card p-1 shadow-lg">
              <div className="flex items-center gap-0.5">
                {TOOLS.map(({ tool: id, label, Icon, more }) => (
                  <span key={id} className="flex items-center">
                    <ToolButton label={label} pressed={tool === id} disabled={locked && id !== "select" && id !== "hand"} onClick={() => setTool(id)}><Icon /></ToolButton>
                    {more && <ChevronDown aria-hidden className="-ml-0.5 size-[11px] text-muted-foreground" />}
                  </span>
                ))}
                <ToolButton label="Import image" disabled={locked}><ImagePlus /></ToolButton>
              </div>
              <span className="mx-0.5 w-px self-stretch bg-border" />
              <div className="flex items-center gap-0.5">
                <ToolButton label="Undo" disabled={!history.length || locked} onClick={undo}><Undo2 /></ToolButton>
                <ToolButton label="Redo" disabled={!future.length || locked} onClick={redo}><Redo2 /></ToolButton>
                <ToolButton label="Zoom to fit"><Maximize /></ToolButton>
              </div>
              <span className="px-1.5 text-xs text-muted-foreground tabular-nums">100%</span>
            </div>

            <div className="absolute right-3 bottom-3 w-[440px] overflow-hidden rounded-2xl border border-edge-surface bg-composer shadow-xl" onPointerDown={(event) => event.stopPropagation()}>
              <div className={cx("flex h-11 items-center gap-2 px-4", chatOpen && "border-b border-border/70")}>
                <MessageSquare className="size-4 text-muted-foreground" /><span className="text-ui">Canvas chat</span><ChevronDown className="size-3.5 text-muted-foreground" />
                <button type="button" aria-label={chatOpen ? "Minimise" : "Open canvas chat"} onClick={() => setChatOpen(!chatOpen)} className="ml-auto grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-muted"><Minus className="size-4" /></button>
              </div>
              {chatOpen && (
                <>
                  {thread.length > 0 && (
                    <div className="flex max-h-52 flex-col gap-2 overflow-hidden px-4 pt-3 text-ui">
                      {thread.slice(-4).map((line, i) => line.from === "you" ? (
                        <div key={i} className="max-w-[85%] self-end rounded-xl bg-card px-3 py-2">
                          {line.crop && <p className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground"><SquareDashedMousePointer className="size-3" />Ask · {line.crop}</p>}
                          {line.text}
                        </div>
                      ) : <p key={i} className="leading-relaxed text-foreground/85">{line.text}</p>)}
                    </div>
                  )}
                  <form onSubmit={(event) => { event.preventDefault(); send(); }} className="px-4 pt-3">
                    {crop && (
                      <span className="mb-2 inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-xs">
                        <span className="size-4 rounded-[3px] border border-[#0d99ff]" style={{ background: cardFill }} />Ask · {crop.name}
                        <button type="button" aria-label="Remove crop" onClick={() => setCrop(undefined)} className="ml-0.5 text-muted-foreground">×</button>
                      </span>
                    )}
                    <div className="flex items-center gap-2">
                      <input ref={input} value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Message the canvas chat"
                        placeholder={locked ? "Claude is editing…" : "Ask about this canvas…"} disabled={locked}
                        className="min-w-0 flex-1 bg-transparent text-prompt outline-none placeholder:text-muted-foreground" />
                      <Mic className="size-4 text-muted-foreground" />
                      <button type="submit" aria-label="Send" disabled={!draft.trim() || locked} className="grid size-7 place-items-center rounded-full bg-primary text-primary-foreground disabled:opacity-40"><ArrowUp className="size-4" /></button>
                    </div>
                  </form>
                  <div className="flex h-10 items-center gap-3 px-4 text-ui text-muted-foreground">
                    <Plus className="size-4" /><ImagePlus className="size-4" />
                    <span className="flex items-center gap-1.5 text-foreground/85"><ClaudeGlyph className="size-3.5" />Opus 5.5 <span className="text-muted-foreground">High</span></span>
                    <span className="flex items-center gap-1"><ShieldCheck className="size-3.5" />Auto</span>
                    <span className="ml-auto size-3.5 rounded-full border-2 border-muted-foreground/40 border-t-muted-foreground" />
                  </div>
                </>
              )}
            </div>
          </div>

          <aside aria-label="Canvas inspector" className="flex w-[280px] shrink-0 flex-col border-l border-border bg-background text-ui">
            <header className="flex h-12 shrink-0 items-center px-3 text-muted-foreground">{locked ? "Saving…" : "Inspector"}</header>
            {locked && (
              <p role="status" className="mx-3 mb-2 flex gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs leading-relaxed">
                <span className="mt-1 size-2 shrink-0 rounded-full" style={{ background: AGENT }} />
                Claude is editing. The canvas unlocks when its edits are saved or dropped.
              </p>
            )}
            {layer ? (
              <div className="grid gap-2 border-b border-border/70 px-3 pb-4">
                <p className="flex items-center gap-2 font-medium">{(() => { const Icon = KIND_ICON[layer.kind]; return <Icon className="size-3.5 text-muted-foreground" />; })()}{layer.name}</p>
                <div className="grid grid-cols-2 gap-2"><Field label="X" value={layer.x - 270} /><Field label="Y" value={layer.y - 120} /></div>
                <div className="grid grid-cols-2 gap-2"><Field label="W" value={layer.w} /><Field label="H" value={layer.h} /></div>
                {layer.kind !== "text" && <Field label="Fill" value={layer.fill.toUpperCase()} swatch={layer.fill} />}
                {layer.kind === "text" && <Field label="Color" value={(layer.ink ?? "").toUpperCase()} swatch={layer.ink} />}
                {layer.radius !== undefined && <Field label="Radius" value={`${layer.radius}px`} />}
              </div>
            ) : (
              <div className="grid gap-2 border-b border-border/70 px-3 pb-4">
                <p className="font-medium">Page</p>
                <Field label="Background" value={PAGE_FILL} swatch={PAGE_FILL} />
                <Field label="Background opacity" value="100%" />
              </div>
            )}
            <div className="flex h-11 items-center justify-between px-3 text-muted-foreground">carbon<span>⋯</span></div>
            <p className="flex items-center gap-2 px-4 text-muted-foreground">Choose what to show</p>
          </aside>
        </div>
      }
    />
  );
}

function Shape({ layer, shimmer }: { layer: Layer; shimmer: boolean }) {
  const style = { left: layer.x, top: layer.y, width: layer.w, height: layer.h };
  if (layer.kind === "text")
    return <span data-layer={layer.id} className="absolute leading-tight whitespace-pre-line select-none" style={{ ...style, color: layer.ink, fontSize: layer.size, fontWeight: (layer.size ?? 0) > 16 ? 600 : 400 }}>{layer.text}</span>;
  return (
    <span data-layer={layer.id} className={cx("absolute transition-[background-color] duration-700", shimmer && "animate-pulse")}
      style={{ ...style, background: layer.fill, borderRadius: layer.kind === "ellipse" ? "50%" : layer.radius,
        boxShadow: layer.kind === "frame" ? "0 1px 3px rgb(0 0 0 / .12)" : layer.id === "card" ? "0 6px 16px rgb(0 0 0 / .12)" : undefined }} />
  );
}

function Selection({ box, color = SELECT, label }: { box: Box; color?: string; label?: string }) {
  return (
    <div className="pointer-events-none absolute" style={{ left: box.x, top: box.y, width: box.w, height: box.h, outline: `1.5px solid ${color}` }}>
      {[[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => (
        <span key={`${x}${y}`} className="absolute size-2 border bg-white" style={{ borderColor: color, left: `calc(${x * 100}% - 4px)`, top: `calc(${y * 100}% - 4px)` }} />
      ))}
      {label
        ? <span className="absolute -top-6 left-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-white" style={{ background: color }}>{label}</span>
        : <span className="absolute left-1/2 mt-2 -translate-x-1/2 rounded-md px-1.5 py-0.5 text-[11px] text-white tabular-nums" style={{ top: "100%", background: color }}>{box.w} × {box.h}</span>}
    </div>
  );
}

function AgentCursor({ at }: { at?: [number, number] }) {
  if (!at) return null;
  return (
    <span aria-hidden className="pointer-events-none absolute transition-[left,top] duration-700 ease-out" style={{ left: at[0], top: at[1] }}>
      <svg width="18" height="18" viewBox="0 0 18 18"><path d="M2 1.5 15 8l-6 1.6L6.2 15.8Z" fill={AGENT} stroke="white" strokeWidth="1.2" strokeLinejoin="round" /></svg>
      <span className="absolute top-4 left-3 rounded-md px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-white" style={{ background: AGENT }}>Claude</span>
    </span>
  );
}

function ToolButton({ label, pressed, disabled, onClick, children }: { label: string; pressed?: boolean; disabled?: boolean; onClick?: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}
      className={cx("grid size-[30px] place-items-center rounded-lg [&_svg]:size-4", pressed ? "bg-[#0d99ff] text-white" : "text-foreground hover:bg-muted", "disabled:opacity-35")}>
      {children}
    </button>
  );
}

function SectionHead({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="flex h-8 items-center justify-between px-4 text-xs font-medium text-muted-foreground">{children}<span>{action}</span></div>;
}

function Field({ label, value, swatch }: { label: string; value: string | number; swatch?: string }) {
  return (
    <div className="flex h-7 items-center gap-2 rounded-md bg-muted/50 px-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      {swatch && <span className="size-3 rounded-[3px] border border-border" style={{ background: swatch }} />}
      <span className="truncate tabular-nums">{value}</span>
    </div>
  );
}
