import type { ReactNode } from "react";
import { count, money, pct } from "./format";
import { Molecule } from "./Molecule";
import {
  ASSUMPTIONS, CAP_TABLE, ENTERPRISE, INFRA_PER_USER, PLANS, RESULTS, SCENARIOS, YEARS, lifetimeValue, runwayWithoutRevenue,
  type YearResult,
} from "./model";
import s from "./slides.module.css";

export type Slide = { id: string; chapter: string; render: () => ReactNode };

const REPORT = "Carbon ADE market research, December 2026";

function Title({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <h2 className={s.title} data-wide={wide || undefined}>{children}</h2>;
}

function Lead({ children }: { children: ReactNode }) {
  return <p className={s.lead}>{children}</p>;
}

function Source({ children }: { children: ReactNode }) {
  return <p className={s.source}>{children}</p>;
}

function Tag({ kind = "proposal" }: { kind?: "proposal" | "placeholder" | "assumption" }) {
  const text = { proposal: "Proposal", placeholder: "Placeholder", assumption: "Assumption" }[kind];
  return <span className={s.tag} data-kind={kind}>{text}</span>;
}

/// One cell of the feature matrix: a filled dot, a half dot, or a dash.
function Mark({ v }: { v: string }) {
  if (v === "y") return <span className={s.dot} aria-label="Yes" />;
  if (v === "p") return <span className={s.half} aria-label="Partial" />;
  if (v === "n") return <span className={s.dash} aria-label="No">—</span>;
  return <span className={s.cellText}>{v}</span>;
}

/// The three statements share one layout: a row per line, a column per year,
/// the four scenarios side by side.
function Statement({ rows }: { rows: { label: string; get: (r: YearResult) => string; strong?: boolean; sub?: boolean }[] }) {
  return (
    <table className={s.stmt}>
      <thead>
        <tr>
          <th />
          {SCENARIOS.map((sc) => (
            <th key={sc.id} colSpan={3} className={s.scenarioHead} data-goal={sc.id === "goal" || undefined}>{sc.name}</th>
          ))}
        </tr>
        <tr>
          <th />
          {SCENARIOS.flatMap((sc) => YEARS.map((y, i) => (
            <th key={`${sc.id}${y}`} className={s.yearHead} data-first={i === 0 || undefined}>{y}</th>
          )))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.label} data-strong={row.strong || undefined} data-sub={row.sub || undefined}>
            <th scope="row">{row.label}</th>
            {SCENARIOS.flatMap((sc) => RESULTS[sc.id].map((r, i) => (
              <td key={`${sc.id}${r.year}`} data-first={i === 0 || undefined} data-goal={sc.id === "goal" || undefined}>
                {row.get(r)}
              </td>
            )))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/// Year-end ARR per scenario on a log scale, so the low case stays readable
/// beside the high case's $145M.
function ArrChart() {
  const W = 720, H = 400, left = 64, bottom = 34, top = 16;
  const min = Math.log10(5e5), max = Math.log10(2e8);
  const y = (v: number) => top + (H - top - bottom) * (1 - (Math.log10(v) - min) / (max - min));
  const group = (W - left) / 3;
  const bar = 34;
  const ticks = [1e6, 1e7, 1e8];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={s.chart} role="img" aria-label="Year-end ARR by scenario, log scale">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={left} x2={W} y1={y(t)} y2={y(t)} className={s.grid} />
          <text x={left - 10} y={y(t) + 5} textAnchor="end" className={s.axis}>${t / 1e6}M</text>
        </g>
      ))}
      {YEARS.map((year, yi) => (
        <g key={year}>
          {SCENARIOS.map((sc, si) => {
            const v = sc.years[yi].ssArr + sc.years[yi].entArr;
            const x = left + group * yi + (group - bar * 4 - 18) / 2 + si * (bar + 6);
            return (
              <g key={sc.id}>
                <rect x={x} y={y(v)} width={bar} height={H - bottom - y(v)} rx={4} className={s.bar} data-scenario={sc.id} />
                <text x={x + bar / 2} y={y(v) - 7} textAnchor="middle" className={s.barLabel}>{money(v).replace(".0M", "M")}</text>
              </g>
            );
          })}
          <text x={left + group * yi + group / 2} y={H - 8} textAnchor="middle" className={s.axis}>{year}</text>
        </g>
      ))}
    </svg>
  );
}

function Legend() {
  return (
    <div className={s.legend}>
      {SCENARIOS.map((sc) => <span key={sc.id}><i data-scenario={sc.id} />{sc.name}</span>)}
    </div>
  );
}

const goal = RESULTS.goal;
const goal2029 = SCENARIOS.find((sc) => sc.id === "goal")!.years[2];
const lowestCash = SCENARIOS.flatMap((sc) => RESULTS[sc.id].map((r) => ({ name: sc.name, year: r.year, cash: r.cash })))
  .reduce((a, b) => (b.cash < a.cash ? b : a));
const selfServeMargin =
  PLANS.reduce((sum, p, i) => sum + [0.5, 0.34, 0.16][i] * p.price * (p.margin[0] + p.margin[1]) / 2, 0) / goal2029.arpu
  - ASSUMPTIONS.paymentFees - INFRA_PER_USER / goal2029.arpu;
const entMargin = (ENTERPRISE.margin[0] + ENTERPRISE.margin[1]) / 2 - ASSUMPTIONS.paymentFees
  - (INFRA_PER_USER * ASSUMPTIONS.enterpriseSeats) / ENTERPRISE.price;
const ltvSelfServe = lifetimeValue(goal2029.arpu, selfServeMargin, ASSUMPTIONS.churn.selfServe);
const ltvEnterprise = lifetimeValue(ENTERPRISE.price, entMargin, ASSUMPTIONS.churn.enterprise);

