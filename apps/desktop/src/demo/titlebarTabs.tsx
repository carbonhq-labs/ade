import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatBubbleOvalLeftIcon } from "@heroicons/react/16/solid";
import { FileDiff, Folder, Globe, Plus } from "lucide-react";

import AppShell from "@/components/layout/AppShell";
import NavButtons from "@/components/layout/NavButtons";
import Rail, { RAIL_W } from "@/components/layout/Rail";
import TabStrip from "@/components/layout/TabStrip";
import { ItemTab } from "@/components/layout/ViewTabs";
import WindowToolbar from "@/components/layout/WindowToolbar";
import { SidebarToggle } from "@/components/Sidebar";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useDragReorder } from "@/hooks/useDragReorder";
import { tint } from "@/lib/browser";
import DemoThemeBar from "@/demo/ThemeBar";
import "../App.css";

/// The titlebar's tab strips (CBN-357): a lit tab that is a piece of the sheet,
/// flat tabs with a hover pill, a lone tab, browser pages with different
/// backgrounds, and the row beside a docked or shut sidebar.

const MARK = "size-3.5 shrink-0 text-muted-foreground";

// `?slow=10` stretches the lit tab's glide tenfold, slow enough to screenshot
// mid-trip.
const SLOW = Number(new URLSearchParams(location.search).get("slow")) || 1;
if (SLOW !== 1) {
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    const timing = typeof options === "number" ? { duration: options } : { ...options };
    if (typeof timing.duration === "number") timing.duration *= SLOW;
    return animate.call(this, frames, timing);
  };
}
const SIDEBAR_W = 240;

type Tab = { key: string; label: string; icon: React.ReactNode; page?: string; closable?: boolean; fixed?: boolean };

const ALL: Tab[] = [
  { key: "chat", label: "carbonhq / Chrome-style titlebar tabs", icon: <ChatBubbleOvalLeftIcon className={MARK} /> },
  { key: "changes", label: "Changes", icon: <FileDiff className={MARK} />, fixed: true, closable: true },
  { key: "files", label: "Files", icon: <Folder className={MARK} />, fixed: true, closable: true },
  { key: "white", label: "Example Domain", icon: <Globe className={MARK} />, page: "rgb(255, 255, 255)", closable: true },
  { key: "black", label: "A dark page", icon: <Globe className={MARK} />, page: "rgb(12, 12, 12)", closable: true },
  { key: "orange", label: "A brand-coloured page", icon: <Globe className={MARK} />, page: "rgb(240, 110, 30)", closable: true },
];

function Strip({ tabs, setTabs, active, setActive, alignX }: {
  tabs: Tab[];
  setTabs: (tabs: Tab[]) => void;
  active: string;
  setActive: (key: string) => void;
  alignX: number;
}) {
  const drag = useDragReorder(tabs, (t) => t.key, (t, _d, to) => {
    const rest = tabs.filter((x) => x.key !== t.key);
    rest.splice(to, 0, t);
    setTabs(rest);
  }, "x");
  return (
    <TabStrip listRef={drag.list} alignX={alignX}>
      {drag.shown.map((t, i) => (
        <ItemTab
          key={t.key}
          icon={t.icon}
          label={t.label}
          active={t.key === active}
          fixed={t.fixed}
          onPick={() => setActive(t.key)}
          onClose={t.closable ? () => setTabs(tabs.filter((x) => x.key !== t.key)) : undefined}
          onPointerDown={(e) => drag.start(e, i)}
          transform={drag.offset(i)}
          held={drag.drag?.from === i}
          gliding={!!drag.drag && drag.drag.from !== i}
        />
      ))}
      <button type="button" aria-label="Add a tab" onClick={() => setTabs(ALL)}
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground">
        <Plus className="size-3.5" />
      </button>
    </TabStrip>
  );
}

function Page({ tab }: { tab: Tab | undefined }) {
  if (tab?.page) {
    const paint = tint(tab.page);
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border bg-card px-2 text-ui" style={paint}>
          <span className="text-muted-foreground">https://</span>{tab.label.toLowerCase().replace(/ /g, "-")}.test
        </div>
        <div className="flex-1" style={{ background: tab.page }} />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 items-start justify-center p-8 text-ui text-muted-foreground">
      {tab ? `${tab.label}: the lit tab above should run straight into this sheet.` : "No tab"}
    </div>
  );
}

