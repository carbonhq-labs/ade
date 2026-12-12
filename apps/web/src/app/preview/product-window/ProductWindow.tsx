"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CircleDot, FileText, FolderOpen, Search, Star } from "lucide-react";
import { CanvasPreview } from "@/components/design/CanvasPreview";
import { IssueStateIcon } from "@/components/app/Issue";
import { ItemTab } from "@/components/app/Tabs";
import Window, { cx, previewViews, type PreviewNavigation, type PreviewView } from "@/components/app/Window";
import { Hero } from "@/components/illustrations/Hero";
import { ScaledWindow } from "@/components/illustrations/ScaledWindow";
import { desktopHeroWindow } from "@/components/illustrations/heroWindowSize";

export function ProductWindow() {
  const [{ view, visited }, setView] = useState<{ view: PreviewView; visited: PreviewView[] }>({ view: "Design", visited: ["Design"] });
  const restoreFocus = useRef(false);
  const root = useRef<HTMLElement>(null);

  const select = useCallback((view: PreviewView) => {
    setView((previous) => previous.view === view ? previous : {
      view,
      visited: previous.visited.includes(view) ? previous.visited : [...previous.visited, view],
    });
  }, []);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== location.origin) return;
      if (event.data?.type === "carbon-preview-select" && previewViews.includes(event.data.view)) select(event.data.view);
    };
    window.addEventListener("message", receive);
    window.parent.postMessage({ type: "carbon-preview-ready" }, location.origin);
    return () => window.removeEventListener("message", receive);
  }, [select]);

  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    root.current?.querySelector<HTMLElement>('[data-preview-active] button[aria-current="page"]')?.focus({ preventScroll: true });
  }, [view]);

  const navigation: PreviewNavigation = {
    view,
    onPick(next) {
      if (next === view) return;
      restoreFocus.current = true;
      select(next);
      window.parent.postMessage({ type: "carbon-preview-change", view: next }, location.origin);
    },
  };

  return (
    <main ref={root} aria-label="Carbon product preview" className="fixed inset-0 overflow-hidden bg-[#121212]">
      {visited.map((name) => (
        <div key={name} data-preview-view={name} data-preview-active={name === view ? "" : undefined} hidden={name !== view}>
          {name === "Home" && <Hero previewNavigation={navigation} />}
          {name === "Design" && <CanvasPreview windowOnly canvasNavigation previewNavigation={navigation} />}
          {name === "Spaces" && <SpacesPreview navigation={navigation} />}
          {name === "Issues" && <IssuesPreview navigation={navigation} />}
        </div>
      ))}
    </main>
  );
}

function SampleWindow({ navigation, sidebar, children, icon }: {
  navigation: PreviewNavigation;
  sidebar?: ReactNode;
  children: ReactNode;
  icon: ReactNode;
}) {
  return (
    <ScaledWindow {...desktopHeroWindow} minScale={0}>
      <Window
        interactive
        canvasNavigation
        previewNavigation={navigation}
        className="h-full w-full"
        sidebar={sidebar}
        sidebarOpen={Boolean(sidebar)}
        sidebarWidth={248}
        tabs={<ItemTab icon={icon} label={navigation.view} active fixed />}
        main={children}
      />
    </ScaledWindow>
  );
}

const pages = [
  { title: "Spaces launch plan", project: "Carbon", modified: "Today", favorite: true, description: "Plan the release of Spaces, gather the launch assets, and check the final walkthrough." },
  { title: "Release checklist", project: "Carbon", modified: "Today", favorite: false, description: "Check the desktop builds, confirm the release notes, and verify the download." },
  { title: "Homepage interview notes", project: "Website", modified: "Yesterday", favorite: false, description: "Visitors want to see how coding, design, and project work fit into one window." },
  { title: "Pricing page copy", project: "Website", modified: "Yesterday", favorite: false, description: "Explain that Carbon is free and open source and works with the agent subscriptions you already have." },
  { title: "Your guide to Pages", project: "Carbon", modified: "Nov 25", favorite: true, description: "Pages keep specs, notes, and decisions beside the conversations that use them." },
];

