export const START_DATE = "2026-11-13";
export const END_DATE = "2026-12-08";
export const START = Date.parse(`${START_DATE}T00:00:00Z`);

export function dayOf(date: string) {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - START) / 86_400_000);
}

export const DAYS = dayOf(END_DATE) + 1;

export function formatDay(day: number, style: "short" | "long" = "short") {
  return new Date(START + day * 86_400_000).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    weekday: style === "long" ? "long" : "short",
    day: "numeric",
    month: style === "long" ? "long" : "short",
  });
}

export type Shipped = { date: string; text: string };

export type Chapter = {
  eyebrow: string;
  title: string;
  lede: string;
  items: Shipped[];
  art: { src: string; alt: string; landscape?: { width: number; height: number } };
};

export const chapters = {
  agents: {
    eyebrow: "App · Agents",
    title: "More agents, safer hand-offs.",
    lede: "Any ACP agent can run in Carbon now, and credentials reach an agent without passing through the chat.",
    items: [
      { date: "2026-11-14", text: "Secret hand-offs: an agent asks for a credential through a card, never the chat." },
      { date: "2026-11-15", text: "ACP agents run through one generic harness, with models, permissions and recovery." },
      { date: "2026-11-15", text: "Describe a Linear or GitHub issue in a conversation, review it, create it." },
      { date: "2026-11-15", text: "Switch profiles from the sidebar footer, each with an icon and a colour." },
      { date: "2026-11-16", text: "Agents share Carbon’s MCP connections. Sends are safe to retry and survive a restart." },
      { date: "2026-11-29", text: "Codex asks its questions through Carbon’s question card." },
      { date: "2026-12-06", text: "Subagents share a card with a status and task list for each one, plus a Stop all button." },
    ],
    art: { src: "/presentation/one-place.webp", alt: "Poster: Your agents. One place to build." },
  },
  canvas: {
    eyebrow: "App · Design",
    title: "Design, beside the agents.",
    lede: "Canvas went from a file format to a rebuilt Design workspace that agents can drive from the CLI.",
    items: [
      { date: "2026-11-16", text: "A canvas file format, and commands agents edit it with, with turn-based undo." },
      { date: "2026-11-18", text: "Browser screens become frames. Project design tokens load in." },
      { date: "2026-11-20", text: "The Design workspace ships: frames, text, a layer inspector and theme tokens." },
      { date: "2026-11-23", text: "A graphics-backed board, and agent edits previewed live inside frames." },
      { date: "2026-11-28", text: "Design moves to the rail. Linked canvases open beside the chat." },
      { date: "2026-11-29", text: "Pen and Pencil, SVG in and out, a new inspector and React layers." },
      { date: "2026-11-30", text: "Figma import, multi-select, and export to PNG, SVG, PDF or JSX." },
      { date: "2026-12-02", text: "A rebuilt editor: rich text, groups, point editing, video, faster large pages." },
      { date: "2026-12-02", text: "Agents read a layer as JSX and write it back in place." },
      { date: "2026-12-06", text: "Edit vector points with Lasso, Paint, Bend and Cut. Frame names double as handles." },
      { date: "2026-12-07", text: "Canvas PDFs keep frame sizes, gradients and soft shadows." },
    ],
    art: { src: "/presentation/draw-then-build.webp", alt: "Poster: Draw it. Then build it." },
  },
  spaces: {
    eyebrow: "App · Spaces",
    title: "Spaces holds more than pages.",
    lede: "Spaces landed on Friday the 13th with Markdown Pages. Slides, images and videos followed.",
    items: [
      { date: "2026-11-13", text: "Spaces ships with Markdown Pages, ready to use as task context." },
      { date: "2026-11-20", text: "Slide decks: create, present and export to PowerPoint." },
      { date: "2026-11-20", text: "Generated images and uploads, all in one place." },
      { date: "2026-11-30", text: "Save a browser recording, trim it in OpenMotion Studio, export an MP4." },
      { date: "2026-11-30", text: "A vertical thumbnail rail in the slide editor." },
      { date: "2026-12-06", text: "Save any MP4 to Videos from a chat, a file or the CLI." },
    ],
    art: { src: "/presentation/give-ideas-shape.webp", alt: "Poster: Give ideas shape." },
  },
  coding: {
    eyebrow: "App · Coding",
    title: "A calmer coding session.",
    lede: "Tools moved to the top rail, the composer follows you to every tab, and you can point at the page you mean.",
    items: [
      { date: "2026-11-21", text: "Terminals and session tools open as tabs in the top rail." },
      { date: "2026-11-26", text: "Ask: click or drag over the browser, add a note, send it to the agent." },
      { date: "2026-11-26", text: "The composer floats over Files, Changes and the browser." },
      { date: "2026-12-01", text: "The working indicator is the orb, moving differently as the agent reasons, searches or waits." },
      { date: "2026-12-01", text: "The rail runs Home, Spaces, Automations, Design, Issues. Custom prompts get icons." },
      { date: "2026-12-02", text: "Web apps in the browser get their ⌘-shortcuts before Carbon does." },
      { date: "2026-12-02", text: "Downloads save to Downloads, with one history across tabs." },
      { date: "2026-12-02", text: "Markdown task lists show as checkboxes in chat." },
    ],
    art: { src: "/presentation/stay-in-flow.webp", alt: "Poster: Stay in flow." },
  },
  automations: {
    eyebrow: "App · Automations",
    title: "Prompts on a schedule.",
    lede: "Carbon can now start work on its own: the same prompt, once or on repeat, each run in a fresh session.",
    items: [
      { date: "2026-11-30", text: "Run a prompt once or on a schedule, with a history of every run." },
      { date: "2026-11-30", text: "Paused one-offs, waiting input and rate limits are handled." },
      { date: "2026-12-01", text: "Repeat every 5 minutes to 12 hours, under the stance you pick." },
      { date: "2026-12-01", text: "Agents schedule prompts with carbon automation. ⌘Y opens the page." },
    ],
    art: { src: "/presentation/another-pass.webp", alt: "Poster: Make another pass." },
  },
  projects: {
    eyebrow: "App · Projects",
    title: "The sidebar, rebuilt around projects.",
    lede: "Chats live inside their projects now, and the agent's browser and canvas show up in the conversation.",
    items: [
      { date: "2026-12-03", text: "Projects in the sidebar: several folders each, with a pin, a hover card and an Edit dialog." },
      { date: "2026-12-03", text: "Browser recordings save to Spaces → Videos. Edit them in OpenMotion Studio." },
      { date: "2026-12-04", text: "Project icons: pick a preset or upload an image." },
      { date: "2026-12-04", text: "The running-agent orb sits on the minimized composer's rim." },
      { date: "2026-12-04", text: "A new chat shows in its project the moment you send it. Streaming redraws less." },
      { date: "2026-12-04", text: "Canvas: fold groups in Layers, rename files, see each canvas's first page." },
      { date: "2026-12-05", text: "The browser page or canvas the agent is using shows as a card in the chat." },
    ],
    art: { src: "/presentation/side-by-side.webp", alt: "Poster: Run side by side." },
  },
  atoms: {
    eyebrow: "App · Atoms",
    title: "Meet the agents that stay on.",
    lede: "An Atom has its own memory, routines and a continuing conversation. It can start a task or hand work to another Atom, even after you quit Carbon.",
    items: [
      { date: "2026-12-06", text: "Start with a blank Atom. Give it a name, an animated portrait and an agent." },
      { date: "2026-12-06", text: "Activity shows its tasks and routines. Library searches its memory, files, links and media." },
      { date: "2026-12-06", text: "Answer a task’s questions and permission requests from the Atom’s chat." },
      { date: "2026-12-07", text: "Chats show full replies and date breaks, with approvals and generated media alongside them." },
      { date: "2026-12-08", text: "Drag to reorder your roster or pin a favorite. The order follows the server." },
    ],
    art: {
      src: "/evolution/atom-chat.webp",
      alt: "An Atom conversation with Scout’s Activity and Library beside it.",
      landscape: { width: 1440, height: 900 },
    },
  },
  workspace: {
    eyebrow: "App · Workspace",
    title: "A tab for what you’re doing.",
    lede: "Tasks, chats and tools can stay open while you switch between them. The floating chat card keeps the conversation within reach.",
    items: [
      { date: "2026-12-07", text: "Each Atom remembers its tabs and where you left off, even after a restart." },
      { date: "2026-12-08", text: "An Atom’s chat, tasks and expanded tools share one row. A task has its own row and a link back to its Atom." },
      { date: "2026-12-08", text: "+ or ⌘T opens a New tab for file search, URLs and pinned tool cards." },
      { date: "2026-12-08", text: "Pages and Slides open in that row with their full editors and come back after a restart." },
    ],
    art: {
      src: "/evolution/workspace-tabs.webp",
      alt: "A task’s New tab with file search, pinned tools and the floating chat card.",
      landscape: { width: 1440, height: 900 },
    },
  },
} satisfies Record<string, Chapter>;

