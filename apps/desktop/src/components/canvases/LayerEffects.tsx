import { effectKinds, fillTypes, filterUnit, percentValue, reorder, strokeKinds, strokeStyles } from "./effectOrder";
import { validDash, pixels } from "./model.js";
import { Aperture, Eye, EyeOff, Layers, Minus, MoreHorizontal, Plus, SlidersHorizontal } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";
import { Popover } from "radix-ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Choice, Field } from "./EditorControls";
import { IconButton, InspectorPopover, PaintRow, alphaOf, useReorder, withAlpha } from "./PaintRow";
import {
  filterDefaults,
  newEffect,
  resolve,
  uid,
  type Effect,
  type EffectKind,
  type Layer,
  type Token,
} from "./document";

type Update = (fn: (layer: Layer) => Layer) => void;
type Apply = (values: Record<string, string>) => void;
type Modify = (fn: (e: Effect) => Effect) => void;

function Heading({ title, empty, children }: { title: string; empty: boolean; children?: ReactNode }) {
  return (
    <div className="ce-heading cia-heading" data-empty={empty || undefined}>
      <h3>{title}</h3>
      {children}
    </div>
  );
}

function AddMenu({
  label,
  items,
  onAdd,
}: {
  label: string;
  items: { kind: EffectKind; name: string; disabled?: boolean }[];
  onAdd: (kind: EffectKind) => void;
}) {
  if (items.length === 1)
    return (
      <IconButton label={label} disabled={items[0].disabled} onClick={() => onAdd(items[0].kind)}>
        <Plus />
      </IconButton>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={label}>
          <Plus />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        {items.map((item) => (
          <DropdownMenuItem key={item.kind} disabled={item.disabled} onSelect={() => onAdd(item.kind)}>
            {item.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Show and remove, the two buttons every effect row ends with. */
function RowButtons({ e, name, modify, remove }: { e: Effect; name: string; modify: Modify; remove: () => void }) {
  return (
    <>
      <IconButton
        label={(e.enabled ? "Hide " : "Show ") + name}
        onClick={() => modify((f) => ({ ...f, enabled: !f.enabled }))}
      >
        {e.enabled ? <Eye /> : <EyeOff />}
      </IconButton>
      <IconButton label={"Remove " + name} onClick={remove}>
        <Minus />
      </IconButton>
    </>
  );
}

/** Segmented control for the few choices worth seeing at once. */
function Segments({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { value: string; name: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="cia-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.name}
        </button>
      ))}
    </div>
  );
}

/** A field whose visible label is dropped, for cells a caption or icon already names. */
function Bare({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <div className="cia-bare" data-icon={!!icon || undefined}>
      {icon && <span className="cia-bare-icon">{icon}</span>}
      {children}
    </div>
  );
}

function gradientCss(f: Record<string, string>, stops: Effect["stops"], tokens: Token[], preview = false) {
  const list = [
    resolve(f.color, tokens) + " " + (f.startAt || "0%"),
    ...(stops ?? []).map((s) => resolve(s.color, tokens) + " " + s.at),
    resolve(f.end, tokens) + " " + (f.endAt || "100%"),
  ].join(", ");
  if (preview || f.type === "Linear") return `linear-gradient(${preview ? "90deg" : f.angle}, ${list})`;
  if (f.type === "Radial") return `radial-gradient(${list})`;
  return `conic-gradient(from ${f.angle}, ${list})`;
}

function opacityPercent(value: string | undefined, tokens: Token[]) {
  const v = resolve(value || "100%", tokens);
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return null;
  return v.trim().endsWith("%") ? n : Math.round(n * 1000) / 10;
}

function FillDetails({ e, tokens, apply, modify }: { e: Effect; tokens: Token[]; apply: Apply; modify: Modify }) {
  const [error, setError] = useState("");
  const f = e.fields;
  const type = f.type || "Solid";
  const gradient = type !== "Solid" && type !== "Image";
  const colorField = (key: string, label: string) => (
    <Field
      label={label}
      value={f[key] ?? ""}
      tokens={tokens}
      kinds={["Color"]}
      valid={(v) => CSS.supports("color", v)}
      onChange={(v) => apply({ [key]: v })}
    />
  );
  const position = (label: string, value: string, onChange: (v: string) => void) => (
    <Bare>
      <Field label={label} value={value} unit="%" valid={(v) => percentValue.test(v)} onChange={onChange} />
    </Bare>
  );
  const setStops = (fn: (stops: NonNullable<Effect["stops"]>) => Effect["stops"]) =>
    modify((x) => ({ ...x, stops: fn(x.stops ?? []) }));
  return (
    <>
      <Segments
        label="Fill type"
        value={type}
        options={fillTypes.map((t) => ({ value: t, name: t }))}
        onChange={(type) => apply({ type })}
      />
      {f.type === "Image" ? (
        <>
          <label className="ce-file">
            {f.image ? "Replace image" : "Choose image"}
            <input
              aria-label="Fill image"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={(ev) => {
                const file = ev.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                  const image = String(reader.result);
                  if (/^data:image\/(png|jpeg|webp|gif);base64,/.test(image)) {
                    apply({ image });
                    setError("");
                  } else setError("Choose a PNG, JPEG, WebP, or GIF.");
                };
                reader.onerror = () => setError("Could not read this image.");
                reader.readAsDataURL(file);
              }}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <Choice
            label="Image size"
            value={f.fit}
            options={["cover", "contain", "100% 100%", "auto"]}
            onChange={(fit) => apply({ fit })}
          />
        </>
      ) : gradient ? (
        <>
          <div className="cia-ramp" style={{ "--paint": gradientCss(f, e.stops, tokens, true) } as CSSProperties} />
          <div className="cia-stops">
            <Bare>{colorField("color", "Start color")}</Bare>
            {position("Start position", f.startAt ?? "0%", (startAt) => apply({ startAt }))}
            <span />
            {(e.stops ?? []).map((stop, i) => (
              <div className="cia-stop" key={stop.id}>
                <Bare>
                  <Field
                    label={"Stop " + (i + 1) + " color"}
                    value={stop.color}
                    kinds={["Color"]}
                    tokens={tokens}
                    valid={(v) => CSS.supports("color", v)}
                    onChange={(color) => setStops((s) => s.map((x) => (x.id === stop.id ? { ...x, color } : x)))}
                  />
                </Bare>
                {position("Stop " + (i + 1) + " position", stop.at, (at) =>
                  setStops((s) =>
                    s
                      .map((x) => (x.id === stop.id ? { ...x, at } : x))
                      .sort((a, b) => parseFloat(a.at) - parseFloat(b.at)),
                  ),
                )}
                <IconButton
                  label="Remove gradient stop"
                  onClick={() => setStops((s) => s.filter((x) => x.id !== stop.id))}
                >
                  <Minus />
                </IconButton>
              </div>
            ))}
            <Bare>{colorField("end", "End color")}</Bare>
            {position("End position", f.endAt ?? "100%", (endAt) => apply({ endAt }))}
            <span />
          </div>
          <button
            type="button"
            className="ce-file"
            onClick={() =>
              setStops((s) =>
                [...s, { id: uid(), color: "#cccccc", at: "50%" }].sort(
                  (a, b) => parseFloat(a.at) - parseFloat(b.at),
                ),
              )
            }
          >
            Add gradient stop
          </button>
          {(f.type === "Linear" || f.type === "Conic") && (
            <Field
              label="Angle"
              value={f.angle ?? ""}
              unit="deg"
              valid={(v) => CSS.supports("rotate", v)}
              onChange={(angle) => apply({ angle })}
            />
          )}
        </>
      ) : (
        colorField("color", "Color")
      )}
      <Field
        label="Opacity"
        value={f.opacity ?? "100%"}
        tokens={tokens}
        kinds={["Opacity"]}
        unit="%"
        valid={(v) => CSS.supports("opacity", v)}
        onChange={(opacity) => apply({ opacity })}
      />
    </>
  );
}

function StrokeDetails({ e, tokens, apply }: { e: Effect; tokens: Token[]; apply: Apply }) {
  const f = e.fields;
  return (
    <>
      <Field
        label="Color"
        value={f.color}
        tokens={tokens}
        kinds={["Color"]}
        valid={(v) => CSS.supports("color", v)}
        onChange={(color) => apply({ color })}
      />
      {e.kind === "Stroke" && (
        <>
          <Choice label="Cap" value={f.cap} options={["butt", "round", "square"]} onChange={(cap) => apply({ cap })} />
          <Choice
            label="Join"
            value={f.join}
            options={["miter", "round", "bevel"]}
            onChange={(join) => apply({ join })}
          />
          <Field label="Dash" allowEmpty value={f.dash} valid={validDash} onChange={(dash) => apply({ dash })} />
        </>
      )}
      {(e.kind === "Border" || e.kind === "Outline") && (
        <Choice label="Style" value={f.style} options={strokeStyles} onChange={(style) => apply({ style })} />
      )}
      {e.kind === "Border" && (
        <Segments
          label="Sides"
          value={f.sides ?? "All"}
          options={["All", "Top", "Right", "Bottom", "Left"].map((s) => ({ value: s, name: s }))}
          onChange={(sides) => apply({ sides })}
        />
      )}
      {e.kind === "Outline" && (
        <Field
          label="Offset"
          value={f.offset}
          unit="px"
          valid={(v) => CSS.supports("outline-offset", v)}
          onChange={(offset) => apply({ offset })}
        />
      )}
    </>
  );
}

function strokeName(e: Effect) {
  const f = e.fields;
  if (e.kind === "Border") return f.sides && f.sides !== "All" ? "Border · " + f.sides : "Border";
  if (e.kind === "Outline") return pixels(f.offset) ? "Outline · " + f.offset : "Outline";
  if (e.kind === "Stroke") return f.dash ? "Dashed" : "Stroke";
  return "Text stroke";
}

function EffectDetails({
  e,
  vector,
  tokens,
  apply,
  modify,
}: {
  e: Effect;
  vector: boolean;
  tokens: Token[];
  apply: Apply;
  modify: Modify;
}) {
  const f = e.fields;
  const shadow = e.kind === "Shadow" || e.kind === "Inner shadow";
  const shadowLength = (key: string, label: string) => (
    <Field
      label={label}
      unit="px"
      value={f[key]}
      valid={(value) =>
        CSS.supports("box-shadow", ["x", "y", "blur", "spread"].map((k) => (k === key ? value : "0px")).join(" "))
      }
      onChange={(value) => apply({ [key]: value })}
    />
  );
  // Each pair shares its fields, so switching within one never loses a value.
  const pair = shadow
    ? [
        { value: "Shadow", name: "Drop" },
        { value: "Inner shadow", name: "Inner" },
      ]
    : [
        { value: "Filter", name: "Layer" },
        { value: "Backdrop filter", name: "Backdrop" },
      ];
  return (
    <>
      {!(shadow && vector) && (
        <Segments
          label="Effect type"
          value={e.kind}
          options={pair}
          onChange={(kind) => modify((x) => ({ ...x, kind: kind as EffectKind }))}
        />
      )}
      {shadow ? (
        <>
          <div className="ce-grid">
            {shadowLength("x", "X")}
            {shadowLength("y", "Y")}
            {shadowLength("blur", "Blur")}
            {!vector && shadowLength("spread", "Spread")}
          </div>
          <Field
            label="Color"
            value={f.color}
            tokens={tokens}
            kinds={["Color"]}
            valid={(v) => CSS.supports("color", v)}
            onChange={(color) => apply({ color })}
          />
        </>
      ) : (
        <>
          <Choice
            label="Filter"
            value={f.type}
            options={Object.keys(filterDefaults)}
            onChange={(type) => apply({ type, amount: filterDefaults[type as keyof typeof filterDefaults] })}
          />
          <Field
            label="Amount"
            value={f.amount}
            unit={filterUnit(f.type)}
            valid={(v) => CSS.supports("filter", f.type + "(" + v + ")")}
            onChange={(amount) => apply({ amount })}
          />
        </>
      )}
    </>
  );
}

function effectSummary(e: Effect, tokens: Token[]) {
  const f = e.fields;
  if (e.kind === "Shadow" || e.kind === "Inner shadow")
    return {
      name: e.kind === "Shadow" ? "Drop shadow" : "Inner shadow",
      detail: [f.x, f.y, f.blur].map((v) => (resolve(v, tokens) || "0").replace(/px$/, "")).join(" "),
    };
  const type = f.type || "Filter";
  return {
    name: (e.kind === "Backdrop filter" ? "Backdrop " : "") + (e.kind === "Filter" && type === "blur" ? "Layer blur" : type),
    detail: f.type === "drop-shadow" ? "" : f.amount,
  };
}

type SectionProps = { layer: Layer; update: Update; tokens: Token[] };

function useGroup(layer: Layer, update: Update, kinds: readonly string[]) {
  const list = layer.effects.filter((e) => kinds.includes(e.kind));
  const drag = useReorder(list.length, (from, to) =>
    update((l) => ({ ...l, effects: reorder(l.effects, kinds, from, to) })),
  );
  const tools = (e: Effect) => {
    const modify: Modify = (fn) =>
      update((l) => ({ ...l, effects: l.effects.map((f) => (f.id === e.id ? fn(f) : f)) }));
    return {
      modify,
      apply: ((fields) => modify((f) => ({ ...f, fields: { ...f.fields, ...fields } }))) as Apply,
      remove: () => update((l) => ({ ...l, effects: l.effects.filter((f) => f.id !== e.id) })),
    };
  };
  const add = (kind: EffectKind) => update((l) => ({ ...l, effects: [newEffect(kind), ...l.effects] }));
  return { list, drag, tools, add };
}

/** Paints, top first, each one line with its full editor behind the swatch. */
export function FillSection({ layer, update, tokens }: SectionProps) {
  const { list, drag, tools, add } = useGroup(layer, update, ["Fill"]);
  return (
    <section className="ce-section cia-section">
      <Heading title="Fill" empty={!list.length}>
        {layer.path && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label="Fill options">
                <MoreHorizontal />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuLabel>Fill rule</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={layer.path.fillRule}
                onValueChange={(v) =>
                  update((l) => ({ ...l, path: { ...l.path!, fillRule: v === "evenodd" ? "evenodd" : "nonzero" } }))
                }
              >
                <DropdownMenuRadioItem value="nonzero">Non-zero</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="evenodd">Even-odd</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <AddMenu label="Add fill" items={[{ kind: "Fill", name: "Fill" }]} onAdd={add} />
      </Heading>
      {!!list.length && (
        <div className="cia-list" ref={drag.list}>
          {list.map((e, i) => {
            const { modify, apply, remove } = tools(e);
            const f = e.fields;
            const image = f.type === "Image";
            const solid = !f.type || f.type === "Solid";
            const name = list.length > 1 ? "fill " + (i + 1) : "fill";
            return (
              <div className="cia-item" key={e.id} {...drag.rowProps(i)}>
                <PaintRow
                  label={name[0].toUpperCase() + name.slice(1)}
                  title={image ? "Image fill" : solid ? "Fill" : f.type + " gradient"}
                  color={f.color ?? ""}
                  tokens={tokens}
                  swatch={
                    image
                      ? f.image
                        ? `center / cover no-repeat url("${f.image}")`
                        : "linear-gradient(var(--muted), var(--muted))"
                      : solid
                        ? undefined
                        : gradientCss(f, e.stops, tokens)
                  }
                  text={solid ? undefined : image ? "Image" : f.type}
                  showAlpha
                  opacity={opacityPercent(f.opacity, tokens)}
                  opacityBound={f.opacity?.startsWith("@")}
                  onColor={solid ? (color) => apply({ color }) : undefined}
                  onOpacity={f.opacity?.startsWith("@") ? undefined : (n) => apply({ opacity: n + "%" })}
                  off={!e.enabled}
                  details={<FillDetails e={e} tokens={tokens} apply={apply} modify={modify} />}
                  grip={drag.handle(i, name)}
                  trailing={<RowButtons e={e} name={name} modify={modify} remove={remove} />}
                />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function StrokeItem({
  e,
  index,
  count,
  vector,
  tokens,
  tools,
  grip,
}: {
  e: Effect;
  index: number;
  count: number;
  vector: boolean;
  tokens: Token[];
  tools: { modify: Modify; apply: Apply; remove: () => void };
  grip: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { modify, apply, remove } = tools;
  const f = e.fields;
  const kind = strokeName(e);
  const base = e.kind === "Stroke" ? "Stroke" : kind.split(" · ")[0];
  const label = base + (count > 1 ? " " + (index + 1) : "");
  const name = label.toLowerCase();
  const bound = f.color?.startsWith("@");
  return (
    <>
      <PaintRow
        label={label + " color"}
        title={base}
        color={f.color ?? ""}
        tokens={tokens}
        opacity={alphaOf(f.color ?? "", tokens)}
        opacityBound={bound}
        onColor={(color) => apply({ color })}
        onOpacity={
          bound
            ? undefined
            : (n) => {
                const color = withAlpha(f.color, tokens, n);
                if (color) apply({ color });
              }
        }
        off={!e.enabled}
        open={open}
        onOpenChange={setOpen}
        details={<StrokeDetails e={e} tokens={tokens} apply={apply} />}
        grip={grip}
        trailing={<RowButtons e={e} name={name} modify={modify} remove={remove} />}
      />
      <div className="cia-sub" data-off={!e.enabled || undefined}>
        <span className="cia-kind">{kind}</span>
        <Bare icon={<WeightIcon />}>
          <Field
            label={label + " width"}
            value={f.width}
            unit="px"
            valid={(v) => (vector ? Number.isFinite(pixels(v)) : CSS.supports("border-width", v))}
            onChange={(width) => apply({ width })}
          />
        </Bare>
        {e.kind !== "Text stroke" ? (
          <IconButton label={label + " settings"} onClick={() => setOpen(true)}>
            <SlidersHorizontal />
          </IconButton>
        ) : (
          <span className="cia-spacer" />
        )}
      </div>
    </>
  );
}

function WeightIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden>
      <path d="M2 4h12" strokeWidth="1" />
      <path d="M2 8h12" strokeWidth="1.75" />
      <path d="M2 12.5h12" strokeWidth="2.5" />
    </svg>
  );
}

/** Border, Outline and Text stroke on a box, Stroke on a vector — each its own row, never converted. */
export function StrokeSection({ layer, update, tokens }: SectionProps) {
  const vector = !!layer.path;
  const kinds = strokeKinds(layer);
  const { list, drag, tools, add } = useGroup(layer, update, kinds);
  const has = (kind: string) => list.some((e) => e.kind === kind);
  const items: { kind: EffectKind; name: string; disabled?: boolean }[] = vector
    ? [{ kind: "Stroke", name: "Stroke" }]
    : [
        { kind: "Border", name: "Border" },
        { kind: "Outline", name: "Outline", disabled: has("Outline") },
        ...(layer.kind === "Text"
          ? [{ kind: "Text stroke" as EffectKind, name: "Text stroke", disabled: has("Text stroke") }]
          : []),
      ];
  return (
    <section className="ce-section cia-section">
      <Heading title="Stroke" empty={!list.length}>
        <AddMenu label="Add stroke" items={items} onAdd={add} />
      </Heading>
      {!!list.length && (
        <div className="cia-list" ref={drag.list}>
          {list.map((e, i) => (
            <div className="cia-item" key={e.id} {...drag.rowProps(i)}>
              <StrokeItem
                e={e}
                index={i}
                count={list.length}
                vector={vector}
                tokens={tokens}
                tools={tools(e)}
                grip={drag.handle(i, "stroke " + (i + 1))}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function EffectItem({
  e,
  number,
  vector,
  tokens,
  tools,
  grip,
}: {
  e: Effect;
  number: string;
  vector: boolean;
  tokens: Token[];
  tools: { modify: Modify; apply: Apply; remove: () => void };
  grip: ReactNode;
}) {
  const { modify, apply, remove } = tools;
  const { name, detail } = effectSummary(e, tokens);
  const named = name.toLowerCase() + number;
  const shadow = e.kind === "Shadow" || e.kind === "Inner shadow";
  return (
    <Popover.Root>
      <div className="cia-row" data-off={!e.enabled || undefined}>
        {grip}
        <Popover.Anchor asChild>
          <div className="cia-well">
            <Popover.Trigger asChild>
              <button type="button" className="cia-effect-icon" aria-label={"Edit " + named}>
                {shadow ? (
                  <span
                    className="cia-shadow"
                    data-inner={e.kind === "Inner shadow" || undefined}
                    style={{ "--paint": resolve(e.fields.color, tokens) } as CSSProperties}
                  />
                ) : e.kind === "Backdrop filter" ? (
                  <Layers />
                ) : (
                  <Aperture />
                )}
              </button>
            </Popover.Trigger>
            <Popover.Trigger asChild>
              <button type="button" className="cia-text" tabIndex={-1}>
                {name}
                {detail && <small>{detail}</small>}
              </button>
            </Popover.Trigger>
          </div>
        </Popover.Anchor>
        <RowButtons e={e} name={named} modify={modify} remove={remove} />
      </div>
      <InspectorPopover title={name}>
        <EffectDetails e={e} vector={vector} tokens={tokens} apply={apply} modify={modify} />
      </InspectorPopover>
    </Popover.Root>
  );
}

/** Shadows and filters in one list; every setting but the type sits in the row's popover. */
export function EffectsSection({ layer, update, tokens }: SectionProps) {
  const vector = !!layer.path;
  const kinds = effectKinds(layer);
  const { list, drag, tools, add } = useGroup(layer, update, kinds);
  const items: { kind: EffectKind; name: string }[] = [
    { kind: "Shadow", name: "Drop shadow" },
    ...(vector ? [] : [{ kind: "Inner shadow" as EffectKind, name: "Inner shadow" }]),
    { kind: "Filter", name: "Layer filter" },
    { kind: "Backdrop filter", name: "Backdrop filter" },
  ];
  return (
    <section className="ce-section cia-section">
      <Heading title="Effects" empty={!list.length}>
        <AddMenu label="Add effect" items={items} onAdd={add} />
      </Heading>
      {!!list.length && (
        <div className="cia-list" ref={drag.list}>
          {list.map((e, i) => (
            <div className="cia-item" key={e.id} {...drag.rowProps(i)}>
              <EffectItem
                e={e}
                number={list.length > 1 ? " " + (i + 1) : ""}
                vector={vector}
                tokens={tokens}
                tools={tools(e)}
                grip={drag.handle(i, "effect " + (i + 1))}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Fill, Stroke and Effects in inspector order. */
export function LayerEffects(props: SectionProps) {
  return (
    <>
      <FillSection {...props} />
      <StrokeSection {...props} />
      <EffectsSection {...props} />
    </>
  );
}
