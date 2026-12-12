// Stands in for React DevTools' global hook so render-perf can name what rendered.
// Imported before react-dom, which looks for the hook as it loads. Only fibers
// inside a <Profiler> carry durations; React flags each fiber that did work in a
// commit with `PerformedWork`, the same test DevTools uses.

type Fiber = {
  type: unknown;
  flags: number;
  actualDuration?: number;
  child: Fiber | null;
  sibling: Fiber | null;
  return: Fiber | null;
  alternate: Fiber | null;
};

const PERFORMED_WORK = 1;

export const byComponent = new Map<string, { renders: number; selfMs: number; own: number }>();

/// Whether the nearest named ancestor also rendered. A component rendering
/// with its parent idle was set off by its own state or a context it reads,
/// which is where a memo cannot help.
function parentRendered(fiber: Fiber): boolean {
  for (let p = fiber.return; p; p = p.return) {
    if (nameOf(p.type)) return !!(p.flags & PERFORMED_WORK);
  }
  return true;
}

function nameOf(type: unknown): string | null {
  if (typeof type === "function") return (type as { displayName?: string; name: string }).displayName || type.name || null;
  if (type && typeof type === "object") {
    const t = type as { displayName?: string; render?: { name?: string }; type?: unknown };
    return t.displayName || t.render?.name || (t.type ? nameOf(t.type) : null);
  }
  return null;
}

/// Walks only what this commit touched. A subtree React skipped keeps the very
/// fibers, flags included, from whenever it last rendered — so its child list
/// is the same object on both sides of the fiber, and descending into it would
/// count that old render again on every commit.
function walk(fiber: Fiber | null) {
  // Iterative, since the app's tree is deep enough to matter for a recursive walk.
  const stack: Fiber[] = [];
  for (let f = fiber; f || stack.length; ) {
    if (!f) f = stack.pop()!;
    const touched = !f.alternate || f.child !== f.alternate.child;
    const name = nameOf(f.type);
    if (name && f.flags & PERFORMED_WORK) {
      let children = 0;
      for (let c = f.child; c; c = c.sibling) children += c.actualDuration ?? 0;
      const self = Math.max(0, (f.actualDuration ?? 0) - children);
      const entry = byComponent.get(name) ?? { renders: 0, selfMs: 0, own: 0 };
      entry.renders++;
      if (!parentRendered(f)) entry.own++;
      entry.selfMs += self;
      byComponent.set(name, entry);
      if (name === "Tooltip") {
        const owner = ownerOf(f);
        tooltipOwners.set(owner, (tooltipOwners.get(owner) ?? 0) + 1);
      }
    }
    if (f.sibling) stack.push(f.sibling);
    f = touched ? f.child : null;
  }
}

(window as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  onScheduleFiberRoot: () => {},
  onCommitFiberRoot: (_id: number, root: { current: Fiber }) => walk(root.current),
  onCommitFiberUnmount: () => {},
  onPostCommitFiberRoot: () => {},
  checkDCE: () => {},
};

/// Components by self time since the last reset, worst first.
export function topComponents(n = 15): string[] {
  return [...byComponent]
    .sort((a, b) => b[1].selfMs - a[1].selfMs)
    .slice(0, n)
    .map(([name, { renders, selfMs, own }]) => `${Math.round(selfMs)}ms ×${renders} (own ${own}) ${name}`);
}

const LIBRARY = /^(Primitive|Popper|Presence|Tooltip|Slot|Dropdown|ContextMenu|Menu|Collection|Portal|Dismissable|FocusScope|Roving|Visually|Provider|Hover|Button$|MountOnce|Kbd|HeaderIconButton|RailButton)/;

/// Tooltip renders by the nearest app component above them.
export const tooltipOwners = new Map<string, number>();

function ownerOf(fiber: Fiber): string {
  for (let p = fiber.return; p; p = p.return) {
    const name = nameOf(p.type);
    if (name && /^[A-Z]/.test(name) && !LIBRARY.test(name)) return name;
  }
  return "?";
}

export function topTooltipOwners(n = 12): string[] {
  return [...tooltipOwners].sort((a, b) => b[1] - a[1]).slice(0, n).map(([o, c]) => `×${c} ${o}`);
}

/// The app's own components by render count, library parts left out, so what
/// re-renders with App shows up by name.
export function appRenders(n = 25): string[] {
  const library = /^(Primitive|Popper|Presence|Tooltip|Slot|Dropdown|ContextMenu|Menu|Collection|Portal|Dismissable|FocusScope|Roving|Visually|Provider|Hover)/;
  return [...byComponent]
    .filter(([name]) => /^[A-Z]/.test(name) && !library.test(name))
    .sort((a, b) => b[1].renders - a[1].renders)
    .slice(0, n)
    .map(([name, { renders, own }]) => `×${renders} (own ${own}) ${name}`);
}

/// Render counts for the named components, to follow one chain down the tree.
export function countsOf(names: string[]): string[] {
  return names.map((n) => {
    const e = byComponent.get(n);
    return `${n} ×${e?.renders ?? 0} (own ${e?.own ?? 0})`;
  });
}

/// Slow timer callbacks by where they were scheduled. Long-animation-frame
/// entries name a timer's callback only when it has a name, and most are arrows.
export const slowTimers = new Map<string, { count: number; ms: number }>();
const nativeSetTimeout = window.setTimeout.bind(window);
window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
  if (typeof handler !== "function") return nativeSetTimeout(handler, delay, ...rest);
  const origin = new Error().stack?.split("\n").slice(2, 6)
    .map((l) => l.trim().replace(/\?[^:)]*/, "").replace(/https?:\/\/[^/]+/, ""))
    .join(" ← ") ?? "?";
  return nativeSetTimeout((...args: unknown[]) => {
    const start = performance.now();
    (handler as (...a: unknown[]) => void)(...args);
    const ms = performance.now() - start;
    if (ms > 16) {
      const entry = slowTimers.get(origin) ?? { count: 0, ms: 0 };
      entry.count++;
      entry.ms += ms;
      slowTimers.set(origin, entry);
    }
  }, delay, ...rest);
}) as typeof window.setTimeout;

/// Slow timers since the last reset, worst first.
export function topTimers(n = 5): string[] {
  return [...slowTimers].sort((a, b) => b[1].ms - a[1].ms).slice(0, n)
    .map(([o, { count, ms }]) => `${Math.round(ms)}ms ×${count} ${o}`);
}
