// Writes one HTML group per poster for `carbon canvas layer html`. Atoms are inlined as the
// SVGs atom-svg.ts printed from the site's painter; colours bind to the canvas's tokens.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const here = new URL(".", import.meta.url).pathname;
const svg = (name, size) => readFileSync(`${here}atoms/${name}.svg`, "utf8")
  .replace("<svg ", `<svg width="${size}" height="${size}" `);
mkdirSync(`${here}groups`, { recursive: true });

const LIGHT = { paper: "paper", ink: "ink", rule: "rule", muted: "muted", accent: "carbon", dark: false };
const DARK = { paper: "night", ink: "night-ink", rule: "night-rule", muted: "night-muted", accent: "night-carbon", dark: true };
const FONT = `font-family:'Carbon Sans Variable'`;

const at = (x, y, w, h) => `position:absolute;left:${x}px;top:${y}px` + (w ? `;width:${w}px` : "") + (h ? `;height:${h}px` : "");
const dots = (t, x, y, w) => `<svg style="${at(x, y)}" width="${w}" height="4" viewBox="0 0 ${w} 4"><line x1="2" y1="2" x2="${w}" y2="2" stroke="var(--${t.rule})" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="0 9"/></svg>`;
const kicker = (t, x, y, size = 30) => `<p style="${at(x, y)};${FONT};font-size:${size}px;font-weight:480;letter-spacing:-0.01em;line-height:1.2;color:var(--${t.accent})">#MadeWithCarbon</p>`;
const head = (t, x, y, size, lines) => `<p style="${at(x, y)};${FONT};font-size:${size}px;font-weight:560;letter-spacing:-0.045em;line-height:0.92;color:var(--${t.ink});white-space:nowrap">${lines.join("<br>")}</p>`;
const sub = (t, x, y, size, w, text) => `<p style="${at(x, y, w)};${FONT};font-size:${size}px;font-weight:420;letter-spacing:-0.015em;line-height:1.22;color:var(--${t.ink})">${text}</p>`;
const foot = (t, x, y, w, size, left, right) => `<div style="${at(x, y, w)};display:flex;flex-direction:column;gap:${Math.round(size * 0.7)}px">
  <div style="width:${w}px;height:2px;background:var(--${t.rule})"></div>
  <div style="width:${w}px;display:flex;justify-content:space-between;align-items:flex-start">
  <p style="${FONT};font-size:${size}px;font-weight:440;letter-spacing:-0.01em;line-height:1.2;color:var(--${t.ink})">${left}</p>
  <p style="${FONT};font-size:${size}px;font-weight:440;letter-spacing:-0.01em;line-height:1.2;color:var(--${t.ink})">${right}</p></div></div>`;
const atom = (name, x, y, size) => `<div style="${at(x, y, size, size)};display:block">${svg(name, size)}</div>`;
const poster = (t, name, x, y, w, h, body) => `<div data-name="${name}" style="${at(x, y, w, h)};display:block;background:var(--${t.paper});overflow:hidden">${body}</div>`;

// Sizes are worked out here: the canvas importer takes no `flex: 1`, and one-sided borders become rule divs.
function window_(t, x, y, w, h, title, inner) {
  const iw = w - 4, ih = h - 4 - 56;
  return `<div style="${at(x, y, w, h)};border:2px solid var(--${t.ink});border-radius:22px;background:var(--${t.paper});overflow:hidden;display:flex;flex-direction:column">
    <div style="width:${iw}px;height:54px;display:flex;align-items:center;gap:10px;padding:0 22px">
      ${[0, 1, 2].map(() => `<div style="width:14px;height:14px;border-radius:7px;border:2px solid var(--${t.ink})"></div>`).join("")}<div style="width:14px;height:1px"></div>
      <p style="${FONT};font-size:20px;font-weight:460;color:var(--${t.muted})">${title}</p>
    </div><div style="width:${iw}px;height:2px;background:var(--${t.ink})"></div>${inner(iw, ih)}</div>`;
}

