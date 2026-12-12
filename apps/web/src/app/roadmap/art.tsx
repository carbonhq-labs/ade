import type { CSSProperties, ReactNode } from "react";
import { ArrowRight, ArrowUp, Atom, BookOpen, CalendarClock, Check, ChevronDown, Link2, FileCode2, Folder, Frame, Hand, Hash, Inbox, KeyRound, Layers, MousePointer2, PenTool, Plus, Puzzle, Square, TerminalSquare, Type } from "lucide-react";

import { ClaudeGlyph } from "@/components/ClaudeGlyph";
import { FxGlyph } from "@/components/FxGlyph";
import { GitHubGlyph } from "@/components/GitHubGlyph";
import { GrokGlyph } from "@/components/GrokGlyph";
import { LinearGlyph } from "@/components/LinearGlyph";
import { OpenAIGlyph } from "@/components/OpenAIGlyph";
import { PiGlyph } from "@/components/PiGlyph";
import { BrowserChrome } from "@/components/app/Browser";
import { Composer } from "@/components/app/Chat";
import { RecordingControls } from "@/components/app/Dictate";
import { IssueRow } from "@/components/app/Issue";
import { PrRow } from "@/components/app/Panel";
import { ProfileSwitcher } from "@/components/app/ProfileSwitcher";
import { Keys, SessionRow } from "@/components/app/Sidebar";
import { Checkout, CommentBox, FrameLabel, Pin, Selected, Toolbar, Well } from "@/components/design/kit";
import hm from "@/components/home/motion.module.css";
import { PlayWhenVisible } from "@/components/home/PlayWhenVisible";
import { Fit } from "@/components/design/Fit";
import r from "./art.module.css";

/// The roadmap's card art: one short scene per card, on the homepage's clock
/// (`motion.module.css`). Each is laid out at one size and scaled down to its
/// column, plays only on screen, and is finished at 0.9 of its loop, which
/// is what reduced motion shows.

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");
const at = (s: number, l = 0.06, extra?: Record<string, string | number>) => ({ "--s": s, "--l": l, ...extra }) as CSSProperties;
const CLOCK = "var(--home-clock)";
/// 0 → 1 between `s` and `s + l`, smoothstepped, as a CSS expression.
const ease = (s: number, l: number) => {
  const u = `clamp(0, (${CLOCK} - ${s}) / ${l}, 1)`;
  return `(${u} * ${u} * (3 - 2 * ${u}))`;
};

const PANEL = "rounded-lg border border-border bg-card text-foreground shadow-[0_2px_3px_-2px_#0003,0_7px_16px_-10px_#0006]";
const INK = "text-white light:text-[#0A0A0A]";
const MUTED = "text-[#A1A1A1] light:text-[#5C5C5C]";
const FAINT = "text-muted-foreground";
const BAR = "block h-1.5 rounded-full bg-white/15 light:bg-black/10";
const MONO = "font-mono text-[10px] leading-[14px]";
const GREEN = "text-[#3DD68C] light:text-[#0B8A5A]";
const GREEN_BG = "bg-[#3DD68C] light:bg-[#0B8A5A]";
const PURPLE = "text-[#C98BFF] light:text-[#8526D1]";
const PURPLE_BG = "bg-[#C98BFF] light:bg-[#8526D1]";
const BLUE = "#4B93FF";
const CHIP = "inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-1.5 py-0.5 text-[10px] leading-[14px]";
const LINE = "stroke-white/20 light:stroke-black/15";

type Point = [number, number];