export const SLIDES: Slide[] = [
  {
    id: "cover", chapter: "Carbon",
    render: () => (
      <div className={s.cover}>
        <div className={s.coverText}>
          <p className={s.kicker}>Business plan · December 2026</p>
          <h1 className={s.coverTitle}>Carbon is code, design and every agent, in one workspace.</h1>
          <p className={s.coverMeta}>Matthieu Duchatellier, founder · carbonhq.sh · Raising $2M on a SAFE</p>
        </div>
        <Molecule size={560} />
      </div>
    ),
  },
  {
    id: "purpose", chapter: "Purpose",
    render: () => (
      <>
        <div className={s.statement}>
          <p className={s.statementText} data-size="hero">
            Carbon puts intelligence in everyone&apos;s hands, so anyone can build what they imagine.
          </p>
        </div>
      </>
    ),
  },
  {
    id: "path", chapter: "Purpose",
    render: () => (
      <>
        <Title>One workspace first, then the compute and the AI behind it.</Title>
        <ol className={s.path}>
          <li className={s.step}>
            <span className={s.stepNo}>01</span>
            <p className={s.stepWhen}>The product · now</p>
            <p className={s.stepTitle}>A free, open-source workspace</p>
            <p className={s.stepText}>Write code, design on a canvas and make documents and videos beside Claude Code, Codex, pi, Grok, Antigravity, fx, Mistral or any ACP agent.</p>
          </li>
          <li className={s.step} data-tone="wash">
            <span className={s.stepNo}>02</span>
            <p className={s.stepWhen}>The business today · 2027</p>
            <p className={s.stepTitle}>Cloud plans for the agents</p>
            <p className={s.stepText}>The app stays free. Cloud plans sell machine minutes and AI credits from $15 a month, and enterprise plans follow in mid 2027.</p>
          </li>
          <li className={s.step} data-tone="ink">
            <span className={s.stepNo}>03</span>
            <p className={s.stepWhen}>The business next · 2028+</p>
            <p className={s.stepTitle}>Own infrastructure, gateway and models</p>
            <p className={s.stepText}>Carbon&apos;s own machines under the cloud plans, an AI gateway that makes credits cheaper, then Carbon&apos;s own coding models.</p>
          </li>
        </ol>
      </>
    ),
  },
  {
    id: "problem", chapter: "Problem",
    render: () => (
      <>
        <Title>Agents write the code now. Running them has become the job, and it is a mess.</Title>
        <div className={s.grid4}>
          <div className={s.card}><p className={s.big}>61%</p><p className={s.cardTitle}>Many agents, many windows</p><p>of developers mix models, and 30% run two or more agents at once, each in its own terminal, app and subscription.</p></div>
          <div className={s.card}><p className={s.big}>40%+</p><p className={s.cardTitle}>Review is the bottleneck</p><p>of GitHub pull requests are now started by an agent. &ldquo;Validation is the bottleneck,&rdquo; users say, not generation.</p></div>
          <div className={s.card}><p className={s.big}>$2–5k</p><p className={s.cardTitle}>Costs run away</p><p>a month per developer is where Gartner sees AI coding bills heading, and agent vendors still ship no real cost controls.</p></div>
          <div className={s.card}><p className={s.big}>23%</p><p className={s.cardTitle}>Work spills past code</p><p>of Claude Code sessions are documents and analysis. Designs, docs and video live in other tools, far from the agents.</p></div>
        </div>
        <Source>Sources: GitHub Octoverse 2026; Stack Overflow 2026; Hacker News; Gartner, June 2026; Anthropic Economic Index, Dec 2026. Via {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "today", chapter: "Problem",
    render: () => (
      <>
        <Title>How they cope today: five workarounds, each with a cost.</Title>
        <table className={s.table}>
          <thead><tr><th>Today&apos;s workaround</th><th>Who</th><th>What it costs them</th></tr></thead>
          <tbody>
            <tr><td>Terminal tabs, one agent CLI in each, worktrees by hand</td><td>Most multi-agent developers</td><td>No shared view of what each agent did; diffs, ports and branches tracked by memory</td></tr>
            <tr><td>The lab&apos;s own app: Claude Code desktop, the Codex app</td><td>Single-vendor users</td><td>One vendor&apos;s agent only, while 61% of developers mix models</td></tr>
            <tr><td>A code-only ADE: T3 Code, Orca, Emdash, Conductor</td><td>Early adopters</td><td>Design and docs stay elsewhere. Conductor was bought by Meta and shut its cloud on 20 Nov 2026</td></tr>
            <tr><td>Cloud agents: Capy, Codex cloud, Grok Build</td><td>Teams that can pay</td><td>Code leaves the machine, models are billed at API price, and work is locked to one cloud</td></tr>
            <tr><td>Figma, then screenshots pasted into an agent</td><td>Designers who code</td><td>Handoff by copy and paste; the design and the running code drift apart</td></tr>
          </tbody>
        </table>
        <Source>Sources: feature matrix and M&amp;A timeline in {REPORT}; SiliconANGLE, 4 Nov 2026.</Source>
      </>
    ),
  },
  {
    id: "value", chapter: "Solution",
    render: () => (
      <>
        <Title>One workspace for every agent and every kind of work.</Title>
        <div className={s.grid3}>
          <div className={s.card}><p className={s.cardKicker}>Any agent</p><p className={s.cardTitle}>Bring your own agents and subscriptions</p><p>Claude Code, Codex, pi, Grok, fx and any ACP agent side by side. Carbon runs the official, unmodified CLIs on the plans users already pay for.</p></div>
          <div className={s.card}><p className={s.cardKicker}>Beyond code</p><p className={s.cardTitle}>Design, documents and video beside the code</p><p>A design canvas with Figma import and React layers, Pages and slides, video, a browser per session, issues and pull requests.</p></div>
          <div className={s.card}><p className={s.cardKicker}>Always on</p><p className={s.cardTitle}>Work that keeps going</p><p>A background server keeps sessions running after the app quits. Atoms hold a role, a memory and routines; Board lets people and agents hand off work.</p></div>
        </div>
        <div className={s.beforeAfter}>
          <p><span>Before</span>Six terminals, three apps, a canvas in another window and a bill from each.</p>
          <p><span>With Carbon</span>One window that runs them all, shows what changed, and keeps running on a Mac, a Linux server or Carbon&apos;s cloud.</p>
        </div>
      </>
    ),
  },
  {
    id: "where", chapter: "Solution",
    render: () => (
      <>
        <Title>Where Carbon sits: between the people and the agents, above the models.</Title>
        <div className={s.stack}>
          <div className={s.layer}><span>People</span><p>Developers, designers and their teams</p><em>Board · issues · pull requests</em></div>
          <div className={s.layer} data-carbon><span>Carbon app</span><p>Chat, crew, changes, canvas, Pages, video, browser</p><em>macOS · Windows and Linux in beta · iOS</em></div>
          <div className={s.layer} data-carbon><span>Carbon server</span><p>Sessions, worktrees, Atoms, automations, the <code>carbon</code> CLI</p><em>Your Mac · a Linux box · Carbon Cloud</em></div>
          <div className={s.layer}><span>Agent CLIs</span><p>Claude Code, Codex, pi, Grok Build, fx, any ACP agent</p><em>Official, unmodified binaries</em></div>
          <div className={s.layer} data-next><span>Infrastructure</span><p>The machines cloud sessions run on, then the GPUs that serve models</p><em>Boat today · Carbon&apos;s own next</em></div>
          <div className={s.layer} data-next><span>Models</span><p>Anthropic, OpenAI, xAI, Google, Mistral, open weights</p><em>Users&apos; own plans today · Carbon gateway and models next</em></div>
        </div>
        <Source>Carbon owns the two blue layers today. The dashed layers are where the business goes next.</Source>
      </>
    ),
  },
  {
    id: "use-cases", chapter: "Solution",
    render: () => (
      <>
        <Title>Use cases.</Title>
        <div className={s.grid3}>
          {[
            ["Fan out a sprint", "Four Linear issues become four sessions, each on its own branch and worktree, each ending in a pull request."],
            ["Review across labs", "A Codex session reviews what Claude Code wrote, from its own checkout, and sends findings back."],
            ["Design to code", "Drag over a frame on the canvas, ask for a change, and watch the agent edit the layer, then export the code."],
            ["An always-on teammate", "An Atom watches the nightly build, posts to Board, and hands a fix to a new session when it fails."],
            ["Work with the laptop closed", "A Carbon Cloud machine keeps the dev server and agents running; the iPhone app checks in on them."],
            ["Docs and launch films", "Specs, slides and product videos made beside the code, by the same agents, linked to the same project."],
          ].map(([title, body], i) => (
            <div key={title} className={s.useCase}><span>{String(i + 1).padStart(2, "0")}</span><p className={s.cardTitle}>{title}</p><p>{body}</p></div>
          ))}
        </div>
      </>
    ),
  },
  {
    id: "history", chapter: "Why now",
    render: () => (
      <>
        <Title>Each wave of AI coding moved the work up a level. The next one is the workspace.</Title>
        <ol className={s.timeline}>
          <li><span>2021</span><p className={s.cardTitle}>Autocomplete</p><p>GitHub Copilot puts AI inside the editor, one line at a time.</p></li>
          <li><span>2023</span><p className={s.cardTitle}>AI editors</p><p>Cursor makes chatting with the codebase the default way to edit.</p></li>
          <li><span>2025</span><p className={s.cardTitle}>Agents in the terminal</p><p>Claude Code and Codex run whole tasks on their own. Claude Code passes $2.5B run rate by Feb 2026.</p></li>
          <li><span>2026</span><p className={s.cardTitle}>Parallel agents, and the labs buy in</p><p>ADEs appear. SpaceX buys Cursor for ~$60B, Meta buys Conductor, Cursor becomes Grok Build.</p></li>
          <li data-now><span>2027</span><p className={s.cardTitle}>The neutral workspace</p><p>The neutral seat is empty, and agent work has spread to design, documents and always-on agents.</p></li>
        </ol>
        <Source>Sources: Yahoo Finance (Anthropic Series G); CNBC; SiliconANGLE; Wikipedia: Anysphere. Via {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "trends", chapter: "Why now",
    render: () => (
      <>
        <Title>The trends that make Carbon possible, and make it needed.</Title>
        <div className={s.trends}>
          {[
            ["Enterprise AI coding spend", "~$4B", "$34B", "2025 → Sep 2026, run rate", "Menlo Ventures"],
            ["Developers using AI agents", "31%", "59%", "mid-2025 → Apr 2026", "Stack Overflow"],
            ["GitHub PRs started by an agent", "17%", "40%+", "Mar → Sep 2026", "Octoverse"],
            ["Codex weekly users", "0.6M", "5M+", "Jan → Jun 2026", "OpenAI"],
            ["Developers using 2+ models", "50%", "61%", "May → Sep 2026", "Octoverse"],
            ["Agents in the ACP registry", "new", "42–50+", "launched 28 Jan → late 2026", "Groundy"],
          ].map(([label, from, to, when, src]) => (
            <div key={label} className={s.trend}>
              <p className={s.trendLabel}>{label}</p>
              <p className={s.trendValues}><span>{from}</span><i>→</i><strong>{to}</strong></p>
              <p className={s.trendWhen}>{when} · {src}</p>
            </div>
          ))}
        </div>
        <Lead>Running a fixed capability gets ~13x cheaper every year (Epoch AI). That is what makes Carbon&apos;s own gateway and models affordable for a small company.</Lead>
        <Source>Via {REPORT}, trend indicators.</Source>
      </>
    ),
  },
  {
    id: "customer", chapter: "Market",
    render: () => (
      <>
        <Title>Who Carbon serves.</Title>
        <div className={s.grid3}>
          <div className={s.persona}>
            <p className={s.cardKicker}>Segment 1</p>
            <p className={s.cardTitle}>The multi-agent developer</p>
            <p className={s.personaNum}>6.1M <small>→ 11.7M in 2029</small></p>
            <ul className={s.list}><li>Professional, runs two or more agents at once</li><li>Drives Claude Code, Codex or another CLI Carbon supports</li><li>Already pays a lab $100–200 a month</li></ul>
          </div>
          <div className={s.persona}>
            <p className={s.cardKicker}>Segment 2</p>
            <p className={s.cardTitle}>The designer who codes, or will</p>
            <p className={s.personaNum}>0.45M <small>→ 1.1M in 2029</small></p>
            <ul className={s.list}><li>62% of designers vibe-code; 76% have used a coding agent</li><li>Lives in Figma today, ships prototypes with agents</li><li>Wants the canvas and the running code in one place</li></ul>
          </div>
          <div className={s.persona}>
            <p className={s.cardKicker}>Buyer from mid 2027</p>
            <p className={s.cardTitle}>The engineering team</p>
            <p className={s.personaNum}>906 <small>accounts in the 2029 goal</small></p>
            <ul className={s.list}><li>Needs shared cloud machines, admin and one bill</li><li>Buys custom compute: ~1.5M minutes for ~$1,000 a month</li><li>North America first, then Europe</li></ul>
          </div>
        </div>
        <Lead>North America is a fifth of the serviceable market but half the planned revenue; Europe brings 30%, the rest of the world 20%.</Lead>
        <Source>Sources: SlashData; JetBrains; Stack Overflow; Figma S-1; UX Tools, Spring 2026. Via {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "sizing", chapter: "Market",
    render: () => (
      <>
        <Title>TAM $6.6B and SAM $1.6B today; SOM $43.5M ARR by 2029.</Title>
        <div className={s.sizing}>
          <div className={s.rings} aria-hidden>
            <div className={s.ringTam}><span>TAM</span></div>
            <div className={s.ringSam}><span>SAM</span></div>
            <div className={s.ringSom}><span>SOM</span></div>
          </div>
          <div className={s.sizingRows}>
            <div className={s.sizingRow}>
              <p className={s.cardKicker}>TAM · top-down</p>
              <p className={s.sizingNum}>$5.1B <small>in 2026; $6.6B reconciled with bottom-up, $13.8B by 2029</small></p>
              <p className={s.calc}>$34.0B AI coding spend × 15% workspace share</p>
            </div>
            <div className={s.sizingRow}>
              <p className={s.cardKicker}>SAM · bottom-up</p>
              <p className={s.sizingNum}>$1.6B <small>in 2026, $3.1B by 2029</small></p>
              <p className={s.calc}>34.0M weekly agent users × 30% run 2+ agents × 60% use a CLI Carbon drives = 6.12M developers, + 0.45M designers = 6.57M × $240 a year</p>
            </div>
            <div className={s.sizingRow} data-som>
              <p className={s.cardKicker}>SOM · the goal</p>
              <p className={s.sizingNum}>$2.9M → $8.7M → $43.5M <small>ARR, 2027–2029</small></p>
              <p className={s.calc}>67,130 self-serve subscribers at $40.50 a month + 906 enterprise accounts at $1,000 = 1.4% of the 2029 SAM</p>
            </div>
          </div>
        </div>
        <Source>Sources: Menlo Ventures 2026; SlashData; JetBrains; Figma S-1; model in {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "scenarios", chapter: "Market",
    render: () => (
      <>
        <Title>Four cases: Low still builds a business, and the goal needs bigger accounts.</Title>
        <div className={s.split}>
          <div>
            <ArrChart />
            <Legend />
          </div>
          <table className={s.table} data-compact>
            <thead><tr><th>2029</th><th>Subscribers</th><th>Enterprise</th><th>ARR</th><th>Enterprise share</th></tr></thead>
            <tbody>
              {SCENARIOS.map((sc) => {
                const y = sc.years[2];
                return (
                  <tr key={sc.id} data-goal={sc.id === "goal" || undefined}>
                    <th scope="row">{sc.name}</th>
                    <td>{count(y.subs)}</td>
                    <td>{count(y.accts)} at ${count(sc.entPrice)}</td>
                    <td>{money(y.ssArr + y.entArr)}</td>
                    <td>{pct(sc.entShare[2])}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Source>Low, Medium and High are forecasts; Goal is the plan. Counts are paying customers only. {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "competitors", chapter: "Competition",
    render: () => (
      <>
        <Title>Competitors: the labs, open-source ADEs, cloud agents and design tools.</Title>
        <div className={s.split}>
          <div className={s.landscape}>
            {[
              ["Labs' own apps", "Claude Code desktop, Codex app, Google Antigravity, Grok Build (formerly Cursor)", "One vendor's models, bundled free in $20–200 plans"],
              ["Open-source ADEs", "T3 Code, Orca, Emdash, Synara, Paseo, Nimbalyst", "Free, code only; Orca and T3 Code lead on stars"],
              ["Cloud and paid ADEs", "Capy, Paradev, Conductor (bought by Meta, shut)", "$20–200 a month for cloud machines"],
              ["Design tools", "Figma, Paper, Pencil, Wonder", "Adding agents to their own canvas"],
            ].map(([group, names, note]) => (
              <div key={group} className={s.landscapeRow}><p className={s.cardTitle}>{group}</p><p>{names}</p><em>{note}</em></div>
            ))}
          </div>
          <figure className={s.mapFigure}>
          <div className={s.map}>
            <span className={s.mapTop}>↑ Code, design, docs</span>
            <span className={s.mapBottom}>↓ Code only</span>
            {([
              ["Carbon", 7, 9, true], ["Wonder", 7, 8], ["Pencil", 8, 7], ["Figma", 4, 8], ["Orca", 10, 5],
              ["T3 Code", 8, 2, false, true], ["Emdash", 9, 2], ["Capy", 8, 3], ["Claude Code", 1, 5], ["Codex app", 1, 6],
              ["Grok Build", 3, 2], ["Antigravity", 3, 3],
            ] as [string, number, number, boolean?, boolean?][]).map(([name, x, y, carbon, labelLeft]) => (
              <span key={name} className={s.point} data-carbon={carbon || undefined} data-left={labelLeft || undefined}
                style={{ left: `${8 + x * 8.4}%`, top: `${92 - y * 8.4}%` }}>{name}</span>
            ))}
          </div>
          <figcaption className={s.mapAxis}><span>← One vendor&apos;s agent</span><span>Any agent →</span></figcaption>
          </figure>
        </div>
        <Source>Map: neutrality (one lab&apos;s agent → any agent) against scope (code only → code, design, docs and media), scored in {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "matrix", chapter: "Competition",
    render: () => {
      const cols = ["Carbon", "T3 Code", "Orca", "Emdash", "Capy", "Claude Code desktop", "Codex app"];
      const rows: [string, string[]][] = [
        ["Any vendor's agent", ["y", "y", "y", "y", "y", "n", "n"]],
        ["Design canvas", ["y", "n", "p", "n", "n", "n", "n"]],
        ["Documents and video", ["y", "n", "n", "n", "n", "p", "p"]],
        ["Always-on agents, automations", ["y", "n", "y", "y", "y", "n", "y"]],
        ["Board for people and agents", ["y", "n", "n", "n", "n", "n", "n"]],
        ["Built-in browser", ["y", "n", "y", "y", "p", "n", "y"]],
        ["Remote and headless", ["y", "y", "y", "p", "y", "p", "y"]],
        ["Windows and Linux", ["Beta", "y", "y", "y", "y", "n", "p"]],
        ["Open source", ["Apache-2.0", "MIT", "MIT", "Apache-2.0", "n", "n", "CLI only"]],
        ["Paid tier", ["$15–100", "n", "Enterprise", "Team", "$20–200", "Bundled", "Bundled"]],
      ];
      return (
        <>
          <Title>Feature by feature, Carbon is the only one that goes past code.</Title>
          <table className={s.matrix}>
            <thead><tr><th />{cols.map((c) => <th key={c} data-carbon={c === "Carbon" || undefined}>{c}</th>)}</tr></thead>
            <tbody>
              {rows.map(([label, cells]) => (
                <tr key={label}><th scope="row">{label}</th>{cells.map((v, i) => <td key={i} data-carbon={i === 0 || undefined}><Mark v={v} /></td>)}</tr>
              ))}
            </tbody>
          </table>
          <Source>● shipped · ◐ partial or in another form · — not offered or not documented. December 2026. {REPORT}.</Source>
        </>
      );
    },
  },
  {
    id: "advantages", chapter: "Competition",
    render: () => (
      <>
        <Title>Five advantages, each one hard for a lab or a code-only ADE to copy.</Title>
        <ol className={s.advantages}>
          <li><p className={s.cardTitle}>Neutral by construction</p><p>Carbon spawns the official, unmodified agent CLIs, the setup Anthropic&apos;s terms allow, so users keep their own subscriptions. No lab can be neutral about its rivals.</p></li>
          <li><p className={s.cardTitle}>Beyond code</p><p>The only ADE with a design canvas, Pages, slides and video beside the agents. It opens a second market of designers who code.</p></li>
          <li><p className={s.cardTitle}>Always on</p><p>Sessions outlive the app, Atoms keep a memory and routines, and Board gives people and agents one place to hand off work.</p></li>
          <li><p className={s.cardTitle}>Cheaper compute</p><p>Machines run on Boat, which keeps cloud plans at a 63–67% gross margin in 2029. On a retail sandbox, every plan would lose money.</p></li>
          <li><p className={s.cardTitle}>Built to outlast</p><p>Apache-2.0 and local first. After Conductor, Bloop and Terragon shut down, &ldquo;it keeps working if we disappear&rdquo; is a reason to choose Carbon.</p></li>
        </ol>
      </>
    ),
  },
  {
    id: "lineup", chapter: "Product",
    render: () => (
      <>
        <Title>The product line-up.</Title>
        <div className={s.grid4}>
          <div className={s.card}>
            <p className={s.cardKicker}>Form factor</p>
            <ul className={s.list}><li>Desktop app: macOS; Windows and Linux in beta</li><li>Carbon server: runs headless on a Mac or a Linux box</li><li>Carbon for iPhone (early)</li><li>The <code>carbon</code> CLI, for people and agents</li><li>Carbon Cloud machines (paid plans)</li></ul>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>Features</p>
            <ul className={s.list}><li>Sessions and crews, a worktree each</li><li>Changes, pull requests, Linear and GitHub issues</li><li>Design canvas: Figma import, vectors, React layers, code out</li><li>Spaces: Pages, slides, video</li><li>Atoms, Board, automations, browser, dictation</li></ul>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>Architecture</p>
            <ul className={s.list}><li>Tauri 2 with a Rust core and a React UI</li><li>One event model maps every agent&apos;s wire format, so a new agent is one mapper</li><li>A background server owns the sessions; the app is its client</li><li>Remote servers over SSH, updated in place</li></ul>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>Intellectual property</p>
            <ul className={s.list}><li>Apache-2.0 code: the moat is brand, design and pace, not the licence</li><li>The Carbon brand and the Carbon Sans typeface</li><li>Know-how across six agent protocols</li><li>Future: Carbon&apos;s infrastructure, gateway and coding models stay proprietary</li></ul>
          </div>
        </div>
      </>
    ),
  },
  {
    id: "roadmap", chapter: "Product",
    render: () => (
      <>
        <Title>Roadmap: launch, then the cloud, then teams, then the stack beneath.</Title>
        <ol className={s.roadmap}>
          <li data-done><span>Shipped · 2026</span><p className={s.cardTitle}>The workspace</p><p>Every agent in one app, a worktree per session, changes and PRs, issues, crew, browser, sessions that outlive the app, Linux servers, remote access, the CLI.</p></li>
          <li data-now><span>18 Dec 2026</span><p className={s.cardTitle}>Redesign and Product Hunt launch</p><p>A redesigned app for launch day. In progress: the running app on the canvas, components, a canvas MCP server.</p></li>
          <li><span>H1 2027</span><p className={s.cardTitle}>Cloud plans and every desktop</p><p>Plus, Pro and Max on Boat. Windows and Linux leave beta. Atoms, Board and the iPhone app go stable.</p></li>
          <li><span>Mid 2027</span><p className={s.cardTitle}>Enterprise</p><p>Custom compute minutes, admin and one bill. Shared Atoms, Carbon Mods, design alternatives.</p></li>
          <li><span>2028</span><p className={s.cardTitle}>Own infrastructure and AI gateway</p><p>Carbon&apos;s own machines take over from Boat where they cost less. The gateway routes each request to the cheapest model that fits.</p></li>
          <li><span>2029</span><p className={s.cardTitle}>Carbon coding models</p><p>Models trained by Carbon, served inside Carbon, as Cursor did with Composer.</p></li>
        </ol>
        <Source>Near-term items from carbonhq.sh/roadmap.</Source>
      </>
    ),
  },
  {
    id: "revenue", chapter: "Business model",
    render: () => (
      <>
        <Title>Free and open-source app, paid cloud.</Title>
        <div className={s.grid4}>
          <div className={s.card}><p className={s.cardKicker}>Open source · free</p><p className={s.cardTitle}>The app</p><p>Apache-2.0, every local feature, the user&apos;s own agent subscriptions. This is distribution, not revenue.</p></div>
          <div className={s.card} data-accent><p className={s.cardKicker}>Subscriptions · now</p><p className={s.cardTitle}>Cloud plans</p><p>Plus, Pro and Max sell machine minutes on Boat plus AI credits. In the goal: 75% of ARR in 2029.</p></div>
          <div className={s.card} data-accent><p className={s.cardKicker}>Enterprise · mid 2027</p><p className={s.cardTitle}>Custom compute</p><p>Minutes and credits sized per team, ~$1,000 a month on average. 5% → 15% → 25% of ARR in the goal.</p></div>
          <div className={s.card} data-next><p className={s.cardKicker}>Next · 2028+</p><p className={s.cardTitle}>Infrastructure, gateway and models</p><p>Higher margin on owned machines and routed inference, then Carbon&apos;s own models. Not counted in any figure in this deck.</p></div>
        </div>
        <Lead>Users already pay a lab $100–200 a month. Carbon charges for what labs don&apos;t sell: machines that run any agent, at a price Boat makes possible.</Lead>
      </>
    ),
  },
  {
    id: "pricing", chapter: "Business model",
    render: () => (
      <>
        <Title>Pricing.</Title>
        <div className={s.prices}>
          <div className={s.price}>
            <p className={s.cardTitle}>Free</p><p className={s.priceNum}>$0</p>
            <ul className={s.list}><li>The whole app, open source</li><li>Your Mac or your own servers</li><li>Your own agent subscriptions</li></ul>
          </div>
          {PLANS.map((p) => (
            <div key={p.name} className={s.price} data-accent={p.name === "Pro" || undefined}>
              <p className={s.cardTitle}>{p.name}</p><p className={s.priceNum}>${p.price}<small>/mo</small></p>
              <ul className={s.list}>
                <li>{count(p.minutes)} machine minutes</li>
                <li>${p.credits} of AI credits</li>
                <li>~{count(p.hours)} hours on a small machine</li>
              </ul>
              <p className={s.margin}>Gross margin {Math.round(p.margin[1] * 100)}–{pct(p.margin[0])}</p>
            </div>
          ))}
          <div className={s.price}>
            <p className={s.cardTitle}>Enterprise</p><p className={s.priceNum}>Custom</p>
            <ul className={s.list}><li>~1.5M minutes for ~$1,000/mo</li><li>AI credits worth the price</li><li>From mid 2027</li></ul>
            <p className={s.margin}>Gross margin {Math.round(ENTERPRISE.margin[1] * 100)}–{pct(ENTERPRISE.margin[0])}</p>
          </div>
        </div>
        <Source>Margins with AI credits fully used (they cost Carbon a tenth of face value) and 75–85% of machine minutes used. Minutes are weighted by machine size. {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "ltv", chapter: "Business model",
    render: () => (
      <>
        <Title>Average account size and lifetime value.</Title>
        <div className={s.grid2}>
          <div className={s.card}>
            <p className={s.cardKicker}>Self-serve subscriber</p>
            <div className={s.kv}>
              <p><span>Average price, 2027 → 2029</span><strong>$34 → $40.50 a month</strong></p>
              <p><span>Plan mix, 2029</span><strong>50% Plus · 34% Pro · 16% Max</strong></p>
              <p><span>Gross margin after fees and hosting</span><strong>{pct(selfServeMargin)}</strong></p>
              <p><span>Monthly churn <Tag kind="assumption" /></span><strong>{pct(ASSUMPTIONS.churn.selfServe)}</strong></p>
              <p data-total><span>Lifetime value (gross profit)</span><strong>${count(ltvSelfServe)}</strong></p>
              <p><span>Most it can pay to win one, at 3:1</span><strong>${count(ltvSelfServe / 3)}</strong></p>
            </div>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>Enterprise account</p>
            <div className={s.kv}>
              <p><span>Average price, goal</span><strong>$1,000 a month · $12,000 a year</strong></p>
              <p><span>Compute included</span><strong>1.5M minutes + $1,000 of credits</strong></p>
              <p><span>Gross margin after fees and hosting</span><strong>{pct(entMargin)}</strong></p>
              <p><span>Monthly churn <Tag kind="assumption" /></span><strong>{pct(ASSUMPTIONS.churn.enterprise, 1)}</strong></p>
              <p data-total><span>Lifetime value (gross profit)</span><strong>${count(ltvEnterprise)}</strong></p>
              <p><span>Most it can pay to win one, at 3:1</span><strong>${count(ltvEnterprise / 3)}</strong></p>
            </div>
          </div>
        </div>
        <Source>Lifetime value = monthly price × gross margin ÷ monthly churn. Churn rates are assumptions until Carbon has its own cohorts.</Source>
      </>
    ),
  },
  {
    id: "distribution", chapter: "Business model",
    render: () => (
      <>
        <Title>Distribution: open source brings them in, the cloud converts, teams expand.</Title>
        <div className={s.funnel}>
          {[
            ["Discover", "GitHub, Product Hunt (18 Dec), carbonhq.sh, docs, showcase, newsletter, X"],
            ["Adopt", "The free app, with the agent subscriptions they already pay for"],
            ["Convert", "In-app upgrade when a session needs a machine: run with the laptop closed, bigger machines, AI credits"],
            ["Expand", "Teams share Atoms and Board; founder-led enterprise sales from mid 2027, a first account executive in 2028"],
          ].map(([step, body], i) => (
            <div key={step} className={s.funnelStep}><span>{i + 1}</span><p className={s.cardTitle}>{step}</p><p>{body}</p></div>
          ))}
        </div>
        <div className={s.pipeline}>
          <p className={s.cardKicker}>Customer and pipeline list <Tag kind="placeholder" /></p>
          <table className={s.table} data-compact>
            <thead><tr><th>Account</th><th>Segment</th><th>Plan</th><th>Stage</th></tr></thead>
            <tbody>
              {[1, 2, 3].map((n) => (
                <tr key={n} data-placeholder><td>Design partner {n}</td><td>—</td><td>—</td><td>—</td></tr>
              ))}
            </tbody>
          </table>
          <p className={s.note}>Carbon is open source and in beta, with no paid plans live yet. This list fills in once cloud plans launch.</p>
        </div>
      </>
    ),
  },
  {
    id: "founder", chapter: "Team",
    render: () => (
      <>
        <Title>Founders and management.</Title>
        <div className={s.team}>
          <div className={s.founder}>
            <span className={s.monogram} aria-hidden>MD</span>
            <div>
              <p className={s.founderName}>Matthieu Duchatellier</p>
              <p className={s.cardKicker}>Founder · product manager and design engineer</p>
              <ul className={s.list}>
                <li>Built Carbon end to end: Rust, TypeScript, Tauri, and the Carbon Sans typeface</li>
                <li>Co-founder and product designer, Wondertale, Oct 2024 – Dec 2026: helped clients bring in $3M of revenue and funding</li>
                <li>Product marketing manager, Xllence, 2024–2025: grew traffic 210% across subsidiaries</li>
                <li>Marketing manager, Avico, 2023–2024</li>
                <li>Also built Forge, an agentic issue tracker, and Atrium, an agentic CRM</li>
                <li>MSc Product Management and UX Design, SKEMA × Politecnico di Milano</li>
              </ul>
              <p className={s.note}>matthieu.pm · x.com/matthieu_pm · github.com/matthieu-pm</p>
            </div>
          </div>
          <div className={s.hires}>
            <p className={s.cardKicker}>First hires the round pays for <Tag kind="placeholder" /></p>
            {["Founding engineer, desktop and Rust", "Founding engineer, cloud and Boat infrastructure", "Design engineer, canvas", "Developer community lead"].map((role) => (
              <div key={role} className={s.slot}><span>Open</span>{role}</div>
            ))}
          </div>
        </div>
      </>
    ),
  },
  {
    id: "board", chapter: "Team",
    render: () => (
      <>
        <Title>Board of directors and advisors.</Title>
        <div className={s.grid2}>
          <div>
            <p className={s.cardKicker}>Board of directors</p>
            <div className={s.slot} data-filled><span>Seat 1</span>Matthieu Duchatellier, founder</div>
            <div className={s.slot}><span>Seat 2</span>Lead investor <Tag kind="placeholder" /></div>
            <div className={s.slot}><span>Seat 3</span>Independent director <Tag kind="placeholder" /></div>
          </div>
          <div>
            <p className={s.cardKicker}>Advisors</p>
            {["Developer-tools go-to-market", "AI infrastructure and model training", "Enterprise sales", "Design tools"].map((area) => (
              <div key={area} className={s.slot}><span>Advisor</span>{area} <Tag kind="placeholder" /></div>
            ))}
          </div>
        </div>
      </>
    ),
  },
  {
    id: "pnl", chapter: "Financials",
    render: () => (
      <>
        <Title wide>P&amp;L: profitable every year in every case, with hiring and marketing paced by revenue.</Title>
        <Statement rows={[
          { label: "Revenue", get: (r) => money(r.revenue), strong: true },
          { label: "of which enterprise", get: (r) => money(r.entRevenue), sub: true },
          { label: "Boat, AI credits, Neon, Cloudflare", get: (r) => money(-r.cogs) },
          { label: "Payment fees", get: (r) => money(-r.fees) },
          { label: "Gross profit", get: (r) => money(r.grossProfit), strong: true },
          { label: "Gross margin", get: (r) => pct(r.grossMargin), sub: true },
          { label: "R&D, net of research credit", get: (r) => money(-r.rnd) },
          { label: "Sales and marketing", get: (r) => money(-r.sm) },
          { label: "General and admin", get: (r) => money(-r.ga) },
          { label: "EBITDA", get: (r) => money(r.ebitda), strong: true },
          { label: "Corporate tax, France and US", get: (r) => money(-r.tax) },
          { label: "Net income", get: (r) => money(r.netIncome), strong: true },
          { label: "Tools and infra, included above", get: (r) => money(-(r.aiPlans + r.workspace + r.otherSoftware + r.ramp + r.neon + r.cloudflare)), sub: true },
          { label: "Headcount, year-end", get: (r) => count(r.headcount), sub: true },
        ]} />
      </>
    ),
  },
  {
    id: "costs", chapter: "Financials",
    render: () => (
      <>
        <Title wide>Costs: every line the company pays, from machines to the team&apos;s AI plans.</Title>
        <Statement rows={[
          { label: "Boat machines", get: (r) => money(r.boat) },
          { label: "AI credits", get: (r) => money(r.credits) },
          { label: "Neon database", get: (r) => money(r.neon) },
          { label: "Cloudflare", get: (r) => money(r.cloudflare) },
          { label: "Payment fees", get: (r) => money(r.fees) },
          { label: "Salaries", get: (r) => money(r.salaries) },
          { label: "Employer charges, after JEI", get: (r) => money(r.employerCharges - r.jei) },
          { label: "AI plans for the team", get: (r) => money(r.aiPlans) },
          { label: "Google Workspace", get: (r) => money(r.workspace) },
          { label: "Other software", get: (r) => money(r.otherSoftware) },
          { label: "Ramp", get: (r) => money(r.ramp) },
          { label: "Marketing", get: (r) => money(r.marketing) },
          { label: "Office and admin", get: (r) => money(r.office + r.delaware) },
          { label: "Total, before research credit", get: (r) => money(r.cogs + r.fees + r.opex + r.cir), strong: true },
        ]} />
        <Source>Proposals. AI plans: Claude, Codex and Gemini at $200 a month each for engineers ({pct(ASSUMPTIONS.engineerShare)} of the team), Claude and Codex at $100 each for everyone else. AI credits cost a tenth of face value. Neon ${count(ASSUMPTIONS.neon.fixed / 1000)}k a year + ${ASSUMPTIONS.neon.perUser.toFixed(2)} per user a month, Cloudflare ${count(ASSUMPTIONS.cloudflare.fixed / 1000)}k + ${ASSUMPTIONS.cloudflare.perUser.toFixed(2)}, an enterprise account counting as {ASSUMPTIONS.enterpriseSeats} users. Google Workspace ${ASSUMPTIONS.workspacePerUser} and Ramp Plus ${ASSUMPTIONS.rampPerUser} per user a month. Other software (GitHub, Linear, Figma) ${count(ASSUMPTIONS.otherSoftwarePerHead)} per person a year. Tools, Neon and Cloudflare are sized for 2027, then grow 3x a year in Low and 2x in the other cases.</Source>
      </>
    ),
  },
  {
    id: "taxes", chapter: "Financials",
    render: () => (
      <>
        <Title wide>Taxes: France&apos;s credits about cancel its payroll charges; the US taxes early, spreading French research over 15 years.</Title>
        <Statement rows={[
          { label: "Employer charges, France", get: (r) => money(r.employerCharges) },
          { label: "JEI relief on R&D staff", get: (r) => money(-r.jei) },
          { label: "Research tax credit (CIR)", get: (r) => money(-r.cir) },
          { label: "French corporate tax", get: (r) => money(r.frenchTax) },
          { label: "US federal tax", get: (r) => money(r.federalTax) },
          { label: "US state tax", get: (r) => money(r.stateTax) },
          { label: "Delaware franchise tax", get: (r) => money(r.delaware) },
          { label: "Taxes, net", get: (r) => money(r.employerCharges - r.jei - r.cir + r.frenchTax + r.federalTax + r.stateTax + r.delaware), strong: true },
          { label: "VAT and sales tax collected", get: (r) => money(r.vatCollected), sub: true },
          { label: "Owed at year-end", get: (r) => money(r.vatOwed), sub: true },
        ]} />
        <Source>Proposal: a Delaware company sells; a French subsidiary employs the team and bills it costs + {pct(ASSUMPTIONS.tax.markup)}, so French corporate tax ({pct(ASSUMPTIONS.tax.franceRate)}) falls on that markup. Employer charges {pct(ASSUMPTIONS.tax.employerCharges)} of gross. JEI exempts ~{pct(ASSUMPTIONS.tax.jeiRate)} of R&D salaries, capped at €240,300 a year; CIR is {pct(ASSUMPTIONS.tax.cirRate)} of R&D staff cost + {pct(ASSUMPTIONS.tax.cirOverhead)}, refunded the next year. US: {pct(ASSUMPTIONS.tax.federalRate)} federal, ~{pct(ASSUMPTIONS.tax.stateRate)} state on the {pct(ASSUMPTIONS.tax.usRevenueShare)} US share, past losses capped at {pct(ASSUMPTIONS.tax.nolLimit)} of income, research done abroad amortized over {ASSUMPTIONS.tax.foreignResearchYears} years. VAT and sales tax are added to the price and passed on.</Source>
      </>
    ),
  },
  {
    id: "balance", chapter: "Financials",
    render: () => (
      <>
        <Title wide>Balance sheet: no debt, and customers&apos; prepayments fund growth.</Title>
        <Statement rows={[
          { label: "Cash", get: (r) => money(r.cash) },
          { label: "Receivables", get: (r) => money(r.receivables) },
          { label: "Research tax credit due", get: (r) => money(r.cirDue) },
          { label: "Total assets", get: (r) => money(r.totalAssets), strong: true },
          { label: "Payables", get: (r) => money(r.payables) },
          { label: "Deferred revenue", get: (r) => money(r.deferred) },
          { label: "VAT and sales tax owed", get: (r) => money(r.vatOwed) },
          { label: "Total liabilities", get: (r) => money(r.totalLiabilities), strong: true },
          { label: "Paid-in capital and SAFE", get: (r) => money(r.paidIn) },
          { label: "Retained earnings", get: (r) => money(r.retained) },
          { label: "Total equity", get: (r) => money(r.totalEquity), strong: true },
          { label: "Liabilities and equity", get: (r) => money(r.totalLiabilities + r.totalEquity), sub: true },
        ]} />
        <Source>Year-end. Monthly plans are paid upfront and enterprise pays yearly upfront, so deferred revenue grows with enterprise. France refunds each year&apos;s research credit the year after; VAT and sales tax are remitted quarterly. Enterprise invoices are paid within a month; suppliers are paid within a month. The SAFE sits in equity until it converts.</Source>
      </>
    ),
  },
  {
    id: "cash", chapter: "Financials",
    render: () => (
      <>
        <Title wide>Cash flow: the $2M SAFE is the only money the plan needs.</Title>
        <Statement rows={[
          { label: "Net income", get: (r) => money(r.netIncome) },
          { label: "Change in working capital", get: (r) => money(r.dWorkingCapital) },
          { label: "Cash from operations", get: (r) => money(r.cfo), strong: true },
          { label: "Cash from investing", get: () => "$0", sub: true },
          { label: "SAFE and other financing", get: (r) => money(r.cff) },
          { label: "Net change in cash", get: (r) => money(r.netCash), strong: true },
          { label: "Cash, year-end", get: (r) => money(r.cash), strong: true },
        ]} />
        <div className={s.callouts}>
          <p><strong>{money(lowestCash.cash)}</strong> is the lowest year-end cash in any case ({lowestCash.name}, {lowestCash.year}). No further round is needed to reach any scenario.</p>
          <p><strong>{runwayWithoutRevenue()} months</strong> is how long the SAFE lasts with no revenue at all, at the planned team.</p>
          <p>A later round would fund Carbon&apos;s own infrastructure, gateway and models, which are not in these numbers.</p>
        </div>
      </>
    ),
  },
  {
    id: "cap-table", chapter: "Financials",
    render: () => (
      <>
        <Title>Cap table. <Tag /></Title>
        <div className={s.split}>
          <table className={s.table}>
            <thead><tr><th>Holder</th><th>Shares today</th><th>Today</th><th>After the SAFE converts</th><th>Ownership</th></tr></thead>
            <tbody>
              {CAP_TABLE.rows.map((row) => (
                <tr key={row.holder}>
                  <th scope="row">{row.holder}</th>
                  <td>{row.pre ? count(row.pre) : "—"}</td>
                  <td>{row.pre ? pct(row.pre / CAP_TABLE.pre, 1) : "—"}</td>
                  <td>{count(row.post)}</td>
                  <td>{pct(row.post / CAP_TABLE.post, 1)}</td>
                </tr>
              ))}
              <tr data-strong><th scope="row">Total</th><td>{count(CAP_TABLE.pre)}</td><td>100%</td><td>{count(CAP_TABLE.post)}</td><td>100%</td></tr>
            </tbody>
          </table>
          <div className={s.card}>
            <p className={s.cardKicker}>How it is built</p>
            <ul className={s.list}>
              <li>The founder holds all common shares today; a 10% option pool is set aside before the round for the first hires</li>
              <li>A post-money SAFE: ${count(ASSUMPTIONS.safe.amount / 1e6)}M at a ${count(ASSUMPTIONS.safe.postMoneyCap / 1e6)}M cap converts to {pct(ASSUMPTIONS.safe.amount / ASSUMPTIONS.safe.postMoneyCap, 1)} at the next priced round</li>
              <li>Share counts are illustrative; the founder&apos;s stake after a seed or Series A depends on that round&apos;s terms</li>
            </ul>
          </div>
        </div>
      </>
    ),
  },
  {
    id: "deal", chapter: "Financials",
    render: () => (
      <>
        <div className={s.deal}>
          <div>
            <p className={s.kicker}>The deal</p>
            <p className={s.dealNum}>$2M</p>
            <p className={s.dealTerms}>on a post-money SAFE · ${count(ASSUMPTIONS.safe.postMoneyCap / 1e6)}M cap <Tag /> · closing {ASSUMPTIONS.safe.closes}</p>
            <div className={s.uses}>
              {[["Team", 0.65, "Four founding hires, then the team grows with revenue"], ["Go-to-market", 0.2, "Launches, community, content, events"], ["Cloud ahead of revenue", 0.1, "Boat seats and AI credits before subscribers pay"], ["Legal, admin, reserve", 0.05, "Company, contracts, accounting"]].map(([name, share, note]) => (
                <div key={name as string} className={s.use}>
                  <div className={s.useBar}><i style={{ width: `${(share as number) * 100}%` }} /></div>
                  <p><strong>{name as string}</strong> {money(ASSUMPTIONS.safe.amount * (share as number))} · {note as string}</p>
                </div>
              ))}
            </div>
          </div>
          <div className={s.milestones}>
            <p className={s.cardKicker}>What it buys, by the end of 2028</p>
            <ul className={s.list}>
              <li>Windows and Linux out of beta, iPhone app stable</li>
              <li>Cloud plans live, enterprise plans signed from mid 2027</li>
              <li>{money(goal[1].arr)} ARR in the goal; {money(RESULTS.low[1].arr)} even in the low case</li>
              <li>{count(SCENARIOS[3].years[1].subs)} paying subscribers and {count(SCENARIOS[3].years[1].accts)} enterprise accounts in the goal</li>
              <li>The Carbon AI gateway designed and in testing</li>
            </ul>
            <Molecule size={190} presence="idle" />
          </div>
        </div>
      </>
    ),
  },
  {
    id: "contact", chapter: "Contact",
    render: () => (
      <div className={s.cover}>
        <div className={s.coverText}>
          <h1 className={s.coverTitle}>Let&apos;s talk.</h1>
          <dl className={s.contact}>
            {[
              ["Founder", "Matthieu Duchatellier", null],
              ["Website", "matthieu.pm", "https://matthieu.pm"],
              ["X", "x.com/matthieu_pm", "https://x.com/matthieu_pm"],
              ["GitHub", "github.com/matthieu-pm", "https://github.com/matthieu-pm"],
              ["Carbon", "carbonhq.sh", "https://carbonhq.sh"],
              ["Source", "github.com/carbonhq-labs/ade", "https://github.com/carbonhq-labs/ade"],
            ].map(([label, value, href]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{href ? <a href={href} target="_blank" rel="noreferrer">{value}</a> : value}</dd>
              </div>
            ))}
          </dl>
        </div>
        <Molecule size={480} presence="idle" />
      </div>
    ),
  },
];
