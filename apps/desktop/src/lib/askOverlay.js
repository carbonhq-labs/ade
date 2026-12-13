// Shared by Canvas and Browser Ask. In the browser, click to annotate the
// element under the pointer, drag to annotate an area. Everything it tells
// Carbon goes out as one `console.log` line prefixed `__carbon_annotate__`;
// Carbon answers a crop request by calling `window.__carbonAnnotate.shot`.
// `window.__carbonAnnotateInit` carries what was already saved, so a reload
// or a navigation keeps the list and draws the markers made on this URL.
//
// Built without innerHTML and styled through a constructed sheet, since a
// page's Trusted Types or CSP would refuse both of the shorter routes.
function mountAsk(surface) {
  const init = surface?.init ?? window.__carbonAnnotateInit ?? { items: [] };
  if (!surface) {
    delete window.__carbonAnnotateInit;
    window.__carbonAnnotate?.stop();
  }
  const board = surface?.board;
  const events = board ?? window;
  const viewport = () => board ? { width: board.clientWidth, height: board.clientHeight } : { width: innerWidth, height: innerHeight };
  const origin = () => board?.getBoundingClientRect() ?? { left: 0, top: 0 };
  const point = (ev) => {
    const { left, top } = origin();
    return { x: ev.clientX - left, y: ev.clientY - top };
  };

  const say = surface?.onMessage ?? ((message) => console.log("__carbon_annotate__" + JSON.stringify(message)));
  const BLUE = "#2f6feb";

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .layer { position: fixed; inset: 0; pointer-events: none; font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif; color: #ececec; }
    .hover { position: fixed; display: none; border: 1.5px solid ${BLUE}; background: rgba(47,111,235,.08); border-radius: 3px; }
    .drag, .sel { position: fixed; display: none; border: 1.5px dashed ${BLUE}; background: rgba(47,111,235,.06); }
    .marker { position: fixed; width: 24px; height: 24px; margin-top: -24px; border-radius: 50% 50% 50% 2px; background: ${BLUE}; color: #fff; border: 1.5px solid rgba(255,255,255,.9); box-shadow: 0 2px 6px rgba(0,0,0,.35); font-size: 11px; font-weight: 600; display: flex; align-items: center; justify-content: center; pointer-events: auto; cursor: pointer; }
    .marker:hover { filter: brightness(1.12); }
    .comment { position: fixed; display: none; width: 300px; align-items: flex-end; gap: 4px; padding: 6px 6px 6px 14px; border-radius: 22px; background: #1f1f1f; border: 1px solid rgba(255,255,255,.08); box-shadow: 0 8px 24px rgba(0,0,0,.4); pointer-events: auto; cursor: default; }
    textarea { flex: 1; min-width: 0; height: 28px; max-height: 120px; padding: 5px 0; border: 0; outline: 0; resize: none; background: transparent; color: #ececec; font: inherit; cursor: text; }
    textarea::placeholder { color: #8a8a8a; }
    button { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; cursor: pointer; color: #e6e6e6; }
    button:disabled { opacity: .35; cursor: default; }
    button svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .round { width: 28px; height: 28px; border-radius: 50%; }
    .round svg { width: 16px; height: 16px; }
    .submit { background: #e8e8e8; color: #111; }
    .submit:disabled { background: rgba(255,255,255,.14); color: #ddd; opacity: 1; }
    .ghost:hover:not(:disabled) { background: rgba(255,255,255,.08); }
    .bar { position: fixed; display: flex; align-items: center; gap: 2px; height: 44px; padding: 0 6px; border-radius: 16px; background: #1e1e1e; border: 1px solid rgba(255,255,255,.08); box-shadow: 0 8px 24px rgba(0,0,0,.4); pointer-events: auto; cursor: default; user-select: none; -webkit-user-select: none; }
    .bar .ghost { width: 32px; height: 32px; border-radius: 10px; }
    .grip { width: 22px; height: 32px; cursor: grab; color: #8a8a8a; }
    .grip:active { cursor: grabbing; }
    .label { padding: 0 8px 0 2px; font-size: 14px; font-weight: ${board ? 500 : 400}; white-space: nowrap; }
    .send { height: 32px; padding: 0 14px; margin: 0 2px 0 4px; border-radius: 10px; background: ${BLUE}; color: #fff; font-size: 14px; font-weight: 500; }
    .send:hover:not(:disabled) { filter: brightness(1.1); }
  `;

  const ICONS = {
    grip: [["circle", { cx: 9, cy: 5, r: 1 }], ["circle", { cx: 9, cy: 12, r: 1 }], ["circle", { cx: 9, cy: 19, r: 1 }], ["circle", { cx: 15, cy: 5, r: 1 }], ["circle", { cx: 15, cy: 12, r: 1 }], ["circle", { cx: 15, cy: 19, r: 1 }]],
    focus: [["circle", { cx: 12, cy: 12, r: 3 }], ["path", { d: "M3 7V5a2 2 0 0 1 2-2h2" }], ["path", { d: "M17 3h2a2 2 0 0 1 2 2v2" }], ["path", { d: "M21 17v2a2 2 0 0 1-2 2h-2" }], ["path", { d: "M7 21H5a2 2 0 0 1-2-2v-2" }]],
    eye: [["path", { d: "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" }], ["circle", { cx: 12, cy: 12, r: 3 }]],
    eyeOff: [["path", { d: "M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" }], ["path", { d: "M14.084 14.158a3 3 0 0 1-4.242-4.242" }], ["path", { d: "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" }], ["path", { d: "m2 2 20 20" }]],
    trash: [["path", { d: "M3 6h18" }], ["path", { d: "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" }], ["path", { d: "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" }]],
    x: [["path", { d: "M18 6 6 18" }], ["path", { d: "m6 6 12 12" }]],
    up: [["path", { d: "m5 12 7-7 7 7" }], ["path", { d: "M12 19V5" }]],
  };

  const el = (tag, cls, children = []) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    for (const child of children) node.append(child);
    return node;
  };
  const icon = (name) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    for (const [tag, attrs] of ICONS[name]) {
      const part = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) part.setAttribute(k, String(v));
      svg.append(part);
    }
    return svg;
  };
  const button = (cls, label, content) => {
    const b = el("button", cls, [content]);
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    return b;
  };

  // `all: initial` on the host keeps the page's own rules off it; the shadow
  // root keeps them off everything inside.
  const host = document.createElement("carbon-annotate");
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
  if (board) Object.assign(host.style, { position: "absolute", transform: "translateZ(0)" });
  const root = host.attachShadow({ mode: board ? "open" : "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(board ? CSS + `
    .bar, .comment { background: var(--popover); border-color: var(--hairline-strong); box-shadow: var(--shadow-surface); }
    .bar { border-radius: var(--radius-xl); }
    .layer, textarea, button { color: var(--foreground); }
    .bar .ghost, .send { border-radius: var(--radius-md); }
    .grip, textarea::placeholder { color: var(--muted-foreground); }
    .ghost:hover:not(:disabled), .submit:disabled { background: var(--veil-strong); color: var(--foreground); }
    .send { background: var(--primary); color: var(--primary-foreground); box-shadow: var(--shadow-button); }
    .submit:not(:disabled) { background: var(--primary); color: var(--primary-foreground); }
    button:focus-visible { outline: 2px solid var(--ring); }
  ` : CSS);
  root.adoptedStyleSheets = [sheet];
  const cursor = new CSSStyleSheet();
  const pin = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M2 22V12a10 10 0 1 1 10 10Z" fill="${BLUE}" stroke="white" stroke-width="1.5"/></svg>`;
  const scope = board ? '.cs-board[data-tool="Ask"]' : "html";
  cursor.replaceSync(`${scope}, ${scope} * { cursor: url("data:image/svg+xml,${encodeURIComponent(pin)}") 2 22, crosshair !important; }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, cursor];

  const hoverBox = el("div", "hover");
  const dragBox = el("div", "drag");
  const selBox = el("div", "sel");
  const markers = el("div", "");

  const input = document.createElement("textarea");
  input.rows = 1;
  input.placeholder = "Add a comment…";
  const remove = button("round ghost", "Delete annotation", icon("trash"));
  const submit = button("round submit", "Save comment", icon("up"));
  const comment = el("div", "comment", [input, remove, submit]);

  const label = el("span", "label");
  const shotButton = button("ghost", "Take a screenshot", icon("focus"));
  const hideButton = button("ghost", "Hide markers", icon("eyeOff"));
  const clearButton = button("ghost", "Discard annotations", icon("trash"));
  const sendButton = button("send", "Send annotations to the chat", "Send");
  const closeButton = button("ghost", "Stop annotating", icon("x"));
  const grip = button("grip", "Move", icon("grip"));
  const bar = el("div", "bar", [grip, label, shotButton, hideButton, clearButton, sendButton, closeButton]);

  if (board) Object.assign(bar.style, { width: "max-content", maxWidth: "calc(100% - 8px)", flexWrap: "wrap", height: "auto", minHeight: "44px", justifyContent: "center" });
  const layer = el("div", "layer", [hoverBox, dragBox, selBox, markers, comment, bar]);
  root.append(layer);
  (board ?? document.documentElement).appendChild(host);

  /// Saved annotations, in the order the pill will list them. `area` and
  /// `marker` are page coordinates, so they scroll with the page; `rect` is
  /// what the agent is told, the viewport rect at the time.
  let items = Array.isArray(init.items) ? init.items : [];
  const newId = () => crypto.getRandomValues(new Uint32Array(1))[0];
  let hidden = false;
  /// The annotation whose comment box is open: a new one, or a saved one
  /// being edited (`editing`).
  let draft = null;
  let press = null;
  let dragging = false;
  let barAt = init.bar || null;
  let waiting = null;
  let capturing = null;
  let pendingShot = null;
  let sendAfterRequest = false;
  /// Source reads still running, by annotation id. Send and close wait a
  /// moment for the saved ones' reads, since a dev server answers its source
  /// maps quickly. `finished` is set once the last line is said, so a read
  /// outliving that wait never overwrites a note edited since.
  const sourcing = new Map();
  let sending = false;
  let finished = false;

  const inUi = (ev) => ev.composedPath().includes(host);
  const currentUrl = () => surface?.url ?? location.href;
  const here = (item) => item.url === currentUrl();
  const toView = surface?.toView ?? ((p) => ({ ...p, x: p.x - scrollX, y: p.y - scrollY }));
  const toWorld = surface?.toWorld ?? ((p) => ({ ...p, x: p.x + scrollX, y: p.y + scrollY }));

  const place = (node, r) => {
    const v = toView(r);
    node.style.left = v.x + "px";
    node.style.top = v.y + "px";
    node.style.width = v.width + "px";
    node.style.height = v.height + "px";
  };

  const selectorOf = (node) => {
    const parts = [];
    for (let e = node, i = 0; e && e.nodeType === 1 && i < 5; e = e.parentElement, i++) {
      let s = e.tagName.toLowerCase();
      if (e.id) { parts.unshift(s + "#" + CSS_escape(e.id)); break; }
      const cls = [...e.classList].filter((c) => !/^[a-z]+-\[|:/.test(c)).slice(0, 2);
      if (cls.length) s += "." + cls.map(CSS_escape).join(".");
      const p = e.parentElement;
      if (p) {
        const same = [...p.children].filter((c) => c.tagName === e.tagName);
        if (same.length > 1) s += ":nth-of-type(" + (same.indexOf(e) + 1) + ")";
      }
      parts.unshift(s);
    }
    return parts.join(" > ");
  };
  const CSS_escape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s);

  const elementAt = (x, y) => {
    const node = document.elementFromPoint(x, y);
    return node && node !== host ? node : null;
  };
  const selectionAt = surface?.hit ?? ((x, y) => {
    const node = elementAt(x, y);
    if (!node) return null;
    const { x: left, y: top, width, height } = node.getBoundingClientRect();
    return { node, rect: { x: left, y: top, width, height }, target: {
      kind: "element", selector: selectorOf(node), tag: node.tagName.toLowerCase(),
      text: (node.innerText || node.textContent || "").trim().replace(/\s+/g, " ").slice(0, 200),
    } };
  });

  function render() {
    label.textContent = "Annotating · " + items.length;
    sendButton.disabled = items.length === 0 && !(draft && input.value.trim());
    clearButton.disabled = items.length === 0 && !draft;
    hideButton.replaceChildren(icon(hidden ? "eye" : "eyeOff"));
    hideButton.title = hidden ? "Show markers" : "Hide markers";
    hideButton.setAttribute("aria-label", hideButton.title);

    markers.replaceChildren();
    if (!hidden) {
      items.forEach((item, i) => {
        if (!here(item) || (draft && draft.editing && draft.id === item.id)) return;
        const m = el("div", "marker", [String(i + 1)]);
        const v = toView(item.marker);
        m.style.left = v.x + "px";
        m.style.top = v.y + "px";
        m.title = item.note;
        m.addEventListener("click", () => edit(item));
        markers.append(m);
      });
    }

    if (draft) {
      hoverBox.style.display = "none";
      const n = draft.editing ? items.findIndex((i) => i.id === draft.id) + 1 : 0;
      const m = el("div", "marker", n ? [String(n)] : []);
      const v = toView(draft.marker);
      m.style.left = v.x + "px";
      m.style.top = v.y + "px";
      markers.append(m);
      selBox.style.display = draft.target.kind === "page" ? "none" : "block";
      place(selBox, draft.area);
      comment.style.display = "flex";
      placeComment();
      remove.style.display = draft.editing ? "" : "none";
      submit.disabled = !input.value.trim();
    } else {
      selBox.style.display = "none";
      comment.style.display = "none";
    }

    const bounds = surface?.toolbarBounds?.();
    if (barAt) {
      const size = viewport();
      bar.style.left = Math.max(0, Math.min(barAt.x, size.width - bar.offsetWidth - 4)) + "px";
      bar.style.top = Math.max(bounds?.top ?? 0, Math.min(barAt.y, (bounds?.bottom ?? size.height - 4) - bar.offsetHeight)) + "px";
      bar.style.transform = "";
    } else {
      bar.style.left = "50%";
      bar.style.top = (bounds?.top ?? (board ? 44 : viewport().height - 64)) + "px";
      bar.style.transform = "translateX(-50%)";
    }
  }

  /// Beside the marker where there is room — right, then left, then below
  /// or above the selection — and never over the marker or the toolbar.
  function placeComment() {
    const v = toView(draft.marker);
    const a = toView(draft.area);
    const { width: innerWidth, height: innerHeight } = viewport();
    const w = Math.min(300, innerWidth - 16);
    comment.style.width = w + "px";
    const h = comment.offsetHeight || 42;
    const box = bar.getBoundingClientRect();
    const offset = origin();
    const avoid = { left: box.left - offset.left, top: box.top - offset.top, right: box.right - offset.left, bottom: box.bottom - offset.top };
    const fits = (x, y) =>
      x >= 8 && y >= 8 && x + w <= innerWidth - 8 && y + h <= innerHeight - 8 &&
      !(x < avoid.right && x + w > avoid.left && y < avoid.bottom && y + h > avoid.top);
    const midX = Math.min(Math.max(8, v.x - w / 2), innerWidth - w - 8);
    const spots = [
      [v.x + 32, v.y - 30],
      [v.x - w - 8, v.y - 30],
      [midX, Math.max(v.y, a.y + a.height) + 8],
      [midX, Math.min(v.y - 24, a.y) - h - 8],
    ];
    // A page too small for any of those still shows it, just above the bar.
    const fallback = [midX, Math.max(8, avoid.top - h - 8)];
    const sideY = Math.max(8, Math.min(v.y, innerHeight - h - 8));
    const outside = ([x, y]) => x >= a.x + a.width || x + w <= a.x || y >= a.y + a.height || y + h <= a.y;
    const candidates = [...spots, [a.x + a.width + 8, sideY], [a.x - w - 8, sideY], fallback];
    const [x, y] = candidates.find((p) => fits(...p) && outside(p)) ?? spots.find((p) => fits(...p)) ?? fallback;
    comment.style.left = x + "px";
    comment.style.top = y + "px";
  }

  function grow() {
    input.style.height = "28px";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
  }

  // Focus in the selection event so typing never waits for a screenshot.
  function begin(target, rect, marker, node) {
    if (capturing !== null) return;
    commit();
    const id = newId();
    capturing = id;
    draft = {
      id,
      editing: false,
      target,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      area: toWorld(rect),
      marker: toWorld(marker),
      url: currentUrl(),
      title: surface?.title ?? document.title,
    };
    if (node && !board) track(id, node);
    input.value = "";
    // Mask just the selected pixels. Controls outside the crop stay on screen.
    const { width: innerWidth, height: innerHeight } = viewport();
    const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
    const r = Math.min(innerWidth, rect.x + rect.width), b = Math.min(innerHeight, rect.y + rect.height);
    layer.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x}px ${y}px, ${r}px ${y}px, ${r}px ${b}px, ${x}px ${b}px, ${x}px ${y}px)`;
    render();
    grow();
    input.focus({ preventScroll: true });
    const size = { width: innerWidth, height: innerHeight };
    const shot = { id, request: () => say({ type: "shot", id, rect, viewport: size }) };
    if (board) {
      // Canvas renders a clean copy, so its crop never needs to mask or block the next selection.
      shot.request();
      shown(id);
      return;
    }
    pendingShot = shot;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (pendingShot !== shot) return;
      pendingShot = null;
      shot.request();
      waiting = setTimeout(() => shown(id), 3000);
      if (sendAfterRequest) {
        sendAfterRequest = false;
        send();
      }
    }));
  }

  /// Reads where `node` comes from and files it on the annotation, which may
  /// be saved, still open, or gone by the time the answer lands.
  function track(id, node) {
    const job = sourceOf(node).catch(() => null).then((source) => {
      sourcing.delete(id);
      if (!source || finished) return;
      if (draft?.id === id) draft.source = source;
      const item = items.find((i) => i.id === id);
      if (item) {
        item.source = source;
        say({ type: "save", item });
      }
    });
    sourcing.set(id, job);
  }

  const sourced = () => {
    const saved = [...sourcing].filter(([id]) => items.some((i) => i.id === id)).map(([, job]) => job);
    return saved.length ? Promise.race([Promise.all(saved), new Promise((r) => setTimeout(r, 3000))]) : null;
  };
  /// Takes the overlay down and tells Carbon Ask is off at once, then says
  /// `last` once the saved pins' sources have landed.
  async function finish(last) {
    stop();
    const waiting = sourced();
    if (waiting) {
      say({ type: "closing" });
      await waiting;
    }
    finished = true;
    say(last);
  }

  function shown(id) {
    if (capturing !== id) return;
    capturing = null;
    clearTimeout(waiting);
    layer.style.clipPath = "";
  }

  function edit(item) {
    commit();
    draft = { ...item, editing: true };
    input.value = item.note;
    render();
    grow();
    input.focus({ preventScroll: true });
  }

  /// Saves the open comment if it says anything, else drops it — or, for a
  /// saved one emptied, removes it.
  function commit() {
    if (!draft) return;
    const note = input.value.trim();
    const { editing, ...item } = draft;
    draft = null;
    if (note) {
      item.note = note;
      const at = items.findIndex((i) => i.id === item.id);
      if (at >= 0) items[at] = item;
      else items.push(item);
      say({ type: "save", item });
    } else {
      if (editing) items = items.filter((i) => i.id !== item.id);
      if (editing || board) say({ type: "remove", id: item.id });
    }
    render();
  }

  // The page sees none of the pointer: a press here is a selection.
  const swallow = (ev) => {
    if (inUi(ev)) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };
  const pass = (ev) => {
    if (inUi(ev)) return;
    ev.stopImmediatePropagation();
  };

  const onDown = (ev) => {
    if (inUi(ev) || ev.button !== 0) return;
    swallow(ev);
    press = point(ev);
    dragging = false;
  };

  const onMove = (ev) => {
    const { x, y } = point(ev);
    if (press) {
      if (!dragging && Math.hypot(x - press.x, y - press.y) > 4) dragging = true;
      if (dragging) {
        hoverBox.style.display = "none";
        dragBox.style.display = "block";
        dragBox.style.left = Math.min(press.x, x) + "px";
        dragBox.style.top = Math.min(press.y, y) + "px";
        dragBox.style.width = Math.abs(x - press.x) + "px";
        dragBox.style.height = Math.abs(y - press.y) + "px";
      }
      return;
    }
    if (draft || inUi(ev)) {
      hoverBox.style.display = "none";
      return;
    }
    const r = selectionAt(x, y)?.rect;
    if (!r) { hoverBox.style.display = "none"; return; }
    hoverBox.style.display = "block";
    hoverBox.style.left = r.x + "px";
    hoverBox.style.top = r.y + "px";
    hoverBox.style.width = r.width + "px";
    hoverBox.style.height = r.height + "px";
  };

  const onUp = (ev) => {
    if (!press) return;
    swallow(ev);
    const start = press;
    const { x, y } = point(ev);
    press = null;
    dragBox.style.display = "none";
    if (dragging) {
      dragging = false;
      const rect = {
        x: Math.min(start.x, x),
        y: Math.min(start.y, y),
        width: Math.abs(x - start.x),
        height: Math.abs(y - start.y),
      };
      const centre = board ? null : elementAt(rect.x + rect.width / 2, rect.y + rect.height / 2);
      begin({ kind: "region" }, rect, { x: x, y: y }, centre);
      return;
    }
    const hit = selectionAt(start.x, start.y);
    if (hit) begin(hit.target, hit.rect, start, hit.node);
  };

  const onKey = (ev) => {
    if (ev.key !== "Escape" || ev.isComposing) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    close();
  };

  const onScroll = () => render();
  const releaseOutside = (ev) => {
    if (!board?.contains(ev.target)) {
      press = null;
      dragging = false;
      dragBox.style.display = hoverBox.style.display = "none";
    }
  };

  input.addEventListener("input", () => {
    grow();
    if (draft) placeComment();
    submit.disabled = !input.value.trim();
    sendButton.disabled = items.length === 0 && !input.value.trim();
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      if (input.value.trim()) commit();
    }
  });
  submit.addEventListener("click", () => commit());
  remove.addEventListener("click", () => {
    if (!draft) return;
    input.value = "";
    commit();
  });

  shotButton.addEventListener("click", () => {
    const { width: innerWidth, height: innerHeight } = viewport();
    begin({ kind: "page" }, { x: 0, y: 0, width: innerWidth, height: innerHeight }, { x: innerWidth - 40, y: 40 });
  });
  hideButton.addEventListener("click", () => {
    hidden = !hidden;
    render();
  });
  clearButton.addEventListener("click", () => {
    draft = null;
    items = [];
    say({ type: "clear" });
    render();
  });
  async function send() {
    commit();
    if (!items.length || sending) return;
    if (pendingShot) {
      sendAfterRequest = true;
      return;
    }
    sending = true;
    await finish({ type: "send" });
  }
  sendButton.addEventListener("click", send);
  closeButton.addEventListener("click", () => close());

  // The toolbar moves by its grip and stays inside the window.
  grip.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    const box = bar.getBoundingClientRect();
    const dx = ev.clientX - box.left;
    const dy = ev.clientY - box.top;
    grip.setPointerCapture(ev.pointerId);
    const move = (e) => {
      const { x, y } = point(e);
      const { width: innerWidth, height: innerHeight } = viewport();
      barAt = {
        x: Math.min(Math.max(4, x - dx), innerWidth - box.width - 4),
        y: Math.min(Math.max(4, y - dy), innerHeight - box.height - 4),
      };
      render();
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      if (barAt) say({ type: "bar", at: barAt });
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
  });

  // What happens inside the overlay stays there: the page would read a click
  // on the toolbar as a click on its own document.
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "keydown", "keyup", "keypress", "input", "wheel"]) {
    root.addEventListener(type, (ev) => ev.stopPropagation());
  }

  const opts = { capture: true };
  const listeners = [
    ["pointerdown", pass],
    ["pointerup", pass],
    ["mousedown", onDown],
    ["mousemove", onMove],
    ["mouseup", onUp],
    ["click", swallow],
    ["dblclick", swallow],
    ["auxclick", swallow],
    ["contextmenu", swallow],
    ["keydown", onKey],
  ];
  for (const [type, fn] of listeners) events.addEventListener(type, fn, opts);
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.addEventListener("resize", onScroll);
  if (board) window.addEventListener("mouseup", releaseOutside, true);

  function stop() {
    pendingShot = null;
    capturing = null;
    clearTimeout(waiting);
    for (const [type, fn] of listeners) events.removeEventListener(type, fn, opts);
    window.removeEventListener("scroll", onScroll, { capture: true });
    window.removeEventListener("resize", onScroll);
    if (board) window.removeEventListener("mouseup", releaseOutside, true);
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== cursor);
    host.remove();
    if (!surface) delete window.__carbonAnnotate;
  }

  async function close() {
    if (draft && input.value.trim()) commit();
    const shot = pendingShot;
    stop();
    if (shot && items.some((item) => item.id === shot.id)) shot.request();
    // Carbon stops listening at this close line, so a source still on its
    // way must be saved before it.
    await finish({ type: "close" });
  }

  const api = { stop, close, shot: shown, render };
  render();
  if (surface) return { ...api, toolbar: bar };
  window.__carbonAnnotate = api;
  return api;
}

/// Where `node` comes from in the page's own source: `{ file, line, column,
/// components }`, or `null`. Each reader takes only what the page's dev build
/// put there, so a page exposing nothing gets nothing, never a guess.
async function sourceOf(node) {
  const maps = new Map();
  return fromAttributes(node) ?? await fromReact(node, maps) ?? fromVue(node) ?? fromSvelte(node);
}

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx?|html)$/;
const vendored = (path) => /[\\/]node_modules[\\/]|\/\.vite\/deps\/|^\.\.?\/(?:\.\.\/)*node_modules\//.test(path);

/// Up through the DOM, crossing out of a shadow root to its host.
function* ancestors(node) {
  for (let e = node; e; e = e.parentElement ?? e.getRootNode?.().host ?? null) yield e;
}

function located(file, line, column, components = []) {
  file = typeof file === "string" ? file.replace(/[?#].*$/, "") : "";
  if (!SOURCE_FILE.test(file)) return null;
  const n = (v) => (v != null && /^\d{1,7}$/.test(String(v)) && Number(v) > 0 ? Number(v) : null);
  const at = n(line);
  const names = components.filter((c) => typeof c === "string" && c).map((c) => c.slice(0, 100)).slice(0, 4);
  return { file, line: at, column: at ? n(column) : null, components: names };
}

/// Inspector plugins write the location onto the element itself.
function fromAttributes(node) {
  for (const e of ancestors(node)) {
    const attr = (name) => e.getAttribute?.(name);
    // react-dev-inspector writes Babel's column, which counts from zero.
    if (attr("data-inspector-relative-path")) {
      const column = attr("data-inspector-column");
      return located(attr("data-inspector-relative-path"), attr("data-inspector-line"), column && Number(column) + 1);
    }
    if (attr("data-astro-source-file")) {
      const [line, column] = (attr("data-astro-source-loc") ?? "").split(":");
      return located(attr("data-astro-source-file"), line, column);
    }
    // `file:line:col`, with code-inspector-plugin adding `:tag` after.
    for (const name of ["data-v-inspector", "data-insp-path", "data-source"]) {
      const m = /^(.+?):(\d+)(?::(\d+))?(?::[\w.-]+)?$/.exec(attr(name) ?? "");
      if (m) return located(m[1], m[2], m[3]);
    }
    // locator.js writes Babel's position too:
    // inline, or as an id into the file's entry in `__LOCATOR_DATA__`.
    const inline = /^(.+):(\d+):(\d+)$/.exec(attr("data-locatorjs") ?? "");
    if (inline) return located(inline[1], inline[2], Number(inline[3]) + 1);
    const locator = /^(.+)::(\d+)$/.exec(attr("data-locatorjs-id") ?? "");
    const start = locator && window.__LOCATOR_DATA__?.[locator[1]]?.expressions?.[Number(locator[2])]?.loc?.start;
    if (start) return located(locator[1], start.line, start.column + 1);
  }
  return null;
}

/// React's dev build: `_debugSource` up to 18, the owner stack's frame from
/// 19, walked up the owners past anything rendered inside a library.
async function fromReact(node, maps) {
  let fiber = null;
  for (const e of ancestors(node)) {
    const key = Object.keys(e).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
    if (key) { fiber = e[key]; break; }
  }
  for (let f = fiber, hops = 0; f && hops < 30; f = f._debugOwner, hops++) {
    const at = f._debugSource ? await checkedSource(f, maps) : await stackSource(f._debugStack, maps);
    if (at === "vendored") continue;
    if (!at) return null;
    return located(at.file, at.line, at.column, ownerNames(f._debugOwner));
  }
  return null;
}

function ownerNames(owner) {
  const names = [];
  for (let o = owner, hops = 0; o && names.length < 4 && hops < 30; o = o._debugOwner, hops++) {
    const name = typeof o.name === "string" && !o.type ? o.name : reactName(o.type);
    if (name) names.push(name);
  }
  return names;
}

function reactName(type, depth = 0) {
  if (!type || typeof type === "string" || depth > 5) return "";
  const own = [type.displayName, typeof type === "function" ? type.name : null].find((n) => typeof n === "string" && n);
  return own || (typeof type === "object" ? reactName(type.render, depth + 1) || reactName(type.type, depth + 1) : "");
}

/// `_debugSource` as given, unless its line does not open this element's tag
/// in the original text. Vite's React plugin before 5 counts lines after its
/// refresh transform, so a line read on trust can point anywhere.
async function checkedSource(fiber, maps) {
  const { fileName, lineNumber, columnNumber } = fiber._debugSource;
  if (vendored(fileName)) return "vendored";
  const at = { file: fileName, line: lineNumber, column: columnNumber };
  if (!fileName.startsWith("/")) return at;
  const text = await originalText(fileName, maps);
  if (text == null) return at;
  const row = text.split("\n")[lineNumber - 1];
  const tag = typeof fiber.type === "string" ? fiber.type : "[A-Za-z_$]";
  if (row && columnNumber && new RegExp("^<" + tag).test(row.slice(columnNumber - 1))) return at;
  return { file: fileName, line: null, column: null };
}

/// The file's original text as a Vite server holds it, or `null` where the
/// server is not one, or will not say.
async function originalText(file, maps) {
  const loaded = await loadMap(location.origin + "/@fs" + file.split("/").map(encodeURIComponent).join("/"), maps);
  return loaded?.map?.sourcesContent?.length === 1 ? loaded.map.sourcesContent[0] : null;
}

/// The first frame of an owner stack that maps back to the page's own code.
async function stackSource(stack, maps) {
  const text = typeof stack === "string" ? stack : stack?.stack;
  if (typeof text !== "string") return null;
  for (const line of text.split("\n").slice(1, 8)) {
    const m = /((?:https?|file|webpack-internal):\/\/\S+?):(\d+):(\d+)\)?\s*$/.exec(line);
    if (!m) continue;
    const [, url, row, col] = m;
    // webpack's eval modules name their file but not a script to fetch, and
    // their line is the compiled one.
    const internal = /^webpack-internal:\/\/\/(?:\([^)]*\)\/)?(?:\.\/)?(.*)$/.exec(url);
    if (internal) {
      if (vendored(internal[1])) continue;
      return { file: internal[1], line: null, column: null };
    }
    if (vendored(new URL(url).pathname)) continue;
    const at = await mapPosition(url, Number(row), Number(col), maps);
    if (!at) return null;
    if (vendored(at.file)) continue;
    return at;
  }
  return null;
}

/// A generated position, 1-based, mapped through the script's source map.
async function mapPosition(url, line, column, maps) {
  const loaded = await loadMap(url, maps);
  if (!loaded) return null;
  const hit = lookup(loaded.map, line - 1, column - 1);
  if (!hit) return null;
  const file = sourcePath(hit.map, hit.source, loaded.base);
  return file && { file, line: hit.line + 1, column: hit.column + 1 };
}

async function loadMap(url, maps) {
  if (!maps.has(url)) maps.set(url, fetchMap(url).catch(() => null));
  return maps.get(url);
}

async function fetchMap(url) {
  const get = (u) => fetch(u, { credentials: "same-origin", signal: AbortSignal.timeout(2500) });
  if (new URL(url).origin !== location.origin) return null;
  const res = await get(url);
  if (!res.ok) return null;
  let ref = res.headers.get("SourceMap") || res.headers.get("X-SourceMap");
  if (!ref) {
    const text = await res.text();
    ref = /\/\/[#@] sourceMappingURL=(\S+)\s*$/.exec(text)?.[1];
  }
  if (!ref) return null;
  if (ref.startsWith("data:")) {
    const comma = ref.indexOf(",");
    const body = ref.slice(comma + 1);
    const json = ref.slice(0, comma).endsWith(";base64")
      ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)))
      : decodeURIComponent(body);
    return { map: JSON.parse(json), base: url };
  }
  const mapUrl = new URL(ref, url).href;
  if (new URL(mapUrl).origin !== location.origin) return null;
  const mapRes = await get(mapUrl);
  return mapRes.ok ? { map: await mapRes.json(), base: mapUrl } : null;
}