const gapDiv = (h) => `<div style="width:1px;height:${h}px"></div>`;
const vrule = (t, h) => `<div style="width:2px;height:${h}px;background:var(--${t.rule})"></div>`;
const bar = (t, w, tone = "rule") => `<div style="width:${w}px;height:12px;border-radius:6px;background:var(--${t[tone] ?? tone})"></div>`;
const sessions = (t, withSide) => (iw, ih) => {
  const sideW = withSide ? 220 : 0;
  const colW = Math.floor((iw - sideW - (withSide ? 2 : 0) - 4) / 3);
  const sb = (f, tone) => bar(t, Math.round((sideW - 44) * f), tone);
  const side = withSide ? `<div style="width:${sideW}px;height:${ih}px;padding:26px 22px;display:flex;flex-direction:column;gap:16px">
    ${sb(0.8, "ink")}${sb(0.64)}${sb(0.72)}${sb(0.5)}${sb(0.68)}</div>${vrule(t, ih)}` : "";
  const cb = (f, tone) => bar(t, Math.round((colW - 44) * f), tone);
  const cols = ["Claude Code", "Codex", "pi"].map((name, i) => `<div style="width:${colW}px;height:${ih}px;padding:22px;display:flex;flex-direction:column;gap:14px">
    <div style="display:flex;align-items:center;gap:12px">${svg(["carbon", "tripod", "pair"][i] + "-avatar", 44)}<p style="${FONT};font-size:20px;font-weight:500;color:var(--${t.ink})">${name}</p></div>
    ${cb(0.7, "ink")}${cb(0.92)}${cb(0.84)}${cb(0.6)}${gapDiv(4)}${cb(0.46, i === 0 ? "accent" : "ink")}${cb(0.88)}${cb(0.74)}</div>${i < 2 ? vrule(t, ih) : ""}`).join("");
  return `<div style="width:${iw}px;height:${ih}px;display:flex">${side}${cols}</div>`;
};
const placeholder = (t) => (iw, ih) => `<div style="width:${iw}px;height:${ih}px;display:flex;align-items:center;justify-content:center">
  <div style="border:2px solid var(--${t.rule});border-radius:999px;padding:10px 24px"><p style="${FONT};font-size:30px;font-weight:440;letter-spacing:-0.01em;color:var(--${t.muted})">Your project here</p></div></div>`;

const LOOKS = ["carbon", "pair", "elbow", "tripod", "tee", "compass", "spindle", "octa", "zigzag", "delta", "halo", "twin"];
const gallery = (t, x, y, cell, gapY) => `<div style="${at(x, y)};display:flex;flex-direction:column;gap:${gapY}px">${[0, 1, 2].map((row) => `
  <div style="display:flex">${LOOKS.slice(row * 4, row * 4 + 4).map((look, j) => { const i = row * 4 + j; return `
  <div style="width:${cell}px;display:flex;flex-direction:column;align-items:center">${svg(look + "-grid", cell)}
  <p style="${FONT};font-size:22px;font-weight:${i === 0 ? 520 : 460};color:var(--${i === 0 ? t.accent : t.muted})">${look[0].toUpperCase() + look.slice(1)}</p></div>`; }).join("")}</div>`).join("")}</div>`;

// Second, first, third from the left, each Atom standing on its step. `heights` and `sizes` are in place order.
const PODIUM = [{ place: 2, pose: "carbon-perch" }, { place: 1, pose: "carbon-front" }, { place: 3, pose: "carbon-lean" }];
function podium(t, x, base, step, heights, sizes) {
  return PODIUM.map(({ place, pose }, i) => {
    const h = heights[place - 1], size = sizes[place - 1], left = x + i * step;
    const first = place === 1;
    // The Atom art carries air around it, so it overlaps its step a little to stand on it.
    return `${atom(pose, left + (step - size) / 2, base - h - size + Math.round(size * 0.2), size)}
    <div style="${at(left, base - h, step, h)};display:flex;align-items:center;justify-content:center;background:var(--${first ? t.accent : t.paper});border:2px solid var(--${first ? t.accent : t.ink})">
      <p style="${FONT};font-size:${Math.round(step * 0.42)}px;font-weight:560;letter-spacing:-0.04em;line-height:1;color:var(--${first ? t.paper : t.ink})">${place}</p></div>`;
  }).join("");
}
const PRIZES = [["#1", "Carbon merch + $100"], ["#2", "Carbon Sweatshirt + Cap"], ["#3", "Carbon T-shirt"]];
const prizes = (t, x, y, size, gap) => `<div style="${at(x, y)};display:flex;flex-direction:column;gap:${gap}px">${PRIZES.map(([rank, prize]) => `
  <div style="display:flex;align-items:baseline;gap:${Math.round(size * 0.6)}px">
    <p style="${FONT};width:${Math.round(size * 1.8)}px;font-size:${size}px;font-weight:520;letter-spacing:-0.01em;line-height:1.2;color:var(--${t.accent})">${rank}</p>
    <p style="${FONT};font-size:${size}px;font-weight:440;letter-spacing:-0.015em;line-height:1.2;color:var(--${t.ink})">${prize}</p></div>`).join("")}</div>`;

// Landscape 1920×1080 in a row at y=0, portrait 1080×1350 below at y=1240.
const L = (t, name, x, body) => poster(t, name, x, 0, 1920, 1080, body);
const Pp = (t, name, x, body) => poster(t, name, x, 1240, 1080, 1350, body);
const sfx = (t) => (t.dark ? "-dark" : "");