/// A cursor walking through `points`, one leg per `[t0, t1]` window, shown
/// between `show[0]` and `show[1]`.
function Cursor({ from, legs, show }: { from: Point; legs: { to: Point; t: [number, number] }[]; show: [number, number] }) {
  let x = `${from[0]}`;
  let y = `${from[1]}`;
  let [px, py] = from;
  for (const { to, t } of legs) {
    const e = ease(t[0], t[1] - t[0]);
    x += ` + ${to[0] - px} * ${e}`;
    y += ` + ${to[1] - py} * ${e}`;
    [px, py] = to;
  }
  const style: CSSProperties = {
    transform: `translate(calc((${x}) * 1px), calc((${y}) * 1px))`,
    opacity: `calc(clamp(0, (${CLOCK} - ${show[0]}) * 25, 1) * (1 - clamp(0, (${CLOCK} - ${show[1]}) * 25, 1)))`,
  };
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" className="pointer-events-none absolute top-0 left-0 z-30 drop-shadow-[0_2px_4px_#00000059]" style={style}>
      <path d="M3.9 3.05 20.1 9.45Q21.5 10 20.07 10.46L14.23 12.34Q12.8 12.8 12.34 14.23L10.46 20.07Q10 21.5 9.45 20.1L3.05 3.9Q2.5 2.5 3.9 3.05Z" fill="#000" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

/// A click: a ring flashing where the cursor's tip lands.
function Click({ x, y, s }: { x: number; y: number; s: number }) {
  return <i className={cx("pointer-events-none absolute z-20 size-6 rounded-full border-2 bg-[#4b93ff26]", hm.blip)} style={{ left: x - 12, top: y - 12, borderColor: BLUE, ...at(s, 0.04) }} />;
}

/// Spins until `s`, then a done dot.
function Status({ s }: { s: number }) {
  return (
    <span className="grid shrink-0 place-items-center">
      <i className={cx("col-start-1 row-start-1 size-2.5 rounded-full border-[1.5px] border-white/30 border-t-transparent light:border-black/30 light:border-t-transparent", r.spin, hm.fadeOut)} style={at(s)} />
      <i className={cx("col-start-1 row-start-1 size-2 rounded-full", GREEN_BG, hm.appear)} style={at(s)} />
    </span>
  );
}

/// Two pictures in one place: `before` until `s`, `after` from it.
function Swap({ s, before, after, className }: { s: number; before: ReactNode; after: ReactNode; className?: string }) {
  return (
    <span className={cx("grid", className)}>
      <span className={cx("col-start-1 row-start-1", hm.fadeOut)} style={at(s)}>{before}</span>
      <span className={cx("col-start-1 row-start-1", hm.appear)} style={at(s)}>{after}</span>
    </span>
  );
}

function Typed({ text, s, l = 0.15, className }: { text: string; s: number; l?: number; className?: string }) {
  return (
    <span className={cx("inline-block overflow-hidden align-bottom whitespace-nowrap", r.grow, className)} style={at(s, l, { "--w": `${text.length}ch` })}>
      {text}
    </span>
  );
}

function Terminal({ children, className, title = "zsh" }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <div className={cx(PANEL, "overflow-hidden", className)}>
      <div className={cx(MONO, FAINT, "flex items-center gap-2 border-b border-white/10 px-2 py-1 light:border-black/10")}>
        <TerminalSquare className="size-3" />
        {title}
      </div>
      <div className={cx(MONO, "space-y-0.5 px-2 py-1.5", MUTED)}>{children}</div>
    </div>
  );
}

function Caret({ s }: { s: number }) {
  return (
    <span className={hm.appear} style={at(s)}>
      <i className={cx("inline-block h-2.5 w-1.5 translate-y-0.5 bg-current", r.blink)} />
    </span>
  );
}

const AGENTS = [
  { G: ClaudeGlyph, name: "Claude" },
  { G: OpenAIGlyph, name: "Codex" },
  { G: GrokGlyph, name: "Grok" },
  { G: PiGlyph, name: "pi" },
  { G: FxGlyph, name: "fx" },
];

/* ───────────────────────────── Coding ───────────────────────────── */

function Harnesses() {
  const change = 0.39;
  return (
    <div className="relative flex h-full items-center justify-center">
      <div className="absolute left-0 top-6 w-[204px]">
        <Swap s={change}
          before={<Composer className="!px-1" value="Review checkout" model="Opus 5.5" agent={<ClaudeGlyph className="size-3.5" />} effort="High" mode="Auto" />}
          after={<Composer className="!px-1" value="Review checkout" model="Sol 6.2" agent={<OpenAIGlyph className="size-3.5" />} effort="High" mode="Auto" />} />
      </div>
      <div className={cx(PANEL, "absolute right-1 top-4 w-[187px] p-1.5 text-[11px] leading-5")}>
        <div className="flex items-center justify-between rounded-md bg-foreground/5 p-1">
          <div className="relative flex">
            <i className="absolute inset-y-0 left-0 w-5 rounded bg-surface-thumb shadow-sm"
              style={{ transform: `translateX(calc(${ease(change, 0.024)} * 20px))` }} />
            {AGENTS.map(({ G, name }) => <span key={name} className="relative grid size-5 place-items-center"><G className="size-3" /></span>)}
          </div>
          <Keys caps={["⌘", "⇧", "A"]} className="scale-75" />
        </div>
        <Swap s={change}
          before={<ModelList models={["Opus 5.5", "Sonnet"]} />}
          after={<ModelList models={["Sol 6.2", "Astra 6.2"]} />} />
      </div>
      <Cursor from={[350, 111]} legs={[{ to: [239, 35], t: [0.19, change] }]} show={[0.14, 0.53]} />
    </div>
  );
}

function ModelList({ models }: { models: string[] }) {
  return <span className="mt-1 grid">{models.map((model, i) => <span key={model}
    className={cx("flex items-center justify-between rounded px-2 py-0.5", i === 0 && "bg-foreground/7")}>
    {model}{i === 0 && <Check className="size-3" />}
  </span>)}</span>;
}

const BRANCHES = [
  { y: 50, name: "calm-owl", color: "#3DD68C", x: 34 },
  { y: 80, name: "brisk-jade", color: "#C98BFF", x: 64 },
  { y: 110, name: "fair-rose", color: BLUE, x: 94 },
];

function Worktrees() {
  return (
    <div className="relative h-full">
      <svg viewBox="0 0 240 132" className="absolute inset-0 size-full" fill="none">
        <path d="M14 22 H226" className={LINE} strokeWidth="2" />
        {[34, 64, 94, 150, 200].map((x) => (
          <circle key={x} cx={x} cy="22" r="3.5" className="fill-[#151515] stroke-white/40 light:fill-white light:stroke-black/30" strokeWidth="1.5" />
        ))}
        {BRANCHES.map((b, i) => (
          <g key={b.name}>
            <path d={`M${b.x} 22 C${b.x} ${b.y - 10}, ${b.x + 6} ${b.y}, ${b.x + 22} ${b.y} H136`} pathLength={1} stroke={b.color} strokeWidth="2" className={hm.draw} style={at(0.08 + i * 0.12, 0.18)} />
            <circle cx="136" cy={b.y} r="3.5" fill={b.color} className={hm.appear} style={at(0.26 + i * 0.12)} />
          </g>
        ))}
      </svg>
      {BRANCHES.map((b, i) => (
        <span key={b.name} className={cx(CHIP, INK, "absolute", r.rise)} style={{ left: 146, top: b.y - 10, ...at(0.28 + i * 0.12) }}>
          {b.name}
        </span>
      ))}
    </div>
  );
}

function Changes() {
  const lines = [
    { n: 17, sign: " ", code: "function checkout() {" },
    { n: 18, sign: "−", code: "  return subtotal" },
    { n: 18, sign: "+", code: "  return subtotal + tax" },
    { n: 19, sign: " ", code: "}" },
  ];
  return (
    <div className="flex h-full items-center justify-center">
      <div className={cx(PANEL, "w-[228px] overflow-hidden")}>
        <PrRow number={148} title="Sales tax" added={1} removed={1} className="!py-0.5" />
        <p className="flex items-center gap-1.5 border-y border-border px-2 py-1 text-[10px]"><FileCode2 className="size-3 text-muted-foreground" /> checkout.ts</p>
        {lines.map(({ n, sign, code }, i) => (
          <div key={code} className={cx(MONO, "flex gap-2 whitespace-pre px-2", r.rise,
            sign === "+" && "bg-accent-add/12 text-accent-add", sign === "−" && "bg-destructive/12 text-destructive")}
            style={at(0.08 + i * 0.055)}>
            <span className="text-muted-foreground">{n}</span><span>{sign}</span>{code}
          </div>
        ))}
      </div>
    </div>
  );
}

function Approvals() {
  return (
    <div className="relative grid h-full items-center px-2">
      <div className="col-start-1 row-start-1">
        <div className={cx(PANEL, "flex items-center gap-2 px-3 py-2 text-[11px]", hm.appear)} style={at(0.52)}>
          <Check className="size-3.5 text-accent-add" /> Edited <code>src/pricing.ts</code>
        </div>
      </div>
      <div className={cx(PANEL, "col-start-1 row-start-1 rounded-xl p-3 text-[11px]", hm.fadeOut)} style={at(0.47)}>
        <pre className="rounded-md border border-border px-2 py-1.5 text-[10px]">src/pricing.ts</pre>
        <p className="my-2">Update the checkout price?</p>
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground shadow-sm">Allow once</span>
          <span className="rounded-md bg-destructive/10 px-2 py-1 text-destructive">Deny</span>
        </div>
      </div>
      <Cursor from={[167, 112]} legs={[{ to: [53, 96], t: [0.25, 0.44] }]} show={[0.18, 0.49]} />
      <Click x={54} y={97} s={0.44} />
    </div>
  );
}

function Issues() {
  return (
    <div className="flex h-full items-center justify-center">
      <div className={cx(PANEL, "w-[232px] p-1.5")}>
        <div className="mb-1 flex items-center gap-2 border-b border-border px-1 pb-1 text-[10px] text-muted-foreground">
          <LinearGlyph className="size-3" /><GitHubGlyph className="size-3" /> Issues
        </div>
        <div className="grid">
          <div className={cx("col-start-1 row-start-1", hm.fadeOut)} style={at(0.31)}><IssueRow id="CBN-268" title="Roadmap" kind="unstarted" priority={2} /></div>
          <div className={cx("col-start-1 row-start-1 rounded-md bg-foreground/6", hm.appear)} style={at(0.31)}>
            <IssueRow id="CBN-268" title="Roadmap" kind="started" priority={2} />
          </div>
        </div>
        <IssueRow id="#512" title="Paste images" kind="completed" />
      </div>
    </div>
  );
}

function Crew() {
  const crew = ["Fix checkout", "Write tests", "Review the diff"];
  return (
    <div className="flex h-full items-center justify-center gap-3">
      <div className={cx(PANEL, "w-[204px] p-1")}>
        <SessionRow title="Ship checkout" opens active trailing={<ClaudeGlyph className="size-3.5" />} />
        {crew.map((title, i) => (
          <div key={title} className={r.rise} style={at(0.08 + i * 0.07)}>
            <SessionRow title={title} depth={1} guides={[i < 2]} trailing={<Status s={0.42 + i * 0.1} />} />
          </div>
        ))}
      </div>
      <div className="w-[116px] text-[11px]">
        <span className="flex items-center gap-1.5 text-muted-foreground"><OpenAIGlyph className="size-3.5" /> Codex</span>
        <div className={cx(PANEL, "mt-1.5 p-2.5", r.rise)} style={at(0.43)}>Checkout fix is ready for review.</div>
      </div>
    </div>
  );
}

function Dictation() {
  return (
    <div className="flex h-full flex-col justify-center">
      <div className="grid">
        <div className={cx("col-start-1 row-start-1", hm.fadeOut)} style={at(0.52)}>
          <Composer model="Sol" mode="Auto" toolbar={false} placeholder="Dictate…"
            controls={<RecordingControls barClass={() => r.level} />} />
        </div>
        <div className={cx("col-start-1 row-start-1", hm.appear)} style={at(0.53)}>
          <Composer model="Sol" mode="Auto" toolbar={false} value="Add a pricing toggle" mic />
        </div>
      </div>
    </div>
  );
}

function Browser() {
  return (
    <div className="relative flex h-full items-center justify-center">
      <div className={cx(PANEL, "h-[124px] w-[348px] overflow-hidden")}>
        <BrowserChrome url="localhost:3000">
          <div className="flex h-full bg-[#f7f4ed] text-[#24241e]">
            <div className="w-[100px] shrink-0 bg-[url('/carbon-backdrop.webp')] bg-cover bg-center" />
            <div className="relative flex flex-1 flex-col justify-center gap-1.5 px-4">
              <p className="text-[16px] font-semibold leading-5 tracking-tight">Field notes</p>
              <div className="flex items-center gap-1">
                <span className="min-w-[92px] rounded border border-black/15 bg-white px-1.5 py-1 font-mono text-[9px]">
                  <Typed text="ada@carbon.dev" s={0.15} l={0.2} />
                </span>
                <span className="grid place-items-center rounded bg-[#252821] px-2 py-1 text-[10px] font-medium text-white">
                  <Swap s={0.56} before="Subscribe" after="Subscribed" />
                </span>
              </div>
            </div>
          </div>
        </BrowserChrome>
      </div>
      <Cursor from={[183, 118]} legs={[{ to: [299, 95], t: [0.36, 0.53] }]} show={[0.24, 0.62]} />
      <Click x={300} y={96} s={0.53} />
    </div>
  );
}

function InspectAsk() {
  return (
    <div className="relative h-full">
      <div className={cx(PANEL, "absolute top-3 left-5 h-[106px] w-[200px] space-y-2 p-3")}>
        <i className={cx(BAR, "h-2.5 w-1/2 bg-white/30 light:bg-black/20")} />
        <i className={cx(BAR, "w-4/5")} />
        <div className="relative mt-3 inline-block">
          <span className={cx(MONO, "inline-block rounded-[4px] bg-white/15 px-2.5 py-1 light:bg-black/10", INK)}>Get started</span>
          <span className={cx("absolute -inset-[3px] rounded-[5px] border border-dashed", hm.appear)} style={{ borderColor: BLUE, ...at(0.18) }} />
          <span className={cx(MONO, "absolute -top-4 left-0 rounded-[3px] px-1 text-[9px] text-white", hm.appear)} style={{ background: BLUE, ...at(0.18) }}>
            button 96×24
          </span>
        </div>
      </div>
      <div className={cx(PANEL, "absolute top-[62px] left-[118px] w-[110px] p-2", r.pop)} style={at(0.32)}>
        <p className={cx(MONO, INK)}>
          <Typed text="Make it louder" s={0.36} l={0.16} />
        </p>
      </div>
      <span className={cx(CHIP, MUTED, "absolute top-[100px] left-[118px]", r.rise)} style={at(0.6)}>
        Added to Ask
      </span>
      <Cursor from={[200, 120]} legs={[{ to: [70, 70], t: [0.04, 0.16] }]} show={[0.02, 0.3]} />
    </div>
  );
}

function Terminals() {
  return (
    <div className="flex h-full items-center justify-center">
      <Terminal className="w-[208px]" title="zsh">
        <p className={INK}>
          <span className={FAINT}>$ </span>
          <Typed text="pnpm dev" s={0.06} l={0.12} />
        </p>
        <p className={cx(GREEN, hm.appear)} style={at(0.26)}>▲ Ready on localhost:3000</p>
        <p className={cx(hm.appear)} style={at(0.34)}>✓ Compiled in 412ms</p>
        <p className={INK}>
          <span className={cx(FAINT, hm.appear)} style={at(0.42)}>$ </span>
          <Caret s={0.42} />
        </p>
      </Terminal>
    </div>
  );
}

function Automations() {
  const days = ["M", "T", "W", "T", "F", "S", "S"];
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3">
      <span className={cx(CHIP, INK)}>Every weekday at 09:00</span>
      <div className="flex gap-1.5">
        {days.map((d, i) => (
          <div key={i} className={cx(PANEL, "flex w-[26px] flex-col items-center gap-1.5 py-1.5")}>
            <span className={cx(MONO, FAINT)}>{d}</span>
            {i < 5 ? (
              <i className={cx("size-2 rounded-full", GREEN_BG, r.pop)} style={at(0.1 + i * 0.1)} />
            ) : (
              <i className="size-2 rounded-full border border-white/20 light:border-black/15" />
            )}
          </div>
        ))}
      </div>
      <span className={cx(MONO, MUTED)}>
        <Swap s={0.6} before="Running link check…" after="5 runs · all passed" />
      </span>
    </div>
  );
}