export const showcase: Shipped[] = [
  { date: "2026-12-05", text: "Showcase opens as a gallery of projects built with Carbon. Send a project URL to submit it for review." },
  { date: "2026-12-08", text: "Two homepage chapters show who Atoms are and how they start tasks, bring questions back and share notes." },
  { date: "2026-12-08", text: "The roadmap adds animated Atoms cards and lists Atoms Board as in progress." },
];

export const website: Shipped[] = [
  { date: "2026-11-14", text: "The hero and app preview match the current app." },
  { date: "2026-11-20", text: "Tower Shift, a platformer for the crew. Five floors a day later." },
  { date: "2026-11-22", text: "A page for the Design workspace." },
  { date: "2026-11-23", text: "An interactive presentation." },
  { date: "2026-11-26", text: "Hardcore mode: finish under 1:45 for the prize." },
  { date: "2026-12-01", text: "The orb logo, across the site." },
  { date: "2026-12-02", text: "An animated roadmap: shipped, in beta, next." },
  { date: "2026-12-02", text: "A specimen page for Carbon Sans, linked from the footer." },
  { date: "2026-12-03", text: "Every page sets in Carbon Sans." },
];

/// The homepage redesign and what came with it on 4 December.
export const siteDesign: Shipped[] = [
  { date: "2026-12-04", text: "“Carbon is code”: the headline swaps to design and life over a molecule of orbs." },
  { date: "2026-12-04", text: "Reviews from real designers and engineers replace the samples." },
  { date: "2026-12-04", text: "One nav and one footer on every page, closing on “Build what’s next”." },
  { date: "2026-12-04", text: "New share cards. The Design workspace pages fold into the homepage." },
  { date: "2026-12-04", text: "The site and docs also deploy to Cloudflare, as a failover for Vercel." },
];

