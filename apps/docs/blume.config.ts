import { defineConfig } from "blume";
import { posthog, script } from "blume/analytics";
import agentSearch from "../web/src/lib/agent-search.json";

const analyticsKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;

const carbonSans = {
  name: "Carbon Sans Variable",
  variants: [{ src: "./fonts/CarbonSansVariable.woff2" }],
};

export default defineConfig({
  title: "Carbon Docs",
  description: "How to install and use Carbon, the desktop app for coding agents.",
  // The wordmark already says the name, so no text beside it. `href` leaves
  // the docs for the site, since `/` here is the docs' own index.
  logo: {
    image: { light: "/logo.svg", dark: "/logo-dark.svg", alt: "Carbon" },
    text: "",
    href: "https://carbonhq.sh",
  },
  content: { root: "content" },
  // Dark first, like the site and the app. The palette is the site's: neutral
  // ramp, near-white accent, Carbon Sans.
  theme: {
    mode: "dark",
    accent: { light: "oklch(0.205 0 0)", dark: "oklch(0.922 0 0)" },
    background: { dark: "oklch(0.145 0 0)" },
    fonts: { display: carbonSans, body: carbonSans, mono: "geist-mono" },
  },
  // With no analytics adapter a rating goes nowhere, so asking for one is a
  // button that does nothing.
  feedback: false,
  // The site's PostHog project and settings (apps/web instrumentation-client.ts):
  // the same cookie, so a visitor moving between the site and the docs stays one
  // person, no autocapture, no recording. `/ingest` is the site's own
  // rewrite, reachable because the docs are served through carbonhq.sh.
  // `source` is registered through the snippet's queue, which replays before
  // the first pageview fires, so every docs event can be told from the site's.
  analytics: analyticsKey ? [
    posthog({
      key: analyticsKey,
      host: "/ingest",
      ui_host: "https://us.posthog.com",
      persistence: "localStorage+cookie",
      autocapture: false,
      disable_session_recording: true,
      capture_pageview: "history_change",
      person_profiles: "identified_only",
    }),
    script({ content: 'posthog.register({ source: "docs" });' }),
  ] : [],
  agents: {
    llmsTxt: {
      details:
        "Carbon is a free, open-source macOS app that runs coding-agent CLIs (Claude Code, Codex, pi, fx and Grok Build) in one chat window, many sessions at once, each optionally in its own git worktree. Download it from https://carbonhq.sh. Its `carbon` command line (`curl -fsSL https://carbonhq.sh/install.sh | sh`) lets you or an agent create, list and message sessions, save drafts, link issues, share a dev server by public link and drive the built-in browser. Carbon can also run headless on a Linux server and be driven from the Mac app. Reach for these docs to answer what Carbon can do, where in the app a feature lives, and the exact steps, commands and flags.",
    },
  },
  seo: {
    metatags: Object.fromEntries(
      Object.entries(agentSearch).map(([key, value]) => [`agent:${key}`, value]),
    ),
  },
  github: { owner: "carbonhq-labs", repo: "ade", dir: "apps/docs" },
  footer: {
    copyright: `© ${new Date().getFullYear()} Carbon`,
  },
  // Served at carbonhq.sh/docs through a rewrite in apps/web. The content
  // folder is not named `docs`, or every page would land at /docs/docs/….
  deployment: { site: "https://carbonhq.sh", base: "/docs" },
});
