// Wildcard matching with a single backtracking position for the most recent star.
function matchesGlob(name, pattern) {
  const chars = Array.from(name), glob = Array.from(pattern);
  let i = 0, j = 0, star = -1, retry = 0;
  while (i < chars.length) {
    if (glob[j] === "*") {
      star = j++;
      retry = i;
    } else if (glob[j] === "?" || glob[j] === chars[i]) {
      i++;
      j++;
    } else if (star >= 0) {
      j = star + 1;
      i = ++retry;
    } else return false;
  }
  while (glob[j] === "*") j++;
  return j === glob.length;
}

export function layerStructure(doc, a) {
  const layers = new Map(), children = new Map();
  for (const layer of doc.elements) {
    layers.set(layer.id, layer);
    if (!children.has(layer.parent)) children.set(layer.parent, []);
    children.get(layer.parent).push(layer);
  }
  const get = id => {
    const layer = layers.get(id);
    if (!layer) throw Error("Unknown layer: " + id);
    return layer;
  };
  const direct = id => children.get(id) ?? [];
  function summary(layer) {
    const { id, name, kind, style } = layer;
    const result = { id, name, kind, width: style.width, height: style.height, childCount: direct(id).length };
    if (kind === "Text") result.text = Array.from((layer.text ?? "").slice(0, 160)).slice(0, 80).join("");
    return result;
  }
  if (a.page != null && !doc.pages.some(page => page.id === a.page)) throw Error("Unknown page: " + a.page);
  if (a.op === "info") {
    const layer = get(a.id);
    return { ...layer, parent: layer.parent ?? null, children: direct(layer.id).map(child => child.id) };
  }
  const inPage = layer => a.page == null || layer.page === a.page;
  if (a.op === "list") return direct(get(a.parent).id).filter(inPage).map(summary);
  const root = a.id ?? a.within;
  const roots = root != null ? [get(root)] : doc.elements.filter(layer => !layer.parent);
  const stack = roots.filter(inPage).reverse().map(layer => ({ layer, depth: 0 }));
  const rows = [];
  while (stack.length) {
    const { layer, depth } = stack.pop();
    if (a.op === "tree") {
      rows.push({ ...summary(layer), page: layer.page, depth });
      if (a.depth != null && depth >= a.depth) continue;
    } else if ((a.kind == null || layer.kind === a.kind)
        && (a.name == null || matchesGlob(layer.name, a.name))
        && (a.text == null || (layer.kind === "Text" && layer.text.includes(a.text)))) {
      const parentPath = [];
      for (let parent = layer.parent; parent; parent = get(parent).parent) {
        const { id, name } = get(parent);
        parentPath.push({ id, name });
      }
      rows.push({ ...summary(layer), page: layer.page, parentPath: parentPath.reverse() });
    }
    const nested = direct(layer.id);
    for (let i = nested.length - 1; i >= 0; i--) stack.push({ layer: nested[i], depth: depth + 1 });
  }
  return rows;
}
