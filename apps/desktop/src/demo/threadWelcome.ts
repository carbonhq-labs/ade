import { newLayer, type Document } from "@/components/canvases/document";

const layers = [
  { x: 0, y: 0, w: 720, h: 400, color: "#f7f6f3" },
  { x: 70, y: 68, w: 32, h: 32, r: 9, color: "#ff693f" },
  { x: 111, y: 69, text: "Forge", size: 22, color: "#2f2825" },
  { x: 70, y: 140, text: "Welcome to Forge", size: 40, color: "#2f2825" },
  { x: 70, y: 207, text: "Choose a project folder to start working.", size: 20, color: "#766b65" },
  { x: 70, y: 270, w: 193, h: 50, r: 13, color: "#2f2825" },
  { x: 94, y: 282, text: "+   Open a project", size: 18, color: "#ffffff" },
];

export const welcomeImage = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">' +
    layers.map(l => l.text
      ? `<text x="${l.x}" y="${l.y + l.size}" font-family="system-ui" font-size="${l.size}" font-weight="500" fill="${l.color}">${l.text}</text>`
      : `<rect x="${l.x}" y="${l.y}" width="${l.w}" height="${l.h}" rx="${l.r ?? 0}" fill="${l.color}"/>`
    ).join("") + "</svg>",
);

export function welcomeDocument(): Document {
  const frame = newLayer("Frame", "welcome", null, 0, 0);
  frame.name = "Welcome";
  const elements = layers.map((l, index) => {
    const layer = index ? newLayer(l.text ? "Text" : "Rectangle", "welcome", frame.id, l.x, l.y) : frame;
    layer.effects[0].fields.color = l.color;
    if (l.text) {
      layer.text = layer.name = l.text;
      Object.assign(layer.style, { width: "fit-content", fontSize: l.size + "px", fontWeight: "500" });
    } else {
      Object.assign(layer.style, { width: l.w + "px", height: l.h + "px", borderRadius: (l.r ?? 0) + "px" });
    }
    return layer;
  });
  return { version: 1, pages: [{ id: "welcome", name: "Welcome", background: "#c8c5bf" }], elements, tokens: [] };
}
