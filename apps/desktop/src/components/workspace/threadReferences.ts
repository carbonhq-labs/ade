import { FILE_PATH_CLASS, REHYPE_PLUGINS_WITH_FILE_PATHS, type HastNode } from "@/lib/markdownPlugins";

export const shorthand = "#thread-ref=";
const candidates = /(?<![\w/#-])(?:(?:[\w.-]+\/)?[\w.-]+#\d+|#\d+|[a-f\d]{7,40})(?![\w/#-])/gi;

export function linkReferences(node: HastNode) {
  if (!node.children || /^(a|pre|code|script|style|kbd|samp)$/.test(node.tagName ?? "")) return;
  if (String(node.properties?.className).includes(FILE_PATH_CLASS)) return;
  node.children = node.children.flatMap((child): HastNode[] => {
    if (child.type !== "text" || !child.value) {
      linkReferences(child);
      return [child];
    }
    const parts: HastNode[] = [];
    let at = 0;
    for (const { 0: label, index } of child.value.matchAll(candidates)) {
      if (index > at) parts.push({ type: "text", value: child.value.slice(at, index) });
      parts.push({ type: "element", tagName: "a", properties: { href: shorthand + label },
        children: [{ type: "text", value: label }] });
      at = index + label.length;
    }
    if (!at) return [child];
    if (at < child.value.length) parts.push({ type: "text", value: child.value.slice(at) });
    return parts;
  });
}

export const threadPlugins = [...REHYPE_PLUGINS_WITH_FILE_PATHS!, () => linkReferences];