function Transcript() {
  return (
    <div className="relative flex h-full items-center justify-center gap-6">
      <div className="w-[84px] space-y-1.5 rounded-[6px] border border-dashed border-white/20 p-2 light:border-black/20">
        <p className={cx(MONO, MUTED)}>Crew member</p>
        {[0.9, 0.7, 0.8].map((w, i) => (
          <i key={i} className={BAR} style={{ width: `${w * 100}%` }} />
        ))}
      </div>
      <span className="relative h-px w-10 bg-white/15 light:bg-black/15">
        {[0, 1, 2].map((i) => (
          <i key={i} className={cx("absolute -top-[3px] left-0 h-1.5 w-3 rounded-full bg-white/50 light:bg-black/40", hm.travel)} style={{ "--x0": 0, "--y0": 0, "--x1": 28, "--y1": 0, ...at(0.1 + i * 0.12, 0.14) } as CSSProperties} />
        ))}
      </span>
      <div className="w-[84px] space-y-1.5 rounded-[6px] border border-dashed border-white/20 p-2 light:border-black/20">
        <p className={cx(MONO, MUTED)}>Parent</p>
        {[0.9, 0.7, 0.8].map((w, i) => (
          <i key={i} className={cx(BAR, r.grow)} style={at(0.24 + i * 0.12, 0.1, { "--w": `${w * 100}%` })} />
        ))}
      </div>
    </div>
  );
}

/* ───────────────────────────── Design ───────────────────────────── */

const DOTS = "bg-[radial-gradient(circle,#ffffff1f_1px,transparent_1px)] bg-[length:12px_12px] light:bg-[radial-gradient(circle,#0000001f_1px,transparent_1px)]";

