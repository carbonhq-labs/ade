import { forwardRef, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { Popover } from "radix-ui";
import { GripVertical, X } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { localCssValue, resolve, type Token } from "./document";
import "./inspector-appearance.css";

import { parseColor, toHex } from "./paintColor";
export { parseColor, toHex, colorKey, alphaOf, withAlpha } from "./paintColor";

/** An icon button with a real tooltip that forwards its ref, so menus and popovers can use it as their trigger. */
export const IconButton = forwardRef<HTMLButtonElement, ComponentProps<"button"> & { label: string }>(
  function IconButton({ label, children, className, ...props }, ref) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            ref={ref}
            type="button"
            aria-label={label}
            className={"ce-icon" + (className ? " " + className : "")}
            {...props}
          >
            {children}
          </button>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    );
  },
);

/** Popover body shared by every row: title, close and the settings that do not fit on one line. */
export function InspectorPopover({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Popover.Portal>
      <Popover.Content
        side="left"
        align="start"
        sideOffset={10}
        collisionPadding={8}
        className="cia-pop z-50 rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
      >
        <header className="cia-pop-head">
          <strong>{title}</strong>
          <Popover.Close asChild>
            <IconButton label="Close">
              <X />
            </IconButton>
          </Popover.Close>
        </header>
        <div className="cia-pop-body">{children}</div>
      </Popover.Content>
    </Popover.Portal>
  );
}

function ColorText({
  label,
  value,
  tokens,
  showAlpha,
  onChange,
}: {
  label: string;
  value: string;
  tokens: Token[];
  showAlpha?: boolean;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const bound = tokens.find((t) => "@" + t.id === value);
  const actual = resolve(value, tokens) ?? "";
  const color = parseColor(actual);
  const shown = bound
    ? bound.name
    : actual.startsWith("#") && color
      ? toHex(color, showAlpha ? color.a : 1).slice(1).toUpperCase()
      : actual;
  const commit = () => {
    if (draft === null) return;
    let v = draft.trim();
    setDraft(null);
    if (!v || v === shown) return;
    const token = tokens.find((t) => t.kind === "Color" && t.name.toLowerCase() === v.toLowerCase());
    if (token) return onChange("@" + token.id);
    if (/^#?(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(v)) {
      v = "#" + v.replace(/^#/, "");
      // Typing a new hue keeps the opacity the row shows beside it.
      if ((v.length === 4 || v.length === 7) && !showAlpha && color && color.a < 1) {
        const next = parseColor(v);
        if (next) v = toHex(next, color.a);
      }
    }
    if (localCssValue(v) && CSS.supports("color", v)) onChange(v);
  };
  return (
    <input
      className="cia-hex"
      aria-label={label}
      data-bound={!!bound}
      spellCheck={false}
      value={draft ?? shown}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
}

function PercentInput({
  label,
  value,
  bound,
  onChange,
}: {
  label: string;
  value: number | null;
  bound?: boolean;
  onChange?: (percent: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const set = (n: number) => onChange?.(Math.round(Math.min(100, Math.max(0, n)) * 100) / 100);
  return (
    <label className="cia-percent" data-bound={bound}>
      <input
        aria-label={label}
        inputMode="decimal"
        readOnly={!onChange}
        value={draft ?? (value === null ? "–" : String(value))}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft === null) return;
          const text = draft.trim().replace(/%$/, "");
          const n = text ? Number(text) : NaN;
          setDraft(null);
          if (Number.isFinite(n) && n !== value) set(n);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            e.stopPropagation();
            setDraft(null);
          }
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && value !== null && onChange) {
            e.preventDefault();
            setDraft(null);
            set(value + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1));
          }
        }}
      />
      <span aria-hidden>%</span>
    </label>
  );
}

/**
 * One paint on one line: swatch and value open the full editor, the color and its
 * opacity edit in place, and `trailing` holds the row's own buttons.
 */
