import type { ReactNode } from "react";
import AtomAvatar from "./AtomAvatar";
import AtomGlyph from "./AtomGlyph";
import { ATOM_COLORS, ATOM_LOOKS, atomColor, atomLook } from "./looks";

export default function AtomAppearance({ look, onChange, children }: { look: string; onChange: (look: string) => void; children?: ReactNode }) {
  const current = atomLook(look);
  const tint = atomColor(look);
  return (
    <div className="grid justify-items-center gap-3">
      <AtomAvatar look={look} presence="idle" size={88} />
      {children}
      <div role="group" aria-label="Avatar shape" className="grid grid-cols-6 gap-1">
        {ATOM_LOOKS.map(model => (
          <button key={model} type="button" aria-label={model} aria-pressed={model === current}
            onClick={() => onChange(tint ? model + "-" + tint : model)}
            className="grid size-9 place-items-center rounded-lg hover:bg-muted aria-pressed:ring-1 aria-pressed:ring-ring focus-visible:ring-2">
            <AtomGlyph model={model} color={tint && ATOM_COLORS[tint]} size={32} />
          </button>
        ))}
      </div>
      <div role="group" aria-label="Avatar color" className="flex flex-wrap justify-center gap-1">
        {Object.entries(ATOM_COLORS).map(([name, color]) => (
          <button type="button" key={name} aria-label={name} aria-pressed={tint === name}
            onClick={() => onChange(current + "-" + name)}
            className="grid size-7 place-items-center rounded-full aria-pressed:ring-1 aria-pressed:ring-ring focus-visible:ring-2">
            <span className="size-5 rounded-full border border-black/15" style={{ backgroundColor: color }} />
          </button>
        ))}
      </div>
    </div>
  );
}
