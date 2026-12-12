/// What the agent is doing, by `carbon browser` verb. A verb missing here, and
/// the gap between verbs, read as "using this tab".
export const DOING: Record<string, string> = {
  open: "opening a page",
  back: "going back",
  forward: "going forward",
  reload: "reloading the page",
  close: "closing the tab",
  tabs: "listing tabs",
  tab_new: "opening a tab",
  tab_switch: "switching tabs",
  tab_close: "closing a tab",
  snapshot: "reading the page",
  click: "clicking",
  dbl_click: "double-clicking",
  focus: "focusing a field",
  hover: "hovering",
  type: "typing",
  fill: "filling a field",
  press: "pressing a key",
  check: "ticking a box",
  uncheck: "unticking a box",
  select: "picking an option",
  scroll: "scrolling",
  scroll_into_view: "scrolling",
  get: "reading the page",
  is: "reading the page",
  wait: "waiting on the page",
  screenshot: "taking a screenshot",
  eval: "running a script",
  console: "reading the console",
  errors: "reading the page's errors",
  set_viewport: "resizing the page",
  set_device: "resizing the page",
  zoom: "zooming",
  record_start: "recording",
  record_stop: "saving a recording",
};

/// The sentence for a `carbon browser` command line — "Clicking" for
/// `carbon browser click @e3` — or null where it names no verb this knows.
/// The CLI spells two-word verbs as two words (`tab new`), the wire as one.
export function verbSentence(command: string): string | null {
  const words = /carbon\s+browser\s+([\w-]+)(?:\s+([\w-]+))?/.exec(command);
  if (!words) return null;
  const [, first, second] = words;
  const doing = DOING[`${first}_${second}`] ?? DOING[first.replace(/-/g, "_")];
  return doing ? doing[0].toUpperCase() + doing.slice(1) : null;
}