function Workspace() {
  const dx = `calc(${ease(0.34, 0.2)} * 26px)`;
  return (
    <div className={cx(PANEL, "absolute inset-x-1 top-1 bottom-1 flex overflow-hidden text-[10px]")}>
      <div className="w-[85px] shrink-0 border-r border-border p-2">
        <p className="mb-2 flex items-center gap-1"><Layers className="size-3" /> Checkout</p>
        <p className="mb-1 text-muted-foreground">Layers</p>
        <p className="flex items-center gap-1"><ChevronDown className="size-2.5" /><Frame className="size-3" /> Frame</p>
        <p className="mt-1 flex items-center gap-1 rounded bg-foreground/8 py-1 pl-3"><Type className="size-3" /> Heading</p>
      </div>
      <div className={cx("relative flex-1 bg-background", DOTS)}>
        <div className="absolute top-1 left-1/2 z-10 -translate-x-1/2"><div className="origin-top scale-[0.56]"><Toolbar /></div></div>
        <div className="absolute inset-x-3 top-9 bottom-2 overflow-hidden rounded-sm bg-[#ecdfcd] px-3 py-2 text-[#312d25]">
          <div className="mb-1 text-[8px] font-semibold tracking-widest">STUDIO</div>
          <div className="w-fit" style={{ transform: `translateX(${dx})` }}><Selected><span className="font-serif text-[20px] leading-6 italic">Field notes</span></Selected></div>
        </div>
      </div>
      <div className="w-[75px] shrink-0 border-l border-border p-2">
        <p className="mb-1 font-medium">Position</p>
        <div className="flex items-center justify-between rounded bg-foreground/6 px-2 py-1"><span className="text-muted-foreground">X</span><Swap s={0.5} before="12" after="38" /></div>
        <p className="mt-1.5 text-muted-foreground">Fill</p>
        <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm bg-[#312d25] ring-1 ring-border" />312D25</span>
      </div>
      <Cursor from={[259, 115]} legs={[{ to: [152, 80], t: [0.14, 0.3] }, { to: [178, 80], t: [0.34, 0.54] }]} show={[0.09, 0.67]} />
    </div>
  );
}

function Layout() {
  const change = ease(0.26, 0.16);
  return (
    <div className="flex h-full items-center justify-center gap-2">
      <Selected>
        <div className="flex bg-[#eee6d8] p-1.5" style={{ gap: `calc(3px + 8px * ${change})` }}>
          {["#bb5b44", "#9aa98e", "#d9b469"].map((color, i) => <i key={color} style={{ background: color }}
            className={cx("block h-10 w-5", i === 1 ? "rounded-t-full" : "rounded-sm")} />)}
        </div>
      </Selected>
      <div className={cx(PANEL, "w-[101px] space-y-1 px-2 py-1.5 text-[10px]")}>
        <strong className="font-medium">Flex</strong>
        <div className="flex gap-0.5 rounded bg-foreground/5 p-0.5"><span className="flex-1 rounded bg-surface-thumb text-center">Row</span><span className="flex-1 text-center text-muted-foreground">Column</span></div>
        <Swap s={0.37} before={<Well label="Gap" value="3" />} after={<Well label="Gap" value="11" />} />
      </div>
    </div>
  );
}

function Vector() {
  const outline = "M57 92 C63 59 92 33 126 36 C151 38 181 33 199 19 C195 67 161 107 108 105 C88 104 73 100 57 92 Z";
  return (
    <div className="relative h-full">
      <svg viewBox="0 0 240 132" className="size-full">
        <path d={outline} fill="#97ac96" />
        <path d="M57 92 Q143 83 199 19 Q147 95 57 92" fill="#627c66" />
        <path d={outline} fill="none" stroke={BLUE} strokeWidth="1.5" pathLength={1} className={hm.draw} style={at(0.08, 0.34)} />
        <g className={hm.appear} style={at(0.4)}>
          <path d="M92 33 L151 38" stroke={BLUE} />
          <circle cx="92" cy="33" r="3" fill={BLUE} /><circle cx="151" cy="38" r="3" fill={BLUE} />
        </g>
        {[[57,92], [126,36], [199,19], [108,105]].map(([x,y], i) => (
          <rect key={x} x={x-3} y={y-3} width="6" height="6" fill="white" stroke={BLUE} strokeWidth="1.5"
            className={hm.appear} style={at(0.12 + i * 0.08)} />
        ))}
      </svg>
      <span className={cx(CHIP, INK, "absolute bottom-1 left-1")}><PenTool className="size-3" /> Pen</span>
      <Cursor from={[190, 113]} legs={[{ to: [126, 35], t: [0.2, 0.39] }]} show={[0.14, 0.61]} />
    </div>
  );
}

function FigmaImport() {
  return (
    <div className="flex h-full items-center justify-center gap-2">
      <div className={cx(PANEL, "shrink-0 p-2")}>
        <p className="flex items-center gap-1.5 whitespace-nowrap text-[10px] text-muted-foreground"><Link2 className="size-3" /> Figma link</p>
        {/* The hidden copy holds the panel at the typed link's full width. */}
        <p className={cx(MONO, INK, "mt-1 grid whitespace-nowrap")}>
          <span className="invisible col-start-1 row-start-1">figma.com/design</span>
          <Typed text="figma.com/design" s={0.06} l={0.18} className="col-start-1 row-start-1" />
        </p>
      </div>
      <ArrowRight className={cx("size-4", FAINT)} />
      <div className={cx(PANEL, "shrink-0 space-y-0.5 p-2 whitespace-nowrap")}>
        {[{ name: "Frame", Icon: Frame }, { name: "Nav", Icon: Layers }, { name: "Hero", Icon: Type }, { name: "Card", Icon: Square }, { name: "Button", Icon: Frame }].map(({ name, Icon }, i) => (
          <p key={name} className={cx("flex items-center gap-1.5 text-[10px] leading-[14px]", r.rise)} style={{ paddingLeft: i ? 8 : 0, ...at(0.22 + i * 0.045) }}>
            <Icon className="size-3 text-muted-foreground" />{name}
          </p>
        ))}
      </div>
    </div>
  );
}

function ReactLayer() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2.5">
      <div className={cx(PANEL, MONO, "w-[208px] px-2.5 py-1.5")}>
        <p>
          <span className={PURPLE}>import</span> <span className={INK}>{"{ motion }"}</span> <span className={PURPLE}>from</span> <span className={GREEN}>&quot;motion&quot;</span>
        </p>
        <p className={INK}>
          {"<"}
          <span className="text-[#4B93FF]">Toggle</span> plan=<span className={GREEN}>&quot;yearly&quot;</span> {"/>"}
        </p>
      </div>
      <div className={cx(PANEL, "flex items-center gap-2 rounded-full p-1")}>
        <span className={cx(MONO, "relative px-2.5", INK)}>
          <i className="absolute inset-0 rounded-full bg-white/15 light:bg-black/10" style={{ transform: `translateX(calc(${ease(0.3, 0.12)} * 100%))` }} />
          <span className="relative">Monthly</span>
        </span>
        <span className={cx(MONO, "relative px-2.5", INK)}>Yearly</span>
      </div>
    </div>
  );
}

function CodeOut() {
  const lines: [number, ReactNode][] = [
    [0, <><span className="text-[#4B93FF]">{"<div"}</span> className=<span className={GREEN}>&quot;flex gap-3&quot;</span>{">"}</>],
    [1, <><span className="text-[#4B93FF]">{"<img"}</span> src=<span className={GREEN}>&quot;./plan.png&quot;</span> {"/>"}</>],
    [1, <><span className="text-[#4B93FF]">{"<h2>"}</span>Pro<span className="text-[#4B93FF]">{"</h2>"}</span></>],
    [0, <span className="text-[#4B93FF]">{"</div>"}</span>],
  ];
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2">
      <div className={cx(PANEL, MONO, "w-[208px] px-2.5 py-2", INK)}>
        {lines.map(([indent, el], i) => (
          <p key={i} className={r.rise} style={{ paddingLeft: indent * 12, ...at(0.08 + i * 0.07) }}>
            {el}
          </p>
        ))}
      </div>
      <span className={cx(CHIP, INK, r.pop)} style={at(0.5)}>
        <Check className={cx("size-3", GREEN)} strokeWidth={2.5} />
        Copied as JSX
      </span>
    </div>
  );
}

function Comments() {
  return (
    <div className="relative h-full">
      <div className="absolute top-2 left-2">
        <FrameLabel>Checkout</FrameLabel>
        <Checkout width={96} />
      </div>
      <div className={cx("absolute top-9 left-[83px]", r.pop)} style={at(0.18)}>
        <Pin n={1} />
      </div>
      <div className={cx("absolute top-[65px] left-[75px]", r.rise)} style={at(0.28)}>
        <CommentBox text="Tighten this gap" className="!w-[158px]" />
      </div>
    </div>
  );
}

function CanvasCli() {
  const blocks = [
    { cls: "top-2 left-2 right-2 h-2.5", s: 0.3 },
    { cls: "top-7 left-2 w-[46%] h-9", s: 0.38 },
    { cls: "top-7 right-2 w-[44%] h-4", s: 0.46 },
    { cls: "top-12 right-2 w-[44%] h-4", s: 0.54 },
  ];
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2">
      <span className={cx(CHIP, INK, "w-[208px]")}>
        <span className={FAINT}>$</span>
        <Typed text="carbon canvas layer html" s={0.06} l={0.16} />
      </span>
      <div className={cx("relative h-[76px] w-[208px] rounded-[6px] border border-white/12 light:border-black/10", DOTS)}>
        {blocks.map((b, i) => (
          <i key={i} className={cx("absolute block rounded-[3px] bg-white/[0.12] ring-1 ring-white/20 light:bg-black/[0.06] light:ring-black/10", b.cls, r.rise)} style={at(b.s)} />
        ))}
        <span className={cx(CHIP, GREEN, "absolute right-2 bottom-2", r.pop)} style={at(0.64)}>
          <Check className="size-3" strokeWidth={2.5} />4 layers saved
        </span>
      </div>
    </div>
  );
}

function Previews() {
  const on = ease(0.2, 0.08);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2.5">
      <div className={cx(PANEL, "flex w-[200px] items-center gap-2 px-2.5 py-2")}>
        <span className="flex-1">
          <p className={cx(MONO, INK)}>pnpm dev</p>
          <p className={cx(MONO, MUTED, "flex items-center gap-1.5")}>
            <Swap
              s={0.3}
              before={<span className="flex items-center gap-1.5"><i className="size-1.5 rounded-full bg-white/30 light:bg-black/25" />Stopped</span>}
              after={<span className="flex items-center gap-1.5"><i className={cx("size-1.5 rounded-full", GREEN_BG)} />Running :5173</span>}
            />
          </p>
        </span>
        <span className="relative h-4 w-7 rounded-full bg-white/15 light:bg-black/15">
          <i className={cx("absolute inset-0 rounded-full", GREEN_BG)} style={{ opacity: on }} />
          <i className="absolute top-0.5 left-0.5 size-3 rounded-full bg-white shadow" style={{ transform: `translateX(calc(${on} * 12px))` }} />
        </span>
      </div>
      <div className={cx(PANEL, "w-[200px] overflow-hidden", r.rise)} style={at(0.38)}>
        <p className={cx(MONO, MUTED, "border-b border-white/10 px-2 py-1 light:border-black/10")}>localhost:5173</p>
        <div className="space-y-1.5 p-2">
          <i className={cx(BAR, "w-1/2")} />
          <i className={cx(BAR, "w-3/4")} />
        </div>
      </div>
    </div>
  );
}

