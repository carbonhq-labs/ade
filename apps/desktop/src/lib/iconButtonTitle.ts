import { parseSync } from "vite";

/// An icon button named with the HTML `title` attribute.
export type IconButtonTitle = { line: number; tag: string };

type Node = { type: string; start: number; end: number; [key: string]: unknown };

/// Icon-sized `<Button>` tags that set `title`.
///
/// `title` is for text the layout truncates. A control's name goes on
/// `aria-label`, and the hover text goes in `Tooltip`. See DESIGN.md.
export function iconButtonsUsingTitle(source: string, filename = "source.tsx"): IconButtonTitle[] {
  // A real parser, because a text scan cannot tell `//` in JSX text
  // (`<p>https://…</p>`) or an apostrophe (`Don't`) from JS syntax.
  const { program, errors } = parseSync(filename, source, { lang: "tsx" });
  if (errors.length > 0) {
    // Returning nothing here would pass a file the guard never read.
    throw new Error(`${filename}: ${errors[0].message}`);
  }
  const found: IconButtonTitle[] = [];
  walk(program as unknown as Node, (node) => {
    if (node.type !== "JSXOpeningElement" || !isButton(node.name)) return;
    const attributes = (node.attributes as Node[]).filter((a) => a.type === "JSXAttribute");
    const size = attributes.find((a) => attributeName(a) === "size");
    if (!size || !isIconSize(size.value as Node | null)) return;
    if (!attributes.some((a) => attributeName(a) === "title")) return;
    found.push({
      line: source.slice(0, node.start).split("\n").length,
      tag: source.slice(node.start, node.end),
    });
  });
  return found;
}

function walk(value: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit);
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (typeof (value as Node).type === "string") visit(value as Node);
  for (const child of Object.values(value)) walk(child, visit);
}

function isButton(name: unknown): boolean {
  const node = name as Node;
  return node.type === "JSXIdentifier" && node.name === "Button";
}

function attributeName(attribute: Node): string | null {
  const name = attribute.name as Node;
  return name.type === "JSXIdentifier" ? (name.name as string) : null;
}

/// `size="icon"`, `size="icon-sm"`, `size={"icon"}` and the like.
function isIconSize(value: Node | null): boolean {
  if (!value) return false;
  const inner = value.type === "JSXExpressionContainer" ? (value.expression as Node) : value;
  if (inner.type === "Literal") return typeof inner.value === "string" && inner.value.startsWith("icon");
  if (inner.type === "TemplateLiteral" && (inner.expressions as Node[]).length === 0) {
    const quasi = (inner.quasis as Node[])[0];
    return ((quasi.value as { cooked: string | null }).cooked ?? "").startsWith("icon");
  }
  return false;
}
