import React from "react";
import ReactDOM from "react-dom/client";

import ChangelogSettings from "@/components/settings/ChangelogSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { Release } from "@/lib/changelog";
import "../App.css";

/// Settings → Changelog over a faked feed (CBN-336): a release crediting
/// handles and a plain name with two roadmap vote counts, one crediting
/// nobody, and one shaped like a feed from a site deployed before credits.
const FEED: Release[] = [
  {
    version: "0.32.0",
    date: "2026-12-05",
    notify: false,
    beta: true,
    sections: [
      {
        kind: "new",
        items: [
          {
            title: "A new canvas editor",
            body: "Canvases open in a rebuilt editor with rich text, pages, groups and frames, Pen and Pencil.",
            media: [],
            votes: { count: 42, roadmap: "vector" },
          },
          {
            title: "Agents edit canvas layers as code",
            body: "`carbon canvas` reads a layer as JSX and writes it back in place.",
            media: [],
            votes: { count: 1, roadmap: "codeOut" },
          },
        ],
      },
      {
        kind: "fixed",
        items: [{ title: null, body: "**Canvas edits are kept** when an agent saves.", media: [], votes: null }],
      },
    ],
    contributors: [
      { name: "matthieu-pm", github: "matthieu-pm" },
      { name: "yogesharc", github: "yogesharc" },
      { name: "lucasjlhuang", github: "lucasjlhuang" },
      { name: "Jane Doe", github: null },
    ],
  },
  {
    version: "0.31.17",
    date: "2026-12-04",
    notify: false,
    beta: true,
    sections: [
      {
        kind: "improved",
        items: [{ title: "Faster while agents work", body: "Opening a session paints sooner.", media: [], votes: null }],
      },
    ],
    contributors: [],
  },
  {
    version: "0.31.16",
    date: "2026-12-04",
    notify: false,
    beta: true,
    sections: [
      {
        kind: "new",
        items: [{ title: "Project icons", body: "Pick a preset or upload an image.", media: [] }],
      },
    ],
  },
];

const realFetch = window.fetch.bind(window);
window.fetch = (input, init) =>
  String(input).endsWith("/changelog.json")
    ? Promise.resolve(Response.json(FEED))
    : realFetch(input, init);

function Demo() {
  return (
    <TooltipProvider>
      <div className="min-h-screen bg-background p-8 text-foreground">
        <DemoThemeBar />
        <div className="mx-auto mt-6 max-w-[640px]">
          <ChangelogSettings channel="beta" />
        </div>
      </div>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Demo />
  </React.StrictMode>,
);