function Capture() {
  const parts = ["top-2 left-2 right-2 h-2.5", "top-7 left-2 w-[55%] h-9", "top-7 right-2 w-[32%] h-9", "bottom-2 left-2 w-[40%] h-3"];
  return (
    <div className="flex h-full items-center justify-center gap-3">
      <div className={cx(PANEL, "relative h-[80px] w-[88px] overflow-hidden")}>
        {parts.map((p) => (
          <i key={p} className={cx("absolute block rounded-[2px] bg-white/15 light:bg-black/10", p)} />
        ))}
        <i className={cx("absolute inset-0 bg-white/40 light:bg-black/10", hm.blip)} style={at(0.2, 0.03)} />
      </div>
      <ArrowRight className={cx("size-4", FAINT)} />
      <div className={cx("relative h-[80px] w-[88px] rounded-[6px] border border-white/12 light:border-black/10", DOTS)}>
        {parts.map((p, i) => (
          <i key={p} className={cx("absolute block rounded-[2px] border border-dashed bg-[#4B93FF]/10", p, r.rise)} style={{ borderColor: BLUE, ...at(0.3 + i * 0.07) }} />
        ))}
      </div>
    </div>
  );
}

function Components() {
  const tint = (s: number) => (
    <Swap
      s={s}
      before={<i className="block size-full rounded-[4px] bg-white/25 light:bg-black/20" />}
      after={<i className={cx("block size-full rounded-[4px]", PURPLE_BG)} />}
      className="size-full"
    />
  );
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3">
      <div className="flex items-center gap-2">
        <span className={cx(PURPLE, "text-[12px]")}>◆</span>
        <span className="h-6 w-16">{tint(0.3)}</span>
        <span className={cx(MONO, MUTED)}>Button</span>
      </div>
      <div className="flex gap-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className={cx(PANEL, "flex flex-col items-center gap-1 p-1.5")}>
            <span className="h-5 w-12">{tint(0.42 + i * 0.06)}</span>
            <span className={cx(MONO, FAINT, "text-[9px]")}>◇ instance</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function CanvasMcp() {
  const clients = ["editor", "terminal", "agent"];
  return (
    <div className="relative h-full">
      <svg viewBox="0 0 240 132" className="absolute inset-0 size-full" fill="none">
        {clients.map((c, i) => {
          const d = `M84 ${30 + i * 36} C120 ${30 + i * 36}, 120 66, 150 66`;
          return (
            <g key={c}>
              <path d={d} className={LINE} strokeWidth="1.5" />
              <path d={d} pathLength={1} stroke={BLUE} strokeWidth="2" strokeLinecap="round" className={hm.pulse} style={at(0.1 + i * 0.18, 0.12)} />
            </g>
          );
        })}
      </svg>
      {clients.map((c, i) => (
        <span key={c} className={cx(CHIP, INK, "absolute left-4 w-[68px]")} style={{ top: 21 + i * 36 }}>
          {c}
        </span>
      ))}
      <div className={cx(PANEL, "absolute top-[44px] left-[150px] w-[76px] p-2 text-center")}>
        <p className={cx(MONO, FAINT)}>MCP</p>
        <p className={cx(MONO, INK)}>Canvas</p>
      </div>
    </div>
  );
}

function Alternatives() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2.5">
      <span className={cx(CHIP, INK)}>“A calmer pricing page”</span>
      <div className="flex gap-2">
        {["A", "B", "C"].map((v, i) => (
          <div key={v} className={cx("relative h-[64px] w-[60px] space-y-1.5 rounded-[6px] border border-dashed border-white/20 p-1.5 light:border-black/20", r.rise)} style={at(0.12 + i * 0.1)}>
            <i className={cx(BAR, i === 1 ? "w-full" : "w-2/3")} />
            <i className={cx("block rounded-[3px] bg-white/[0.08] light:bg-black/[0.05]", i === 2 ? "h-6" : "h-4")} />
            <span className={cx(MONO, FAINT, "absolute right-1.5 bottom-1")}>{v}</span>
            {i === 1 && <i className={cx("absolute -inset-[3px] rounded-[8px] ring-2 ring-[#3DD68C] light:ring-[#0B8A5A]", hm.appear)} style={at(0.6)} />}
          </div>
        ))}
      </div>
    </div>
  );
}

function InspectToCode() {
  return (
    <div className="flex h-full items-center justify-center gap-3">
      <div className="relative rounded-[6px] border border-dashed border-white/20 p-3 light:border-black/20">
        <span className={cx(MONO, INK, "inline-block rounded-[4px] bg-white/15 px-2 py-1 whitespace-nowrap light:bg-black/10")}>Choose plan</span>
        <span className={cx("absolute inset-2 rounded-[5px] border", hm.appear)} style={{ borderColor: BLUE, ...at(0.12) }} />
        <MousePointer2 className={cx("absolute -right-1 -bottom-1 size-3.5", INK)} />
      </div>
      <div className="space-y-1.5">
        <p className={cx(CHIP, INK, r.rise)} style={at(0.3)}>
          <span className="text-[#4B93FF]">{"<PlanButton />"}</span>
        </p>
        <p className={cx(CHIP, INK, r.rise)} style={at(0.42)}>
          <i className={cx("size-2 rounded-[2px]", PURPLE_BG)} />
          --accent
        </p>
        <p className={cx(MONO, FAINT, r.rise)} style={at(0.54)}>
          ui/PlanButton.tsx:14
        </p>
      </div>
    </div>
  );
}

/* ──────────────────────────── Platform ──────────────────────────── */

function Background() {
  const windowOpacity = `calc(1 - ${ease(0.23, 0.045)} + ${ease(0.74, 0.045)})`;
  return (
    <div className="flex h-full items-center justify-center gap-3">
      <div className="relative h-[112px] w-[160px] overflow-hidden rounded-lg border border-border bg-[url('/carbon-backdrop.webp')] bg-cover bg-center">
        <div className={cx(PANEL, "absolute inset-x-2 top-4 overflow-hidden rounded-md")} style={{
          opacity: windowOpacity,
          transform: `translateY(calc((1 - ${windowOpacity}) * 7px))`,
        }}>
          <div className="flex items-center gap-1 border-b border-border p-1.5">
            <i className="size-1.5 rounded-full bg-[#fc605b]" /><i className="size-1.5 rounded-full bg-[#fdbb40]" /><i className="size-1.5 rounded-full bg-[#34c749]" />
            <span className="ml-1 text-[9px]">Carbon</span>
          </div>
          <div className="px-2 py-1 text-[10px]"><p>Fix checkout</p><p className="text-muted-foreground">Write tests</p></div>
        </div>
      </div>
      <Terminal title="Background server" className="w-[192px]">
        <p><span className={FAINT}>$ </span>carbon session ls</p>
        {["Fix checkout", "Write tests"].map((name, i) => <p key={name} className="flex items-center gap-1">
          <Status s={0.42 + i * 0.16} /><span className="text-foreground">{name}</span>
          <Swap className="ml-auto" s={0.42 + i * 0.16} before="running" after="done" />
        </p>)}
      </Terminal>
    </div>
  );
}

function LinuxServer() {
  return (
    <div className="flex h-full items-center justify-center">
      <Terminal className="w-[236px]" title="root@vps">
        <p className={cx(INK, "text-[9px]")}>
          <span className={FAINT}>$ </span>
          <Typed text="curl -fsSL carbonhq.sh/install.sh | sh" s={0.04} l={0.2} />
        </p>
        <p className="flex h-[14px] items-center">
          <i className={cx("block h-1 rounded-full", GREEN_BG, r.grow)} style={at(0.28, 0.24)} />
        </p>
        <p className={cx(GREEN, hm.appear)} style={at(0.54)}>✓ carbon server running</p>
        <p className={cx(hm.appear)} style={at(0.6)}>
          <span className={FAINT}>↳ </span>pair it from Settings
        </p>
      </Terminal>
    </div>
  );
}