/// What the site publishes for agents, all live since 4 December.
export const agentReady = [
  { path: "/llms.txt", text: "A project reference for language models." },
  { path: "Accept: text/markdown", text: "Any page answers in Markdown, with token counts." },
  { path: "/mcp", text: "The docs as an MCP server: list, search and read." },
  { path: "WebMCP", text: "Search the docs, open a page, get install steps, from the page itself." },
  { path: "/.well-known/agent-skills", text: "A Carbon skill agents can install." },
  { path: "/.well-known/search", text: "Search for Agents, answered in Markdown." },
  { path: "/openapi.json", text: "The API catalog, with an OpenAPI description." },
  { path: "/robots.txt", text: "Crawler rules, Content Signals and the sitemaps." },
];

export const changelogRoadmap: Shipped[] = [
  { date: "2026-12-02", text: "The roadmap: shipped, in beta, being built and planned." },
  { date: "2026-12-04", text: "Cards not shipped yet take upvotes, one per visitor." },
  { date: "2026-12-04", text: "A release can credit its contributors by name." },
  { date: "2026-12-04", text: "A feature shipped from the roadmap can name how many voted for it." },
  { date: "2026-12-04", text: "Both pages share the homepage's nav and footer, and get share cards." },
];

export { DISCORD } from "@/lib/links";

