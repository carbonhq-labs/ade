// Agents read a canvas as the JSX `export-jsx` writes and write it back through `layer html`.
// This turns that JSX into the HTML the importer reads. Attribute and child expressions must
// be literals: the source comes from an agent, so nothing in it is ever evaluated.

// React's own list, so a number reads here the way it renders in React.
const unitless = new Set([
  "animationIterationCount", "aspectRatio", "columnCount", "columns", "flex", "flexGrow", "flexShrink", "flexOrder",
  "fontWeight", "gridArea", "gridColumn", "gridColumnEnd", "gridColumnStart", "gridRow", "gridRowEnd", "gridRowStart",
  "lineClamp", "lineHeight", "opacity", "order", "orphans", "scale", "tabSize", "widows", "zIndex", "zoom",
  "fillOpacity", "floodOpacity", "stopOpacity", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "strokeOpacity", "strokeWidth",
]);
const svgNames = {
  strokeWidth: "stroke-width", strokeLinecap: "stroke-linecap", strokeLinejoin: "stroke-linejoin",
  strokeDasharray: "stroke-dasharray", strokeDashoffset: "stroke-dashoffset", strokeOpacity: "stroke-opacity",
  strokeMiterlimit: "stroke-miterlimit", fillOpacity: "fill-opacity", fillRule: "fill-rule", clipRule: "clip-rule",
  stopColor: "stop-color", stopOpacity: "stop-opacity", xlinkHref: "xlink:href", xmlnsXlink: "xmlns:xlink",
  className: "class", htmlFor: "for",
};