function SpacesPreview({ navigation }: { navigation: PreviewNavigation }) {
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [selected, setSelected] = useState<(typeof pages)[number]>();
  const visible = favoritesOnly ? pages.filter((page) => page.favorite) : pages;

  return (
    <SampleWindow navigation={navigation} icon={<FolderOpen className="size-3.5" />} sidebar={
      <nav aria-label="Spaces lists" className="flex w-[248px] flex-col gap-1 p-3 text-ui">
        <h2 className="px-2 py-2 font-medium">Spaces</h2>
        {[false, true].map((favorites) => {
          const Icon = favorites ? Star : FileText;
          return <button key={String(favorites)} type="button" aria-pressed={favoritesOnly === favorites} onClick={() => { setFavoritesOnly(favorites); setSelected(undefined); }} className={cx("flex h-8 items-center gap-2 rounded-md px-2 text-left hover:bg-accent", favoritesOnly === favorites && "bg-sidebar-accent")}>
            <Icon className="size-4 text-muted-foreground" aria-hidden />{favorites ? "Favorites" : "Pages"}
          </button>;
        })}
      </nav>
    }>
      <section className="mx-auto w-full max-w-[1080px] px-12 py-16">
        {selected ? (
          <>
            <button type="button" onClick={() => setSelected(undefined)} className="mb-6 rounded-md px-2 py-1 text-ui text-muted-foreground hover:bg-accent">← {favoritesOnly ? "Favorites" : "Pages"}</button>
            <h2 className="mb-4 text-3xl font-semibold">{selected.title}</h2>
            <p className="text-muted-foreground">{selected.description}</p>
          </>
        ) : (
          <>
            <h2 className="mb-6 text-3xl font-semibold">{favoritesOnly ? "Favorites" : "Pages"}</h2>
            <table className="w-full text-left text-ui">
              <thead className="border-b border-hairline text-muted-foreground">
                <tr><th className="py-2 font-normal">Title</th><th className="font-normal">Project</th><th className="font-normal">Modified</th></tr>
              </thead>
              <tbody>
                {visible.map((page) => (
                  <tr key={page.title} className="border-b border-hairline hover:bg-accent/50">
                    <td><button type="button" onClick={() => setSelected(page)} className="flex w-full items-center gap-2 py-3 text-left">
                      <FileText className="size-4 text-muted-foreground" aria-hidden />{page.title}
                      {page.favorite && <Star aria-label="Favorite" className="size-3 text-muted-foreground" />}
                    </button></td>
                    <td className="text-muted-foreground">{page.project}</td>
                    <td className="text-muted-foreground">{page.modified}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
    </SampleWindow>
  );
}

const issues = [
  { tracker: "Linear", id: "CBN-305", title: "Add product views to the landing page", kind: "started", status: "In Progress" },
  { tracker: "Linear", id: "CBN-304", title: "Check the landing page on mobile", kind: "unstarted", status: "Todo" },
  { tracker: "Linear", id: "CBN-299", title: "Explore two landing page directions", kind: "completed", status: "Done" },
  { tracker: "GitHub", id: "#248", title: "Read GitHub issues beside Linear", kind: "unstarted", status: "Open" },
  { tracker: "GitHub", id: "#255", title: "Paste images into a conversation", kind: "completed", status: "Closed" },
] as const;

function IssuesPreview({ navigation }: { navigation: PreviewNavigation }) {
  const [tracker, setTracker] = useState<"Linear" | "GitHub">("Linear");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const visible = issues.filter((issue) => issue.tracker === tracker && `${issue.id} ${issue.title}`.toLowerCase().includes(q));

  return (
    <SampleWindow navigation={navigation} icon={<CircleDot className="size-3.5" />}>
      <section className="mx-auto w-full max-w-[1080px] px-12 py-16">
        <h2 className="mb-6 text-3xl font-semibold">Issues</h2>
        <div className="mb-5 flex items-center justify-between gap-4">
          <div role="group" aria-label="Issue tracker" className="flex gap-1 rounded-lg bg-surface-frame p-1 text-ui">
            {(["Linear", "GitHub"] as const).map((name) => (
              <button key={name} type="button" aria-pressed={tracker === name} onClick={() => setTracker(name)} className={cx("rounded-md px-3 py-1 text-muted-foreground hover:text-foreground", tracker === name && "bg-sidebar-accent text-foreground")}>{name}</button>
            ))}
          </div>
          <label className="flex items-center gap-2 rounded-md border border-hairline px-3 py-2 text-ui text-muted-foreground">
            <Search className="size-4" aria-hidden /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search issues" placeholder="Search issues" className="bg-transparent text-foreground" />
          </label>
        </div>
        <ul className="text-ui">
          {visible.map((issue) => (
            <li key={issue.id} className="flex items-center gap-4 border-b border-hairline py-4">
              <IssueStateIcon kind={issue.kind} />
              <span className="w-16 shrink-0 text-muted-foreground">{issue.id}</span>
              <span className="min-w-0 flex-1 truncate">{issue.title}</span>
              <span className="text-muted-foreground">{issue.status}</span>
            </li>
          ))}
        </ul>
        {visible.length === 0 && <p className="py-4 text-ui text-muted-foreground">No matching issues</p>}
      </section>
    </SampleWindow>
  );
}