function Device({ label, phone }: { label: string; phone?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className={cx(PANEL, phone ? "h-[66px] w-[38px] rounded-[8px] p-1.5" : "h-[52px] w-[78px] p-1.5")}>
        <div className="space-y-1">
          <i className={cx(BAR, "w-full")} />
          <i className={cx(BAR, "w-2/3")} />
          <i className={cx(BAR, "w-4/5")} />
        </div>
      </div>
      <span className={cx(MONO, MUTED)}>{label}</span>
    </div>
  );
}

function Remote() {
  return (
    <div className="flex h-full items-center justify-center gap-3">
      <Device label="This Mac" />
      <span className="relative h-px w-16 bg-white/15 light:bg-black/15">
        {[0, 1, 2].map((i) => (
          <i key={i} className={cx("absolute -top-[2px] left-0 size-[5px] rounded-full", GREEN_BG, hm.travel)} style={{ "--x0": 0, "--y0": 0, "--x1": 58, "--y1": 0, ...at(0.1 + i * 0.22, 0.14) } as CSSProperties} />
        ))}
        {[0, 1].map((i) => (
          <i key={i} className={cx("absolute -top-[2px] left-0 size-[5px] rounded-full", PURPLE_BG, hm.travel)} style={{ "--x0": 58, "--y0": 0, "--x1": 0, "--y1": 0, ...at(0.2 + i * 0.22, 0.14) } as CSSProperties} />
        ))}
      </span>
      <Device label="On the road" />
    </div>
  );
}

function Cli() {
  const rows = [
    { name: "Fix login", st: "in_progress", c: "bg-[#C98BFF]" },
    { name: "Write tests", st: "completed", c: GREEN_BG },
    { name: "Review", st: "idle", c: "bg-white/30 light:bg-black/25" },
  ];
  return (
    <div className="flex h-full items-center justify-center">
      <Terminal className="w-[216px]">
        <p className={INK}>
          <span className={FAINT}>$ </span>
          <Typed text="carbon session ls" s={0.04} l={0.14} />
        </p>
        {rows.map((row, i) => (
          <p key={row.name} className={cx("flex items-center gap-2", r.rise)} style={at(0.26 + i * 0.07)}>
            <i className={cx("size-1.5 rounded-full", row.c)} />
            <span className={cx(INK, "w-[76px]")}>{row.name}</span>
            {row.st}
          </p>
        ))}
      </Terminal>
    </div>
  );
}

function Share() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2">
      <span className={cx(CHIP, INK)}>
        <i className={cx("size-1.5 rounded-full", GREEN_BG)} />
        localhost:5173
      </span>
      <span className={cx("h-4 w-px bg-white/20 light:bg-black/15")} />
      <span className={cx(CHIP, INK, r.pop)} style={at(0.2)}>
        <Typed text="https://calm-owl.opentunnel.xyz" s={0.24} l={0.2} />
      </span>
      <span className={cx(MONO, GREEN, "flex items-center gap-1", hm.blip)} style={at(0.5, 0.3)}>
        <Check className="size-3" strokeWidth={2.5} />
        Link copied
      </span>
    </div>
  );
}

function Profiles() {
  const view = (name: "Work" | "Personal", projects: string[]) => (
    <span className={cx(PANEL, "block w-[204px] overflow-hidden text-left text-[11px]")}>
      <span className="block px-3 pt-2 text-muted-foreground">{name}</span>
      {projects.map(project => <span key={project} className="flex items-center gap-2 px-3 py-1"><Folder className="size-3.5 text-muted-foreground" />{project}</span>)}
      <ProfileSwitcher value={name} />
    </span>
  );
  return (
    <div className="relative grid h-full place-items-center">
      <Swap s={0.45} before={view("Work", ["storefront", "checkout"])} after={view("Personal", ["portfolio", "sketchbook"])} />
      <Cursor from={[196, 120]} legs={[{ to: [151, 103], t: [0.22, 0.43] }]} show={[0.17, 0.53]} />
    </div>
  );
}

function Phone() {
  return (
    <div className="relative flex h-full items-start justify-center overflow-hidden">
      <div className="mt-1 w-[148px] rounded-[23px] border-[3px] border-[#55575b] bg-background p-2 text-[10px] shadow-lg">
        <div className="mb-1.5 flex items-center justify-between px-1 text-[8px]"><b>9:41</b><i className="h-2 w-8 rounded-full bg-black" /><i className="h-1.5 w-3 rounded-sm bg-current" /></div>
        <p className="mb-1 font-semibold">Review checkout</p>
        <div className="grid">
          <div className={cx(PANEL, "col-start-1 row-start-1 space-y-1 px-1.5 py-1", hm.fadeOut)} style={at(0.54)}>
            <p className="flex items-center gap-1 text-[8px] text-muted-foreground"><Hand className="size-2.5" /> Needs your permission</p>
            <b>Run tests</b><code className="block rounded bg-foreground/5 px-1">pnpm test</code>
            <span className="block rounded bg-primary text-center text-primary-foreground">Allow once</span>
            <span className="block text-center text-destructive">Deny</span>
          </div>
          <div className={cx("col-start-1 row-start-1 rounded-md bg-card p-2", r.rise)} style={at(0.57)}>
            <code>$ pnpm test</code><p className="mt-1 flex items-center gap-1 text-accent-add"><Check className="size-3" /> Tests passed</p>
          </div>
        </div>
      </div>
      <Click x={119} y={92} s={0.51} />
    </div>
  );
}

function Spaces() {
  return (
    <div className="grid h-full grid-cols-[101px_116px] content-center justify-center gap-2">
      <div className={cx(PANEL, "flex flex-col overflow-hidden")}>
        <div className="flex-1 px-2.5 py-2 text-[10px]">
          <p className="font-semibold">Launch plan</p>
          {["Prepare the demo", "Record the tour", "Publish"].map((line, i) => (
            <p key={line} className={cx("mt-1 flex items-center gap-1 text-[8px] leading-3", hm.appear)} style={at(0.1 + i * 0.07)}>
              <span className="size-2 shrink-0 rounded-[2px] border border-border" />{line}
            </p>
          ))}
        </div>
        <p className="border-t border-border px-2 py-1 text-[10px]">Launch plan</p>
      </div>
      <div className={cx(PANEL, "flex flex-col overflow-hidden", r.rise)} style={at(0.38)}>
        <div className="relative flex-1 bg-[#e5d09d] p-2 text-[#312919]">
          <span className="absolute right-2 bottom-2 size-8 rounded-full border-[7px] border-[#bc5034]" />
          <span className="relative block font-serif text-[15px] leading-4">Launch<br />briefing</span>
        </div>
        <p className="border-t border-border px-2 py-1 text-[10px]">Launch briefing</p>
      </div>
    </div>
  );
}

function SharedMcp() {
  const centerY = ART_HEIGHT / 2;
  const rows = AGENTS.map((agent, i) => ({
    ...agent,
    y: centerY + (i - (AGENTS.length - 1) / 2) * 24,
  }));
  return (
    <div className="relative h-full">
      <svg viewBox="0 0 240 132" className="absolute inset-0 size-full" fill="none">
        {rows.map(({ name, y }, i) => {
          const d = `M84 ${centerY} C120 ${centerY}, 128 ${y}, 158 ${y}`;
          return (
            <g key={name}>
              <path d={d} className={LINE} strokeWidth="1.5" />
              <path d={d} pathLength={1} stroke="#3DD68C" strokeWidth="2" strokeLinecap="round" className={hm.pulse} style={at(0.12 + i * 0.06, 0.12)} />
            </g>
          );
        })}
      </svg>
      <div className={cx(PANEL, "absolute top-1/2 left-3 w-[72px] -translate-y-1/2 p-2")}>
        <p className={cx(MONO, FAINT)}>MCP</p>
        <p className={cx(MONO, INK)}>linear</p>
      </div>
      {rows.map(({ G, name, y }) => (
        <span key={name} className={cx(CHIP, INK, "absolute left-[158px] w-[68px] -translate-y-1/2")} style={{ top: y }}>
          <G className="size-3 shrink-0" />
          <span className="truncate">{name}</span>
        </span>
      ))}
    </div>
  );
}