/** Whether markup handed to `layer html` is JSX rather than HTML. */
export function isJsx(markup) {
  return /^\s*(?:import|export|function|const)\b/.test(markup) || /\s[\w:-]+=\{/.test(markup) || />\s*\{/.test(markup);
}

/** Converts one JSX element, or a module whose default export returns one, into HTML. */
export function jsxToHtml(source) {
  let i = 0;
  const fail = (message) => {
    const line = source.slice(0, i).split("\n").length;
    throw Error("JSX line " + line + ": " + message);
  };
  const peek = (s) => source.startsWith(s, i);
  function space() {
    for (;;) {
      const before = i;
      while (i < source.length && /\s/.test(source[i])) i++;
      if (peek("//")) i = source.indexOf("\n", i) < 0 ? source.length : source.indexOf("\n", i);
      else if (peek("/*")) {
        const end = source.indexOf("*/", i + 2);
        if (end < 0) fail("Unclosed comment.");
        i = end + 2;
      }
      if (i === before) return;
    }
  }
  function expect(s) {
    space();
    if (!peek(s)) fail("Expected " + s);
    i += s.length;
  }

  function string(quote) {
    let out = "";
    i++;
    while (i < source.length && source[i] !== quote) {
      let c = source[i++];
      if (quote === "`" && c === "$" && source[i] === "{") fail("Template expressions are not allowed.");
      if (c === "\\") {
        c = source[i++];
        const simple = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };
        const hex = (digits) => {
          const code = /^[\da-f]+$/i.test(digits) ? parseInt(digits, 16) : NaN;
          if (!(code <= 0x10ffff)) fail("Invalid escape: \\" + c + digits);
          return String.fromCodePoint(code);
        };
        if (c in simple) out += simple[c];
        else if (c === "x") { out += hex(source.slice(i, i + 2)); i += 2; }
        else if (c === "u" && source[i] === "{") {
          const end = source.indexOf("}", i);
          if (end < 0) fail("Invalid escape: \\u{");
          out += hex(source.slice(i + 1, end));
          i = end + 1;
        } else if (c === "u") { out += hex(source.slice(i, i + 4)); i += 4; }
        else if (c === "\n") continue;
        else out += c;
      } else {
        if (c === "\n" && quote !== "`") fail("Unterminated string.");
        out += c;
      }
    }
    if (source[i] !== quote) fail("Unterminated string.");
    i++;
    return out;
  }

  /** A JavaScript literal: string, number, boolean, null, or an object or array of literals. */
  function literal(depth = 0) {
    if (depth > 32) fail("Values nest too deeply.");
    space();
    const c = source[i];
    if (c === '"' || c === "'" || c === "`") return string(c);
    if (c === "{" || c === "[") {
      const object = c === "{";
      const value = object ? {} : [];
      i++;
      for (;;) {
        space();
        if (source[i] === (object ? "}" : "]")) { i++; return value; }
        if (object) {
          let key;
          if (source[i] === '"' || source[i] === "'") key = string(source[i]);
          else {
            const match = /^[A-Za-z_$][\w$]*|^\d+/.exec(source.slice(i, i + 256));
            if (!match) fail("Expected a property name.");
            key = match[0];
            i += key.length;
          }
          expect(":");
          value[key] = literal(depth + 1);
        } else value.push(literal(depth + 1));
        space();
        if (source[i] === ",") i++;
        else if (source[i] !== (object ? "}" : "]")) fail("Expected , in a literal.");
      }
    }
    const match = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|^(?:true|false|null|undefined)\b/.exec(source.slice(i, i + 64));
    if (!match) fail("Only literal values are allowed: " + JSON.stringify(source.slice(i, i + 24)));
    i += match[0].length;
    const word = match[0];
    return word === "true" ? true : word === "false" ? false : word === "null" || word === "undefined" ? null : Number(word);
  }

  /** Braced child: a string or number literal, or a comment alone. */
  function braced() {
    i++;
    space();
    if (source[i] === "}") { i++; return null; }
    const value = literal();
    expect("}");
    if (value === null || value === true || value === false) return null;
    if (typeof value !== "string" && typeof value !== "number") fail("A child expression must be a string.");
    return { text: String(value), literal: true };
  }

  // JSX drops whitespace-only lines and joins the rest of a text run with single spaces.
  function jsxText(raw) {
    const lines = raw.split(/\r\n|\n|\r/);
    if (lines.length === 1) return raw;
    return lines
      .map((line, n) => {
        let s = line;
        if (n) s = s.replace(/^[ \t]+/, "");
        if (n < lines.length - 1) s = s.replace(/[ \t]+$/, "");
        return s;
      })
      .filter((s) => s)
      .join(" ");
  }

  function element(depth) {
    if (depth > 64) fail("Elements nest too deeply.");
    expect("<");
    if (source[i] === ">") fail("Fragments are not supported. Wrap sibling elements in one div.");
    const match = /^[A-Za-z][\w.:-]*/.exec(source.slice(i, i + 256));
    if (!match) fail("Expected a tag name.");
    const name = match[0];
    i += name.length;
    const attrs = [];
    for (;;) {
      space();
      if (peek("/>")) { i += 2; return { name, attrs, children: [] }; }
      if (source[i] === ">") { i++; break; }
      if (source[i] === "{") fail("Spread attributes are not supported.");
      const attr = /^[A-Za-z_:][\w:.-]*/.exec(source.slice(i, i + 256));
      if (!attr) fail("Expected an attribute.");
      i += attr[0].length;
      space();
      let value = true, quoted = null;
      if (source[i] === "=") {
        i++;
        space();
        if (source[i] === '"' || source[i] === "'") {
          const quote = source[i];
          const end = source.indexOf(quote, i + 1);
          if (end < 0) fail("Unterminated attribute.");
          quoted = source.slice(i + 1, end);
          i = end + 1;
        } else if (source[i] === "{") {
          i++;
          value = literal();
          expect("}");
        } else fail("Expected an attribute value.");
      }
      attrs.push({ name: attr[0], value, quoted });
    }
    const children = [];
    for (;;) {
      if (i >= source.length) fail("Unclosed <" + name + ">.");
      if (peek("</")) {
        i += 2;
        space();
        if (!peek(name)) fail("Expected </" + name + ">.");
        i += name.length;
        expect(">");
        return { name, attrs, children };
      }
      if (source[i] === "<") children.push(element(depth + 1));
      else if (source[i] === "{") {
        const child = braced();
        if (child) children.push(child);
      } else {
        const end = source.slice(i).search(/[<{]/);
        const raw = source.slice(i, end < 0 ? source.length : i + end);
        i += raw.length;
        const text = jsxText(raw);
        if (text.trim() || !/[\n\r]/.test(raw)) children.push({ text, literal: false });
      }
    }
  }

  space();
  if (peek("<")) {
    const root = element(0);
    space();
    if (i < source.length) fail("Provide one JSX element per call. Wrap sibling elements in a div.");
    return html(root);
  }
  function take(pattern) {
    space();
    const match = pattern.exec(source.slice(i));
    if (!match) return false;
    i += match[0].length;
    return true;
  }
  while (take(/^import\b/)) {
    take(/^[a-z_$][\w$]*\s+from\b/i);
    space();
    if (!peek('"') && !peek("'")) fail("Expected an import path.");
    string(source[i]);
    take(/^;/);
  }
  if (!take(/^export\s+default\s+function(?:\s+[a-z_$][\w$]*)?\s*\(\s*\)\s*\{/i) || !take(/^return\b/))
    fail("Use one JSX element or an export default function that returns it directly.");
  const wrapped = take(/^\(/);
  space();
  const root = element(0);
  if (wrapped) expect(")");
  take(/^;/);
  expect("}");
  take(/^;/);
  space();
  if (i < source.length) fail("Use one JSX element or an export default function that returns it directly.");
  return html(root);
}

const voids = new Set(["br", "img", "hr", "wbr", "source", "track"]);
const escapeText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const kebab = (key) => (key.startsWith("--") ? key : key.replace(/^(Webkit|Moz|ms)(?=[A-Z])/, (prefix) => "-" + prefix.toLowerCase()).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()).toLowerCase());

function css(style) {
  if (!style || typeof style !== "object" || Array.isArray(style)) throw Error("style takes an object of CSS properties.");
  return Object.entries(style)
    .filter(([, v]) => v !== null && v !== "" && v !== false)
    .map(([k, v]) => {
      if (typeof v === "object") throw Error("Style " + k + " must be a string or number.");
      const value = typeof v === "number" && v !== 0 && !unitless.has(k) && !k.startsWith("--") ? v + "px" : String(v);
      return kebab(k) + ": " + value;
    })
    .join("; ");
}

function html(node) {
  if ("text" in node) return node.literal ? node.text.split("\n").map(escapeText).join("<br>") : node.text;
  // A component stands for a React layer, which only an existing layer's id can bring back.
  if (/^[A-Z]/.test(node.name) || node.name.includes(".")) return '<canvas-component data-component="' + escapeAttr(node.name) + '"></canvas-component>';
  const attrs = node.attrs
    .map(({ name, value, quoted }) => {
      const key = svgNames[name] ?? name;
      // A quoted JSX attribute is HTML already: entities decode the same way in both.
      if (quoted !== null) return " " + key + '="' + quoted.replace(/"/g, "&quot;").replace(/</g, "&lt;") + '"';
      if (value === null || value === false) return "";
      if (name === "style" && typeof value === "object") return ' style="' + escapeAttr(css(value)) + '"';
      if (value === true) return " " + key;
      if (typeof value === "object") throw Error("Attribute " + name + " must be a string or number.");
      return " " + key + '="' + escapeAttr(String(value)) + '"';
    })
    .join("");
  if (voids.has(node.name)) return "<" + node.name + attrs + ">";
  return "<" + node.name + attrs + ">" + node.children.map(html).join("") + "</" + node.name + ">";
}