/// The original position of a 0-based generated one, through an index map's
/// sections where the bundler wrote one.
function lookup(map, line, column) {
  if (Array.isArray(map.sections)) {
    let hit = null;
    for (const s of map.sections) {
      const o = s.offset ?? { line: 0, column: 0 };
      if (o.line < line || (o.line === line && o.column <= column)) hit = s;
      else break;
    }
    if (!hit?.map) return null;
    const o = hit.offset ?? { line: 0, column: 0 };
    return lookup(hit.map, line - o.line, line === o.line ? column - o.column : column);
  }
  if (typeof map.mappings !== "string") return null;
  map.__lines ??= decodeMappings(map.mappings);
  const segments = map.__lines?.[line];
  if (!segments) return null;
  let seg = null;
  for (const s of segments) {
    if (s[0] > column) break;
    if (s.length >= 4) seg = s;
  }
  return seg && { map, source: seg[1], line: seg[2], column: seg[3] };
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// A source map's `mappings`, one array per generated line of
/// `[column, source, line, column]` segments with every field absolute.
function decodeMappings(mappings) {
  const lines = [[]];
  let column = 0, source = 0, line = 0, originalColumn = 0, value = 0, shift = 0;
  let fields = [];
  const end = () => {
    if (!fields.length) return;
    column += fields[0];
    const seg = [column];
    if (fields.length >= 4) {
      source += fields[1];
      line += fields[2];
      originalColumn += fields[3];
      seg.push(source, line, originalColumn);
    }
    lines[lines.length - 1].push(seg);
    fields = [];
  };
  for (const ch of mappings) {
    if (ch === ",") { end(); continue; }
    if (ch === ";") { end(); lines.push([]); column = 0; continue; }
    const digit = BASE64.indexOf(ch);
    if (digit < 0) return null;
    value += (digit & 31) * 2 ** shift;
    if (digit & 32) { shift += 5; continue; }
    fields.push(value % 2 ? -(value - 1) / 2 : value / 2);
    value = 0;
    shift = 0;
  }
  end();
  return lines;
}

/// A map's source as a file path: absolute where the map or the dev server
/// gives one, else relative to the server's root.
function sourcePath(map, index, base) {
  const raw = map.sources?.[index];
  if (typeof raw !== "string") return null;
  const bundler = /^(?:webpack:\/\/[^/]*|turbopack:\/\/\/?\[project\])\/(?:\.\/)?(.*)$/.exec(raw);
  if (bundler) return bundler[1].replace(/\?.*$/, "");
  if (raw.startsWith("file://")) return decodeURIComponent(new URL(raw).pathname);
  if (raw.startsWith("/@fs/")) return raw.slice(4);
  // Disk path or server path, the text cannot say; Carbon decides against
  // the repository's checkouts.
  if (raw.startsWith("/")) return raw;
  const root = map.sourceRoot ? map.sourceRoot.replace(/\/?$/, "/") : "";
  let url;
  try { url = new URL(root + raw, base); } catch { return null; }
  if (url.origin !== location.origin) return null;
  const path = decodeURIComponent(url.pathname);
  if (path.startsWith("/@fs/")) return path.slice(4);
  // Vite names a module's source beside its URL; `map.file` says where on
  // disk that is, when the plugin set it.
  if (typeof map.file === "string" && map.file.startsWith("/") && map.file.endsWith(path)) return map.file;
  return path.slice(1);
}

/// Vue 3's instance on the element, or Vue 2's on its nearest root: the
/// first component whose file is the page's own.
function fromVue(node) {
  for (const e of ancestors(node)) {
    if (e.__vueParentComponent) {
      let c = e.__vueParentComponent;
      for (let hops = 0; c && hops < 30 && (!c.type?.__file || vendored(c.type.__file)); hops++) c = c.parent;
      if (!c?.type?.__file || vendored(c.type.__file)) return null;
      const names = [];
      for (let p = c, hops = 0; p && names.length < 4 && hops < 30; p = p.parent, hops++) names.push(vueName(p.type?.name || p.type?.__name, p.type?.__file));
      return located(c.type.__file, null, null, names);
    }
    if (e.__vue__) {
      let c = e.__vue__;
      for (let hops = 0; c && hops < 30 && (!c.$options?.__file || vendored(c.$options.__file)); hops++) c = c.$parent;
      if (!c?.$options?.__file || vendored(c.$options.__file)) return null;
      const names = [];
      for (let p = c, hops = 0; p && names.length < 4 && hops < 30; p = p.$parent, hops++) names.push(vueName(p.$options?.name || p.$options?._componentTag, p.$options?.__file));
      return located(c.$options.__file, null, null, names);
    }
  }
  return null;
}

const vueName = (name, file) => name || (file ? file.split("/").pop().replace(/\.\w+$/, "") : "");

/// Svelte's dev build: 5 counts lines from one, 4 (which also writes `char`)
/// from zero; both count columns from zero.
function fromSvelte(node) {
  for (const e of ancestors(node)) {
    const meta = e.__svelte_meta;
    if (!meta?.loc?.file || vendored(meta.loc.file)) continue;
    const { file, line, column, char } = meta.loc;
    const names = [];
    for (let p = meta.parent, hops = 0; p && names.length < 4 && hops < 30; p = p.parent, hops++) if (p.type === "component" && p.componentTag) names.push(p.componentTag);
    return located(file, char === undefined ? line : line + 1, column + 1, names);
  }
  return null;
}

export { decodeMappings, fromAttributes, lookup, sourcePath, stackSource };
export default mountAsk;