function Secrets() {
  return (
    <div className="relative grid h-full items-center px-2 text-[11px]">
      <div className={cx(PANEL, "col-start-1 row-start-1 space-y-1.5 rounded-xl p-2.5", hm.fadeOut)} style={at(0.55)}>
        <p className="flex items-center gap-1.5 text-muted-foreground"><KeyRound className="size-3.5" /> One-time secret</p>
        <code className="block rounded border border-border px-2 py-1">vercel deploy</code>
        <div className="flex items-center gap-2"><span>VERCEL_TOKEN</span><span className="font-mono"><Typed text="••••••••" s={0.18} l={0.14} /></span></div>
        <span className="inline-block rounded bg-primary px-2 py-1 text-primary-foreground">Run with secret</span>
      </div>
      <div className={cx("col-start-1 row-start-1 flex items-start gap-2 px-1", r.rise)} style={at(0.57)}>
        <Check className="mt-0.5 size-3.5 shrink-0 text-accent-add" />
        <p><strong>VERCEL_TOKEN</strong> handed to the command once. Carbon discarded its copy.</p>
      </div>
    </div>
  );
}

function Stance({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="w-[176px] rounded-[6px] border border-dashed border-white/20 px-2.5 py-1.5 light:border-black/20">
      <p className={cx(MONO, FAINT)}>{label}</p>
      <p className={cx(MONO, INK)}>{children}</p>
    </div>
  );
}

function SaferSpawn() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1.5">
      <Stance label="Parent session">auto</Stance>
      <span className={cx("h-3 w-px bg-white/20 light:bg-black/15")} />
      <Stance label="Spawned session">
        <Swap
          s={0.36}
          before={<span>bypassPermissions</span>}
          after={
            <span className="flex items-center gap-2">
              <span className="line-through opacity-40">bypass</span>
              <span className={GREEN}>auto</span>
            </span>
          }
        />
      </Stance>
    </div>
  );
}

function AtomMemory() {
  return (
    <div className="flex h-full items-center justify-center gap-2.5 text-[11px]">
      <div className={cx(PANEL, "w-[178px] p-2.5")}>
        <p className="flex items-center gap-1.5 font-medium"><Atom className={cx("size-3.5", PURPLE)} /> Scout</p>
        <p className={cx("mt-2 rounded-md bg-foreground/5 px-2 py-1.5", MUTED)}>Always include a testing section.</p>
        <p className={cx("mt-1 px-2 py-1", hm.appear)} style={at(0.25)}>I’ll remember that.</p>
      </div>
      <ArrowRight className={cx("size-4 shrink-0", FAINT, hm.appear)} style={at(0.36)} />
      <div className={cx(PANEL, "w-[154px] p-2.5")}>
        <p className={cx("flex items-center gap-1.5", FAINT)}><BookOpen className="size-3.5" /> Library / Memory</p>
        <div className={cx("mt-2 rounded-md border border-border px-2 py-1.5", r.rise)} style={at(0.41)}>
          <p>Release notes</p>
          <p className={MUTED}>Include testing</p>
        </div>
      </div>
    </div>
  );
}

function AtomRoutines() {
  return (
    <div className="grid h-full place-items-center text-[11px]">
      <div className={cx(PANEL, "w-[208px] p-2.5")}>
        <p className={cx("flex items-center gap-1.5", FAINT)}><CalendarClock className="size-3.5" /> Activity / Routines</p>
        <p className="mt-2 font-medium">Weekly release check</p>
        <p className={MUTED}>Fridays at 09:00</p>
        <div className="mt-2 border-t border-border pt-2">
          <Swap s={0.29} before={<span className={MUTED}>Next run · Friday</span>} after={
            <span className="flex items-center gap-1.5">
              <Status s={0.62} />
              <Swap s={0.62} before="Checking merged PRs…" after={<span className={GREEN}>Release summary ready</span>} />
            </span>
          } />
        </div>
      </div>
    </div>
  );
}

function AtomTasks() {
  return (
    <div className="grid h-full place-items-center text-[11px]">
      <div className={cx(PANEL, "w-[208px] p-2.5")}>
        <p className="flex items-center gap-1.5"><Atom className={cx("size-3.5", PURPLE)} /> Scout <span className={FAINT}>/ Tasks</span></p>
        <p className={cx("mt-2", MUTED)}>Review Friday’s release notes.</p>
        <div className={cx("mt-2 flex items-center gap-2 rounded-md border border-border p-2", r.rise)} style={at(0.24)}>
          <Folder className="size-3.5 shrink-0 text-muted-foreground" />
          <div className="flex-1"><p>Review release notes</p><p className={FAINT}>carbonhq · Task</p></div>
          <Status s={0.61} />
        </div>
      </div>
    </div>
  );
}

function AtomQuestions() {
  return (
    <div className="grid h-full place-items-center text-[11px]">
      <div className={cx(PANEL, "w-[208px] p-2.5")}>
        <p className="flex items-center gap-1.5"><Atom className={cx("size-3.5", PURPLE)} /> Scout</p>
        <div className={cx("mt-2 rounded-md border border-border p-2", r.rise)} style={at(0.13)}>
          <p className={FAINT}>Review release notes</p>
          <p className="mt-0.5">Include beta changes?</p>
          <div className="mt-1.5">
            <Swap s={0.5} before={<span className={cx(CHIP, MUTED)}>Stable only</span>} after={
              <span className={cx(CHIP, GREEN)}><Check className="size-3" /> Replied: Stable only</span>
            } />
          </div>
        </div>
      </div>
    </div>
  );
}

function AtomTabs() {
  return (
    <div className="grid h-full place-items-center text-[11px]">
      <div className={cx(PANEL, "w-[216px] overflow-hidden")}>
        <div className="flex items-center gap-1.5 border-b border-border p-2">
          <Atom className={cx("size-3.5 shrink-0", PURPLE)} />
          <span className={CHIP}>Scout</span>
          <span className={cx(CHIP, "relative")}>
            <span className={cx("pointer-events-none absolute inset-0 rounded-md bg-foreground/10", hm.appear)} style={at(0.38)} />
            Review notes
          </span>
        </div>
        <div className="p-2.5">
          <Swap s={0.38} before={<span className={MUTED}>Switching back to Scout…</span>} after={
            <span><span className={FAINT}>Review notes / Plan</span><span className="mt-1 block">Verify the changelog</span></span>
          } />
        </div>
      </div>
    </div>
  );
}

function AtomsBoard() {
  return (
    <div className="grid h-full place-items-center text-[11px]">
      <div className={cx(PANEL, "w-[216px] p-2.5")}>
        <p className={cx("flex items-center gap-1.5", FAINT)}>
          <Atom className={cx("size-3.5", PURPLE)} /> atoms/scout
          <span className={cx(CHIP, "ml-auto")}>Private</span>
        </p>
        <p className="mt-2 border-t border-border pt-1.5"><span className={PURPLE}>@Scout</span> Any gaps in the release notes?</p>
        <div className={cx("mt-1.5 ml-1 border-l border-border py-0.5 pl-2", r.rise)} style={at(0.39)}>
          <p className="flex items-center gap-1.5 font-medium">
            Scout <span className={FAINT}>· thread reply</span>
          </p>
          <p className={MUTED}>Add a note about testing.</p>
        </div>
      </div>
    </div>
  );
}

