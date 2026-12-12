import { inflateSync } from "node:zlib";

/**
 * Reads the pages of a PDF written by Chromium (Skia): each page's size in points, the text its
 * glyphs spell, the largest text as printed in points, and whether anything on it is painted
 * through a soft mask, which is how Skia writes a background clipped to text. Covers Skia's plain
 * objects only, not every PDF.
 */
export function pdfPages(bytes) {
  const source = bytes.toString("latin1");
  if (source.includes("/ObjStm")) throw Error("Compressed object streams are not supported");
  const objects = new Map();
  for (const match of source.matchAll(/(\d+) 0 obj\b/g)) {
    const start = match.index + match[0].length;
    const end = source.indexOf("endobj", start);
    const body = source.slice(start, end);
    const at = body.search(/stream\r?\n/);
    let stream;
    if (at >= 0) {
      const from = start + body.indexOf("\n", at) + 1;
      const raw = bytes.subarray(from, start + body.lastIndexOf("endstream"));
      stream = /\/FlateDecode/.test(body.slice(0, at)) ? inflateSync(raw).toString("latin1") : raw.toString("latin1");
    }
    objects.set(match[1], { dict: at >= 0 ? body.slice(0, at) : body, stream });
  }
  const ref = (text, key) => text.match(new RegExp(`/${key}\\s+(\\d+) 0 R`))?.[1];
  const object = (id) => objects.get(id) ?? { dict: "" };
  // A resource dictionary is inline or a reference; its entries map a name to an object id.
  const entries = (dict, key) => {
    const own = ref(dict, key);
    const inline = own ? object(own).dict : dict.match(new RegExp(`/${key}\\s*<<([^>]*)>>`))?.[1] ?? "";
    return new Map([...inline.matchAll(/\/([\w.+-]+)\s+(\d+) 0 R/g)].map(m => [m[1], m[2]]));
  };
  const resources = (dict) => {
    const id = ref(dict, "Resources");
    return id ? object(id).dict : dict.match(/\/Resources\s*(<<[\s\S]*>>)/)?.[1] ?? "";
  };
  const unicode = new Map();
  function cmap(fontId) {
    if (unicode.has(fontId)) return unicode.get(fontId);
    const map = new Map();
    const { dict } = object(fontId);
    // Type0 fonts take two bytes a glyph; Skia writes variable fonts as Type3, one byte a glyph.
    map.width = /\/Subtype\s*\/Type0/.test(dict) ? 4 : 2;
    const text = object(ref(dict, "ToUnicode") ?? "").stream ?? "";
    const chars = (hex) => String.fromCharCode(...hex.match(/..../g).map(h => parseInt(h, 16)));
    for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
      for (const m of block[1].matchAll(/<(\w+)>\s*<(\w+)>/g)) map.set(parseInt(m[1], 16), chars(m[2]));
    for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
      for (const m of block[1].matchAll(/<(\w+)>\s*<(\w+)>\s*<(\w+)>/g))
        for (let g = parseInt(m[1], 16), u = parseInt(m[3], 16); g <= parseInt(m[2], 16); g++, u++)
          map.set(g, String.fromCharCode(u));
    unicode.set(fontId, map);
    return map;
  }
  const num = "(-?[\\d.]+)\\s+";
  const ops = new RegExp([
    `\\/([\\w.+-]+)\\s+${num}Tf`, "\\/([\\w.+-]+)\\s+Do", "\\/([\\w.+-]+)\\s+gs",
    "(\\[[^\\]]*\\]\\s*TJ|<[0-9A-Fa-f]*>\\s*Tj)", `${num.repeat(6)}(cm|Tm)`, "(?<![\\w/])([qQ])(?!\\w)",
  ].join("|"), "g");
  // Only how much each matrix scales matters here, so a matrix is kept as its area factor.
  const factor = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  function walk(stream, dict, out, scale) {
    const fonts = entries(dict, "Font"), forms = entries(dict, "XObject"), states = entries(dict, "ExtGState");
    const saved = [];
    let font, size = 0, text = 1;
    for (const m of stream.matchAll(ops)) {
      if (m[1]) [font, size] = [cmap(fonts.get(m[1])), +m[2]];
      else if (m[3] && forms.has(m[3])) {
        const form = object(forms.get(m[3]));
        const matrix = form.dict.match(/\/Matrix\s*\[([^\]]*)\]/)?.[1].trim().split(/\s+/).map(Number);
        if (form.stream) walk(form.stream, resources(form.dict) || dict, out, scale * (matrix ? factor(matrix) : 1));
      } else if (m[4] && /\/SMask\s*<</.test(object(states.get(m[4])).dict)) out.masked = true;
      else if (m[5]) {
        let shown = "";
        for (const hex of m[5].matchAll(/<([0-9A-Fa-f]*)>/g))
          shown += (hex[1].match(new RegExp(`.{${font?.width ?? 4}}`, "g")) ?? []).map(h => font?.get(parseInt(h, 16)) ?? "").join("");
        if (/-\d{3,}/.test(m[5])) shown += " ";
        out.text += shown;
        if (shown.trim()) out.largestText = Math.max(out.largestText, size * text * scale);
      } else if (m[12] === "cm") scale *= factor(m.slice(6, 12).map(Number));
      else if (m[12] === "Tm") text = factor(m.slice(6, 12).map(Number));
      else if (m[13] === "q") saved.push(scale);
      else if (m[13] === "Q") scale = saved.pop() ?? scale;
    }
  }
  const pages = [];
  (function kids(id) {
    const { dict } = object(id);
    if (/\/Type\s*\/Page\b/.test(dict)) {
      const box = dict.match(/\/MediaBox\s*\[([^\]]*)\]/)[1].trim().split(/\s+/).map(Number);
      const out = { width: box[2] - box[0], height: box[3] - box[1], text: "", largestText: 0, masked: false };
      const contents = dict.match(/\/Contents\s*(\[[^\]]*\]|\d+ 0 R)/)[1];
      for (const c of contents.matchAll(/(\d+) 0 R/g)) walk(object(c[1]).stream ?? "", resources(dict), out, 1);
      out.text = out.text.replace(/\s+/g, " ").trim();
      pages.push(out);
    } else for (const kid of dict.match(/\/Kids\s*\[([^\]]*)\]/)?.[1].matchAll(/(\d+) 0 R/g) ?? []) kids(kid[1]);
  })(ref(object(ref(source, "Root")).dict, "Pages"));
  return pages;
}