function Demo() {
  const [docked, setDocked] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [tabs, setTabs] = useState<Tab[]>(ALL);
  const [active, setActive] = useState("chat");
  const toggle = () => setDocked((d) => !d);
  const alignX = docked ? RAIL_W + SIDEBAR_W + 1 + 12 : 0;
  return (
    <TooltipProvider>
      <DemoThemeBar />
      <div className="flex flex-wrap items-center gap-2 p-3">
        <Button size="sm" onClick={toggle}>{docked ? "Shut sidebar" : "Open sidebar"}</Button>
        <Button size="sm" variant="outline" onClick={() => setFullscreen((f) => !f)}>{fullscreen ? "Windowed" : "Fullscreen"}</Button>
        <Button size="sm" variant="outline" onClick={() => { setTabs(ALL.slice(0, 1)); setActive("chat"); }}>Lone tab</Button>
        <Button size="sm" variant="outline" onClick={() => setTabs(ALL)}>All tabs</Button>
        {ALL.map((t) => (
          <Button key={t.key} size="sm" variant="ghost" onClick={() => setActive(t.key)}>Pick {t.key}</Button>
        ))}
      </div>
      {/* `?zoom=3` blows the shell up for judging edges and feet pixel by
          pixel; CSS `zoom` scales its layout whole, where page zoom reflows. */}
      <div className="h-[560px] min-h-0 border-y border-border" style={{ zoom: Number(new URLSearchParams(location.search).get("zoom")) || 1 }}>
        <AppShell
          sidebarMode={docked ? "docked" : "hidden"}
          sidebar={
            <aside className="flex shrink-0 flex-col gap-1 p-3 text-ui" style={{ width: SIDEBAR_W }}>
              {["Chrome-style titlebar tabs", "Fix the PR panel", "Ship the update"].map((name, i) => (
                <div key={name} className={i === 0 ? "rounded-md bg-sidebar-accent px-2 py-1.5" : "rounded-md px-2 py-1.5 text-muted-foreground"}>{name}</div>
              ))}
            </aside>
          }
          footer={null}
          rail={<Rail place="home" spaces={false} onHome={() => {}} onDesign={() => {}} onSpaces={() => {}} onIssues={() => {}} footer={null} />}
          header={
            <WindowToolbar fullscreen={fullscreen}>
              {/* Stand-ins for macOS's traffic lights, where `trafficLightPosition`
                  puts the real ones: 13px in, 14px across, centred on the row,
                  22.5px apart. Windowed, the toolbar keeps `--traffic-lights-w`
                  clear for them. */}
              {!fullscreen && (
                <div aria-hidden className="absolute top-1/2 left-[13px] flex -translate-y-1/2 gap-[8.5px]">
                  {["#ff5f57", "#febc2e", "#28c840"].map((c) => (
                    <span key={c} className="size-3.5 rounded-full" style={{ background: c, boxShadow: "inset 0 0 0 0.5px rgb(0 0 0 / 0.2)" }} />
                  ))}
                </div>
              )}
              {/* What sits before the row in the app, so a shut sidebar's
                  first tab lands where it does there: past the sheet's corner. */}
              <div className="flex shrink-0 items-center">
                <NavButtons canBack canForward={false} onBack={() => {}} onForward={() => {}} />
                <SidebarToggle onToggle={toggle} />
              </div>
              <span
                aria-hidden
                className={docked ? "toolbar-divider absolute h-4 w-px shrink-0 bg-hairline" : "toolbar-divider h-4 w-px shrink-0 bg-hairline"}
                style={docked ? { left: RAIL_W + SIDEBAR_W } : undefined}
              />
              <Strip tabs={tabs} setTabs={setTabs} active={active} setActive={setActive} alignX={alignX} />
            </WindowToolbar>
          }
        >
          <Page tab={tabs.find((t) => t.key === active)} />
        </AppShell>
      </div>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><Demo /></React.StrictMode>);
