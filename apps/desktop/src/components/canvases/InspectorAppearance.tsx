import { useState } from "react";
import { Droplet, Scan } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field } from "./EditorControls";
import { EffectsSection, FillSection, StrokeSection } from "./LayerEffects";
import { IconButton } from "./PaintRow";
import { SelectionColors } from "./SelectionColors";
import { editLayer } from "./layerEdit";
import { blendModes, resolve, type Document, type Page, type Layer } from "./document";
import type { Change } from "./CanvasTheme";
import type { PageLayers } from "./pageLayers";
import "./inspector-appearance.css";

const blendGroups = [
  ["normal"],
  ["darken", "multiply", "color-burn"],
  ["lighten", "screen", "color-dodge", "plus-lighter"],
  ["overlay", "soft-light", "hard-light"],
  ["difference", "exclusion"],
  ["hue", "saturation", "color", "luminosity"],
];
const grouped = new Set(blendGroups.flat());
const groups = [...blendGroups, blendModes.filter((m: string) => !grouped.has(m))]
  .map((g) => g.filter((m) => blendModes.includes(m)))
  .filter((g) => g.length);
const corners = [
  ["TopLeft", "Top left"],
  ["TopRight", "Top right"],
  ["BottomLeft", "Bottom left"],
  ["BottomRight", "Bottom right"],
] as const;

const title = (mode: string) => mode[0].toUpperCase() + mode.slice(1).replace(/-/g, " ");
const cssProperty = (key: string) => key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

/**
 * Appearance, Fill, Stroke and Effects for one layer, and Selection colors when
 * `tree` is passed. Owns every edit it makes through `change`.
 */
export function InspectorAppearance({
  layer,
  doc,
  change,
  tree,
}: {
  layer: Layer;
  doc: Document;
  change: Change;
  tree?: PageLayers;
}) {
  const update = (fn: (l: Layer) => Layer) => change((d) => editLayer(d, layer, fn));
  const props = { layer, update, tokens: doc.tokens };
  return (
    <>
      <AppearanceSection layer={layer} doc={doc} change={change} />
      <FillSection {...props} />
      <StrokeSection {...props} />
      <EffectsSection {...props} />
      {tree && <SelectionColors tree={tree} doc={doc} layer={layer} change={change} />}
    </>
  );
}

/** Opacity, corner radius and blend mode alone. */
export function AppearanceSection({ layer, doc, change }: { layer: Layer; doc: Document; change: Change }) {
  const [split, setSplit] = useState(() => corners.some(([k]) => layer.style["border" + k + "Radius"]));
  const update = (fn: (l: Layer) => Layer) => change((d) => editLayer(d, layer, fn));
  const style = (key: string, value: string) => update((l) => ({ ...l, style: { ...l.style, [key]: value } }));
  const blend = layer.style.mixBlendMode || "normal";
  const vector = !!layer.path;
  const baseRadius = layer.style.borderRadius ?? "";
  const radii = corners.map(([k]) => layer.style["border" + k + "Radius"] ?? baseRadius);
  const radius = radii.every((r) => r === radii[0]) ? radii[0] : "Mixed";
  function setRadius(value: string) {
    update((l) => {
      const next: Layer["style"] = { ...l.style, borderRadius: value };
      for (const [key] of corners) delete next["border" + key + "Radius"];
      return { ...l, style: next };
    });
  }
  return (
    <section className="ce-section cia-section">
      <div className="ce-heading cia-heading">
        <h3>Appearance</h3>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              label={"Blend mode: " + title(blend)}
              aria-pressed={blend !== "normal"}
              className="cia-blend"
            >
              <Droplet />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuRadioGroup value={blend} onValueChange={(v) => style("mixBlendMode", v)}>
              {groups.map((group, i) => (
                <div key={group[0]}>
                  {i > 0 && <DropdownMenuSeparator />}
                  {group.map((mode) => (
                    <DropdownMenuRadioItem key={mode} value={mode}>
                      {title(mode)}
                    </DropdownMenuRadioItem>
                  ))}
                </div>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="cia-pair" data-single={vector || undefined}>
        <div className="cia-captioned">
          <span aria-hidden>Opacity</span>
          <Field
            label="Opacity"
            value={layer.style.opacity ?? "100%"}
            tokens={doc.tokens}
            kinds={["Opacity"]}
            unit="%"
            valid={(v) => CSS.supports("opacity", v)}
            onChange={(v) => style("opacity", v)}
          />
        </div>
        {!vector && (
          <>
            <div className="cia-captioned">
              <span aria-hidden>Corner radius</span>
              <Field
                label="Corner radius"
                value={radius}
                tokens={doc.tokens}
                kinds={["Radius"]}
                unit="px"
                valid={(v) => CSS.supports("border-radius", v)}
                onChange={setRadius}
              />
            </div>
            <IconButton
              label="Individual corners"
              aria-pressed={split}
              aria-expanded={split}
              onClick={() => setSplit(!split)}
            >
              <Scan />
            </IconButton>
          </>
        )}
      </div>
      {!vector && split && (
        <div className="cia-corners">
          {corners.map(([key, name]) => (
            <div className="cia-bare" data-corner={key} key={key}>
              <Field
                label={name + " radius"}
                value={layer.style["border" + key + "Radius"] ?? resolve(layer.style.borderRadius, doc.tokens)}
                tokens={doc.tokens}
                kinds={["Radius"]}
                unit="px"
                valid={(v) => CSS.supports(cssProperty("border" + key + "Radius"), v)}
                onChange={(v) => style("border" + key + "Radius", v)}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function PageAppearance({ page, doc, change }: { page: Page; doc: Document; change: Change }) {
  return (
    <section className="ce-section">
      <h3>Page</h3>
      <Field
        label="Background"
        value={page.background}
        tokens={doc.tokens}
        kinds={["Color"]}
        valid={(v) => CSS.supports("color", v)}
        onChange={(background) =>
          change((d) => ({
            ...d,
            pages: d.pages.map((p) => (p.id === page.id ? { ...p, background } : p)),
          }))
        }
      />
      <Field
        label="Background opacity"
        unit="%"
        kinds={["Opacity"]}
        tokens={doc.tokens}
        value={page.opacity ?? "100%"}
        valid={(v) => CSS.supports("opacity", v)}
        onChange={(opacity) =>
          change((d) => ({ ...d, pages: d.pages.map((p) => (p.id === page.id ? { ...p, opacity } : p)) }))
        }
      />
    </section>
  );
}
