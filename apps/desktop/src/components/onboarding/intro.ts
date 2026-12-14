import { dots, orbDot, VIEWBOX } from "@/lib/orbDots";

export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export function ease(t: number) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

const orb = dots.map(({ c, r }) => {
  const p = orbDot(c, r);
  return { x: p.x / VIEWBOX - 0.5, y: p.y / VIEWBOX - 0.5, r: p.radius / VIEWBOX };
});

/// Sample the shipped SVG and the actual typeface on a consistent halftone grid.
function sample(image: HTMLImageElement, title: HTMLElement) {
  const canvas = document.createElement("canvas");
  canvas.width = 1320;
  canvas.height = 240;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  function ink(left: number, step: number) {
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const points = [];
    for (let x = left; x < canvas.width; x += step) {
      for (let y = 0; y < canvas.height; y += step) {
        if (data[4 * (y * canvas.width + x) + 3] > 100) points.push({ x, y });
      }
    }
    return points;
  }
  ctx.drawImage(image, 0, 0);
  const letters = ink(280, 7);
  const style = getComputedStyle(title);
  const size = parseFloat(style.fontSize);
  const scale = 3;
  const rect = title.getBoundingClientRect();
  canvas.width = Math.ceil(rect.width * scale);
  canvas.height = Math.ceil(rect.height * scale);
  ctx.font = `${style.fontWeight} ${size * scale}px ${style.fontFamily}`;
  ctx.letterSpacing = parseFloat(style.letterSpacing) * scale + "px";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(title.textContent!, canvas.width / 2, canvas.height / 2);
  const message = ink(0, Math.max(3, Math.round(size / 9))).map(({ x, y }) => ({
    x: rect.left + x / scale, y: rect.top + y / scale,
  }));
  return { letters, message, size };
}

export function paintIntro(canvas: HTMLCanvasElement, image: HTMLImageElement, title: HTMLElement) {
  const ctx = canvas.getContext("2d")!;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const ratio = Math.min(2, devicePixelRatio);
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  ctx.scale(ratio, ratio);
  const { letters, message, size } = sample(image, title);
  const span = Math.min(700, width * .72, height * 1.08);
  const scale = span / 1320;
  const diameter = Math.min(238, width * .46, height * .38);
  const cx = width / 2;
  const cy = height / 2;
  const count = Math.max(letters.length, message.length);
  const seeds = Array.from({ length: count }, (_, i) => {
    const start = orb[i % orb.length];
    const letter = letters[Math.floor(i * letters.length / count)];
    const end = message[Math.floor(i * message.length / count)];
    const lane = i % 9;
    const phase = lane * Math.PI * 2 / 9 + start.y * .62;
    return {
      start, end, phase, u: i / count,
      x: cx + (letter.x - 660) * scale,
      y: cy + (letter.y - 120) * scale,
      lag: lane * 14 + (i * 37 % 103),
    };
  });

  function dot(x: number, y: number, radius: number) {
    ctx.moveTo(x + radius, y);
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
  }

  return (ms: number) => {
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = getComputedStyle(canvas).color;
    const exit = ease((ms - 3050) / 490);
    const open = ease((ms - 440) / 340);
    const brand = ease((ms - 1730) / 260) * (1 - ease((ms - 2320) / 260));
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, diameter / 2 + open * width, 0, 2 * Math.PI);
    ctx.clip();
    ctx.globalAlpha = ease(ms / 160) * (1 - exit) * (1 - brand);
    ctx.beginPath();
    orb.forEach(({ x, y, r }, i) => {
      const t = ease((ms - 460 - (x + .5) * 170) / 960);
      const out = ease((ms - 2350 - (i * 37 % 147)) / 760);
      const arc = Math.sin(t * Math.PI);
      const d = mix(diameter, 240 * scale, t);
      const target = message[Math.floor(i * message.length / orb.length)];
      const px = cx + x * d - span * .40909 * t + arc * y * diameter * .55;
      const py = cy + y * d - arc * (x + .2) * diameter * .82;
      dot(mix(px, target.x, out), mix(py, target.y, out) - Math.sin(Math.PI * out) * 85, mix(d * r, size / 65, out));
    });
    ctx.fill();
    ctx.restore();

    if (brand > 0) {
      ctx.globalAlpha = brand;
      ctx.filter = document.documentElement.dataset.mode === "light" ? "none" : "invert(1)";
      ctx.drawImage(image, cx - span / 2, cy - 120 * scale, span, 240 * scale);
      ctx.filter = "none";
    }
    if (!open || brand === 1) return;
    ctx.globalAlpha = open * (1 - brand) * (1 - exit);
    ctx.beginPath();
    for (const p of seeds) {
      const t = ease((ms - 450 - p.lag - p.u * 280) / 960);
      const out = ease((ms - 2290 - p.lag - p.u * 210) / 760);
      const wave = Math.sin(Math.PI * t);
      const twist = p.phase + t * 4.2 + p.u * 2.4;
      const x = mix(cx + p.start.x * diameter, p.x, t) + wave * span * .19 * Math.cos(twist);
      const y = mix(cy + p.start.y * diameter, p.y, t) + wave * diameter * .82 * Math.sin(twist);
      const curl = Math.sin(Math.PI * out);
      const depth = 1 + .6 * Math.cos(twist);
      const r = mix(mix(1.05, 3 * scale, t) + wave * (depth - .8), size / 62, out);
      dot(mix(x, p.end.x, out) + curl * 38 * Math.sin(p.phase),
        mix(y, p.end.y, out) + curl * height * .14 * Math.cos(p.phase + p.u * 5), Math.max(.35, r));
    }
    ctx.fill();
  };
}
