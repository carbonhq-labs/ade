export const layoutIntro = {
  old: "pnpm workspace, three apps, no shared package yet — plus a native iOS app outside the workspace.",
  next: "pnpm workspace, four apps (desktop, web, docs, cloud), no shared package yet — plus a Rust CLI and a native iOS app outside the workspace.",
};
export const iosNote = "The iOS app speaks `carbon-serve`’s wire with hand-written `Codable` types, so a change to a command’s arguments, an event’s shape or the serve protocol is a change there too. Every decode is lenient by design, so a renamed field shows up as a missing row.";

export function layoutLines(version: "base" | "first" | "final") {
  return [
    "apps/desktop/   the Tauri app — everything below this section describes it",
    "apps/web/       marketing site: Next.js App Router, Tailwind 4, deploy Vercel",
    "apps/docs/      docs: Blume (Astro), own Vercel project, served at carbonhq.sh/docs",
    ...version === "base" ? [] : [
      "apps/cloud/     Carbon Cloud service: Node 24, Postgres or SQLite, Worker preview",
      "apps/cli/       `carbon` CLI: standalone Cargo crate sharing crates with desktop",
    ],
    ...version === "first" ? ["apps/island/    Mac status window"] : [],
    "apps/ios/       SwiftUI client of carbon-serve, XcodeGen project",
  ];
}

export function layoutMarkdown(version: Parameters<typeof layoutLines>[0]) {
  return ["# CLAUDE.md", "", "## Repo layout", "", version === "base" ? layoutIntro.old : layoutIntro.next,
    "", "```", ...layoutLines(version), "```", "", iosNote].join("\n");
}