export function PaintRow({
  label,
  color,
  tokens,
  swatch,
  text,
  opacity,
  opacityBound,
  showAlpha,
  onColor,
  onOpacity,
  off,
  title,
  details,
  open,
  onOpenChange,
  grip,
  trailing,
}: {
  label: string;
  color: string;
  tokens: Token[];
  swatch?: string;
  text?: string;
  opacity: number | null;
  opacityBound?: boolean;
  showAlpha?: boolean;
  onColor?: (value: string) => void;
  onOpacity?: (percent: number) => void;
  off?: boolean;
  title: string;
  details: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  grip?: ReactNode;
  trailing?: ReactNode;
}) {
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const setShown = onOpenChange ?? setOwn;
  const solid = resolve(color, tokens);
  // A background layer, never a bare color, so the swatch can draw it over a checkerboard.
  const paint = swatch ?? `linear-gradient(${solid}, ${solid})`;
  return (
    <Popover.Root open={shown} onOpenChange={setShown}>
      <div className="cia-row" data-off={off || undefined}>
        {grip}
        <Popover.Anchor asChild>
          <div className="cia-well">
            <Popover.Trigger asChild>
              <button
                type="button"
                className="cia-swatch"
                aria-label={"Edit " + label}
                style={{ "--paint": paint } as CSSProperties}
              />
            </Popover.Trigger>
            {text || !onColor ? (
              <button type="button" className="cia-text" onClick={() => setShown(true)}>
                {text ?? resolve(color, tokens)}
              </button>
            ) : (
              <ColorText showAlpha={showAlpha} label={label} value={color} tokens={tokens} onChange={onColor} />
            )}
            <PercentInput label={label + " opacity"} value={opacity} bound={opacityBound} onChange={onOpacity} />
          </div>
        </Popover.Anchor>
        {trailing}
      </div>
      <InspectorPopover title={title}>{details}</InspectorPopover>
    </Popover.Root>
  );
}

/**
 * Pointer and keyboard reordering for one list of rows. The handle is a button, so
 * arrow keys move a row one place for anyone not using a pointer.
 */
export function useReorder(count: number, move: (from: number, to: number) => void) {
  const list = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ from: number; slot: number } | null>(null);
  const handle = (index: number, label: string) =>
    count > 1 && (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="cia-grip"
            aria-label={"Reorder " + label}
            onKeyDown={(e) => {
              const to = index + (e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0);
              if (to === index || to < 0 || to >= count) return;
              e.preventDefault();
              move(index, to);
              requestAnimationFrame(() =>
                list.current?.querySelectorAll<HTMLButtonElement>(".cia-grip")[to]?.focus(),
              );
            }}
            onPointerDown={(e) => {
              if (e.button !== 0 || !list.current) return;
              e.preventDefault();
              const rows = Array.from(list.current.children) as HTMLElement[];
              const mids = rows.map((r) => {
                const b = r.getBoundingClientRect();
                return b.top + b.height / 2;
              });
              let slot = index;
              setDrag({ from: index, slot });
              const over = (ev: PointerEvent) => {
                const at = mids.findIndex((m) => ev.clientY < m);
                slot = at < 0 ? rows.length : at;
                setDrag({ from: index, slot });
              };
              const done = (ev: PointerEvent) => {
                window.removeEventListener("pointermove", over);
                window.removeEventListener("pointerup", done);
                window.removeEventListener("pointercancel", done);
                setDrag(null);
                const to = slot > index ? slot - 1 : slot;
                if (ev.type === "pointerup" && to !== index) move(index, to);
              };
              window.addEventListener("pointermove", over);
              window.addEventListener("pointerup", done);
              window.addEventListener("pointercancel", done);
            }}
          >
            <GripVertical />
          </button>
        </TooltipTrigger>
        <TooltipContent>Drag to reorder</TooltipContent>
      </Tooltip>
    );
  const rowProps = (index: number) => ({
    "data-dragging": drag?.from === index || undefined,
    "data-drop":
      !drag || drag.slot === drag.from || drag.slot === drag.from + 1
        ? undefined
        : drag.slot === index
          ? "before"
          : drag.slot === count && index === count - 1
            ? "after"
            : undefined,
  });
  return { list, handle, rowProps };
}