export const sansPosters = [
  "Identity", "Weight axis", "Construction", "Character atlas", "Type scale",
  "Light to black", "Figures", "Beyond A–Z", "Alternates", "Playground",
].map((title, index) => ({ title, src: `/evolution/posters/sans-${String(index + 1).padStart(2, "0")}.jpg` }));

export const shareCards = [
  { title: "Homepage", src: "/evolution/posters/share-home.jpg" },
  { title: "Changelog", src: "/evolution/posters/share-changelog.jpg" },
  { title: "Roadmap", src: "/evolution/posters/share-roadmap.jpg" },
  { title: "X banner", src: "/evolution/posters/share-x.jpg" },
];

export const livePages = [
  { path: "/", label: "Home" },
  { path: "/changelog", label: "Changelog" },
  { path: "/roadmap", label: "Roadmap" },
  { path: "/font", label: "Font" },
  { path: "/game", label: "Tower Shift" },
  { path: "/presentation", label: "Presentation" },
] as const;

/// Counted from the font file, as the specimen page states them.
export const carbonSans = {
  stats: [
    { name: "Weights", value: "100–900" },
    { name: "Glyphs", value: "975" },
    { name: "Stylistic sets", value: "11" },
    { name: "Scripts", value: "Latin, Cyrillic, CJK" },
  ],
  items: [
    { date: "2026-12-02", text: "Carbon Sans Variable: one upright sans from Thin to Black." },
    { date: "2026-12-02", text: "Free under the SIL Open Font License. Download it from the font page." },
    { date: "2026-12-03", text: "It sets the app, the site, the docs and the iPhone app." },
    { date: "2026-12-03", text: "Japanese and Chinese join, and the wordmark is redrawn in it." },
    { date: "2026-12-03", text: "A launch film, in the films, and ten posters." },
  ],
};

export type Film = { slug: string; title: string; series: string; length: string; date: string };

export const films: Film[] = [
  { slug: "carbon-sans-launch", title: "Carbon Sans", series: "Launch", length: "0:30", date: "2026-12-03" },
  { slug: "launch-november", title: "Launch — November", series: "Launch", length: "0:45", date: "2026-11-26" },
  { slug: "launch-crew-cut", title: "Launch — Crew Cut", series: "Launch", length: "1:05", date: "2026-11-26" },
  { slug: "teaser-20", title: "Teaser", series: "Launch", length: "0:20", date: "2026-11-27" },
  { slug: "brand-film", title: "Brand Film", series: "Brand", length: "0:30", date: "2026-12-02" },
  { slug: "across-the-horizon", title: "Across the Horizon", series: "Brand", length: "0:30", date: "2026-12-02" },
  { slug: "enough-to-smell-it", title: "Enough to Smell It", series: "Brand", length: "0:48", date: "2026-11-29" },
  { slug: "in-parallel", title: "In Parallel", series: "Brand", length: "0:48", date: "2026-12-02" },
  { slug: "material-studies", title: "Material Studies", series: "Material", length: "0:20", date: "2026-11-27" },
  { slug: "material-studies-2", title: "Material Studies II", series: "Material", length: "0:20", date: "2026-11-27" },
  { slug: "material-orbits", title: "Material Orbits", series: "Material", length: "0:30", date: "2026-11-29" },
  { slug: "website-update", title: "Website Update", series: "Product & site", length: "0:49", date: "2026-11-19" },
  { slug: "product-video", title: "Product Video", series: "Product & site", length: "0:59", date: "2026-12-02" },
];

export const marks = [
  { src: "/evolution/mark-1-before.svg", date: "2026-11-13", name: "The first mark" },
  { src: "/evolution/mark-2-geometric.svg", date: "2026-11-16", name: "Geometric" },
  { src: "/evolution/mark-3-orb.svg", date: "2026-12-01", name: "The orb" },
];