const groups = {
  "open-l": (t) => L(t, `Open call${t.dark ? " dark" : ""} · 16:9`, t.dark ? 8320 : 0, `
    ${atom("carbon-front" + sfx(t), 110, 90, 820)}
    ${kicker(t, 1000, 250)}${head(t, 992, 300, 176, ["Made with", "Carbon."])}
    ${dots(t, 1000, 640, 920)}${sub(t, 1000, 676, 44, 800, "Show us what you make with it.")}
    ${foot(t, 96, 948, 1728, 32, "What you built · Your Atom · Your setup", "carbonhq.sh")}`),
  "open-p": (t) => Pp(t, `Open call${t.dark ? " dark" : ""} · 4:5`, t.dark ? 4960 : 0, `
    ${atom("carbon-front" + sfx(t), 150, 30, 900)}
    ${kicker(t, 72, 812)}${head(t, 66, 858, 168, ["Made with", "Carbon."])}
    ${foot(t, 72, 1236, 936, 28, "Show us what you make.", "carbonhq.sh")}`),
  "built-l": (t) => L(t, "What you built · 16:9", 2080, `
    ${window_(t, 110, 250, 860, 600, "your-project.dev", placeholder(t))}
    ${atom("carbon-perch", 690, 24, 440)}
    ${kicker(t, 1120, 262)}${head(t, 1112, 312, 132, ["Built it", "with Carbon?", "Show us."])}
    ${dots(t, 1120, 712, 800)}${sub(t, 1120, 744, 36, 700, "Post it with #MadeWithCarbon. Builds land on the Showcase at carbonhq.sh.")}
    ${foot(t, 96, 948, 1728, 32, "Apps, sites, designs, tools", "carbonhq.sh/showcase")}`),
  "built-p": (t) => Pp(t, "What you built · 4:5", 1240, `
    ${window_(t, 72, 250, 936, 560, "your-project.dev", placeholder(t))}
    ${atom("carbon-perch", 640, 20, 400)}
    ${kicker(t, 72, 900)}${head(t, 66, 946, 112, ["Built it with", "Carbon? Show us."])}
    ${foot(t, 72, 1236, 936, 28, "Apps, sites, designs, tools", "carbonhq.sh/showcase")}`),
  "atom-l": (t) => L(t, "Your Atom · 16:9", 4160, `
    ${gallery(t, 80, 96, 232, 4)}
    ${kicker(t, 1120, 262)}${head(t, 1112, 312, 164, ["Show us", "your Atom."])}
    ${dots(t, 1120, 640, 800)}${sub(t, 1120, 676, 40, 700, "Its shape, its name, the job you gave it.")}
    ${foot(t, 96, 948, 1728, 32, "Atoms, always on inside Carbon", "carbonhq.sh")}`),
  "atom-p": (t) => Pp(t, "Your Atom · 4:5", 2480, `
    ${gallery(t, 60, 24, 240, 0)}
    ${kicker(t, 72, 890)}${head(t, 66, 936, 140, ["Show us", "your Atom."])}
    ${foot(t, 72, 1236, 936, 28, "Its shape, its name, its job.", "carbonhq.sh")}`),
  "setup-l": (t) => L(t, "Your setup · 16:9", 6240, `
    ${window_(t, 96, 140, 1000, 700, "Carbon", sessions(t, true))}
    ${atom("carbon-lean", 880, 560, 400)}
    ${kicker(t, 1330, 262)}${head(t, 1322, 312, 112, ["Show us", "your setup."])}
    ${dots(t, 1330, 560, 590)}${sub(t, 1330, 596, 36, 540, "Screenshot your sessions, your theme, your crew.")}
    ${foot(t, 96, 948, 1728, 32, "One window, every agent", "carbonhq.sh")}`),
  "setup-p": (t) => Pp(t, "Your setup · 4:5", 3720, `
    ${window_(t, 72, 96, 936, 640, "Carbon", sessions(t, false))}
    ${atom("carbon-lean", 680, 520, 380)}
    ${kicker(t, 72, 870)}${head(t, 66, 916, 150, ["Show us", "your setup."])}
    ${foot(t, 72, 1236, 936, 28, "Sessions side by side. Screenshot it.", "carbonhq.sh")}`),
  "rewards-l": (t) => L(t, "Rewards · 16:9", 10400, `
    ${podium(t, 160, 860, 260, [340, 240, 170], [340, 260, 240])}
    ${kicker(t, 1110, 200)}${head(t, 1102, 250, 150, ["The most", "viral win."])}
    ${dots(t, 1110, 570, 810)}${prizes(t, 1110, 610, 40, 14)}
    ${foot(t, 96, 948, 1728, 32, "Ends December 31", "carbonhq.sh")}`),
  "rewards-p": (t) => Pp(t, "Rewards · 4:5", 6200, `
    ${podium(t, 150, 650, 260, [300, 220, 150], [300, 230, 210])}
    ${kicker(t, 72, 730)}${head(t, 66, 776, 128, ["The most", "viral win."])}
    ${dots(t, 72, 1040, 1008)}${prizes(t, 72, 1068, 32, 8)}
    ${foot(t, 72, 1236, 936, 28, "Ends December 31", "carbonhq.sh")}`),
};

for (const [id, make] of Object.entries(groups)) writeFileSync(`${here}groups/${id}.html`, make(LIGHT));
writeFileSync(`${here}groups/open-dark-l.html`, groups["open-l"](DARK));
writeFileSync(`${here}groups/open-dark-p.html`, groups["open-p"](DARK));