function AtomBoardsUi() {
  const mention = "text-[#65D9FF] light:text-[#08718B]";
  return (
    <div className="grid h-full place-items-center text-[11px] leading-[14px]">
      <div className={cx(PANEL, "grid h-[124px] w-[378px] grid-cols-[102px_1fr] overflow-hidden")}>
        <div className="space-y-1.5 border-r border-border p-2">
          <p className="font-medium">Atoms</p>
          <p className={cx("text-[10px]", FAINT)}>Board</p>
          <p className={cx("flex items-center gap-1", FAINT)}><Inbox className="size-2.5" /> Inbox</p>
          <p className="-mx-1 flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[10px]">
            <Hash className="size-2.5 shrink-0" /> www/production
          </p>
        </div>
        <div className="relative bg-background">
          <p className="flex items-center gap-1 border-b border-border px-2 py-1.5 font-medium">
            <Hash className={cx("size-3", FAINT)} /> www/production
          </p>
          <div className="w-[142px] px-1.5 pt-1.5">
            <p className={cx("px-1.5", FAINT)}>Deploy finished.</p>
            <div className={cx("mt-1 rounded bg-muted px-1.5 py-1", r.rise)} style={at(0.34)}>
              <p><span className={cx("font-medium", mention)}>@buildie</span> Docs 404?</p>
              <Swap
                s={0.57}
                className="mt-0.5 text-[10px]"
                before={<span className={FAINT}>Buildie is reading…</span>}
                after={<span className={mention}>1 reply</span>}
              />
            </div>
          </div>
          <div className={cx("absolute bottom-1.5 left-1.5 flex w-[130px] items-center justify-between rounded-md border border-border bg-card px-1.5 py-1 text-[10px]", FAINT)}>
            <span>Message channel…</span>
            <ArrowUp className="size-2.5" />
            <span className={cx("absolute inset-y-px right-5 left-1.5 flex items-center bg-card", mention, hm.blip)} style={at(0.08, 0.21)}>@bu</span>
          </div>
          <div className={cx(PANEL, "absolute bottom-8 left-1.5 w-[130px] p-1", hm.blip)} style={at(0.12, 0.17)}>
            <p className={cx("px-1 text-[10px]", FAINT)}>Wakes and answers here</p>
            <p className="mt-0.5 flex items-center gap-1 rounded bg-muted px-1 py-0.5">
              <Atom className={cx("size-3", mention)} /> Buildie <span className={FAINT}>@buildie</span>
            </p>
          </div>
          <div
            className={cx("absolute inset-y-0 right-0 w-[132px] border-l border-border bg-card", hm.appear)}
            style={at(0.61, 0.045, { transform: `translateX(calc((1 - ${ease(0.61, 0.045)}) * 8px))` })}
          >
            <p className={cx("border-b border-border px-2 py-1.5", FAINT)}>Thread</p>
            <div className="px-2 pt-1.5">
              <p className="font-medium">Docs 404 after deploy</p>
              <div className={cx("mt-1.5 rounded-md bg-muted px-1.5 py-1", r.rise)} style={at(0.68)}>
                <p className="flex items-center gap-1 font-medium"><Atom className={cx("size-3", mention)} /> Buildie</p>
                <p className={FAINT}>Fixed the docs rewrite. PR opened.</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/// A gallery row whose Add button is clicked at `s`, or never when `s` is absent.
function GalleryRow({ name, meta, icon, s, verb = "Add" }: { name: string; meta: string; icon: ReactNode; s?: number; verb?: "Add" | "Install" }) {
  const add = <span className={cx(CHIP, MUTED)}><Plus className="size-2.5" /> {verb}</span>;
  return (
    <div className="flex items-center gap-2 border-t border-border py-1">
      {icon}
      <p className="min-w-0 flex-1 truncate">{name} <span className={FAINT}>· {meta}</span></p>
      <span className="relative shrink-0">
        {s === undefined ? add : (
          <>
            <Swap s={s} before={add} after={<span className={cx(CHIP, GREEN)}><Check className="size-2.5" /> {verb === "Add" ? "Added" : "Installed"}</span>} />
            <Click x={20} y={10} s={s - 0.03} />
          </>
        )}
      </span>
    </div>
  );
}

function AtomGallery() {
  const atom = (color: string) => <Atom className={cx("size-3.5 shrink-0", color)} />;
  return (
    <div className="grid h-full place-items-center text-[11px]">
      <div className={cx(PANEL, "w-[216px] px-2.5 pt-2 pb-1")}>
        <p className={cx("flex items-center gap-1.5 pb-1.5", FAINT)}><Atom className="size-3.5" /> Atom gallery</p>
        <GalleryRow name="Herald" meta="release notes" icon={atom(PURPLE)} />
        <GalleryRow name="Triage" meta="new issues" icon={atom("text-[#65D9FF] light:text-[#08718B]")} s={0.45} />
        <GalleryRow name="Tidy" meta="stale branches" icon={atom(GREEN)} />
      </div>
    </div>
  );
}

function Mods() {
  return (
    <div className="grid h-full place-items-center text-[11px]">
      <div className={cx(PANEL, "w-[216px] px-2.5 pt-2 pb-1")}>
        <p className={cx("flex items-center gap-1.5 pb-1.5", FAINT)}>
          <Puzzle className="size-3.5" /> Mods
          <span className={cx("ml-auto", GREEN, r.rise)} style={at(0.58)}>Midnight theme on</span>
        </p>
        <GalleryRow name="Midnight" meta="theme" verb="Install" icon={<i className="size-3.5 shrink-0 rounded-full bg-[linear-gradient(135deg,#1d2b64,#7f53ac)]" />} s={0.4} />
        <GalleryRow name="Standup" meta="panel" verb="Install" icon={<Square className={cx("size-3.5 shrink-0", FAINT)} />} />
        <GalleryRow name="/ship" meta="command" verb="Install" icon={<TerminalSquare className={cx("size-3.5 shrink-0", FAINT)} />} />
      </div>
    </div>
  );
}

/// Every card's art, by the `art` key its item carries. `dur` is one loop.
export const ART = {
  "atom-memory": { Draw: AtomMemory, dur: "9s" },
  "atom-routines": { Draw: AtomRoutines, dur: "8s" },
  "atom-tasks": { Draw: AtomTasks, dur: "8s" },
  "atom-questions": { Draw: AtomQuestions, dur: "8s" },
  "atom-tabs": { Draw: AtomTabs, dur: "7s" },
  "atoms-board": { Draw: AtomsBoard, dur: "8s" },
  "atoms-board-ui": { Draw: AtomBoardsUi, dur: "9s" },
  "atom-gallery": { Draw: AtomGallery, dur: "7s" },
  harnesses: { Draw: Harnesses, dur: "9s" },
  worktrees: { Draw: Worktrees, dur: "8s" },
  changes: { Draw: Changes, dur: "8s" },
  approvals: { Draw: Approvals, dur: "7s" },
  issues: { Draw: Issues, dur: "7s" },
  crew: { Draw: Crew, dur: "10s" },
  dictation: { Draw: Dictation, dur: "7s" },
  browser: { Draw: Browser, dur: "10s" },
  inspect: { Draw: InspectAsk, dur: "8s" },
  terminals: { Draw: Terminals, dur: "7s" },
  automations: { Draw: Automations, dur: "8s" },
  transcript: { Draw: Transcript, dur: "7s" },
  workspace: { Draw: Workspace, dur: "9s" },
  layout: { Draw: Layout, dur: "6s" },
  vector: { Draw: Vector, dur: "7s" },
  figma: { Draw: FigmaImport, dur: "7s" },
  react: { Draw: ReactLayer, dur: "6s" },
  codeOut: { Draw: CodeOut, dur: "7s" },
  comments: { Draw: Comments, dur: "8s" },
  canvasCli: { Draw: CanvasCli, dur: "9s" },
  previews: { Draw: Previews, dur: "7s" },
  capture: { Draw: Capture, dur: "7s" },
  components: { Draw: Components, dur: "6s" },
  canvasMcp: { Draw: CanvasMcp, dur: "6s" },
  alternatives: { Draw: Alternatives, dur: "7s" },
  inspectCode: { Draw: InspectToCode, dur: "7s" },
  background: { Draw: Background, dur: "10s" },
  linux: { Draw: LinuxServer, dur: "8s" },
  remote: { Draw: Remote, dur: "6s" },
  cli: { Draw: Cli, dur: "7s" },
  share: { Draw: Share, dur: "7s" },
  profiles: { Draw: Profiles, dur: "8s" },
  phone: { Draw: Phone, dur: "8s" },
  spaces: { Draw: Spaces, dur: "7s" },
  sharedMcp: { Draw: SharedMcp, dur: "6s" },
  secrets: { Draw: Secrets, dur: "8s" },
  safer: { Draw: SaferSpawn, dur: "7s" },
  mods: { Draw: Mods, dur: "7s" },
} as const;

export type ArtId = keyof typeof ART;

export const ART_HEIGHT = 132;

/// A card's art, scaled to its column. Wide cards reserve room for the surrounding controls.
export function Art({ id, wide }: { id: ArtId; wide?: boolean }) {
  const { Draw, dur } = ART[id];
  const width = wide ? 392 : 240;
  return (
    <Fit width={width} height={ART_HEIGHT}>
      <PlayWhenVisible className="size-full">
        <div aria-hidden inert data-app-window className={cx(hm.timeline, "relative size-full overflow-hidden text-foreground")} style={{ "--dur": dur, animationDelay: "calc(var(--dur) * var(--phase, -0.22))" } as CSSProperties}>
          <Draw />
        </div>
      </PlayWhenVisible>
    </Fit>
  );
}
