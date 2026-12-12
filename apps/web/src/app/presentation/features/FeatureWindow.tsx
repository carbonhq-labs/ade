"use client";

import { useState, type ReactNode } from "react";

import Window, { type RailPlace } from "@/components/app/Window";
import { ScaledWindow } from "@/components/illustrations/ScaledWindow";
import { desktopHeroWindow } from "@/components/illustrations/heroWindowSize";

export type Navigate = (place: RailPlace | "board") => void;

/// The drawn app window open on one feature's page, at the deck's own size.
/// The sidebar toggle works; every rail door opens its chapter.
export function FeatureWindow({ place, onNavigate, sidebar, sidebarWidth, tabs, headerEnd, main, panel, panelBar, panelWidth }: {
  place: RailPlace;
  onNavigate: Navigate;
  sidebar?: ReactNode;
  sidebarWidth?: number;
  tabs?: ReactNode;
  headerEnd?: ReactNode;
  main: ReactNode;
  panel?: ReactNode;
  panelBar?: ReactNode;
  panelWidth?: number;
}) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  return (
    <ScaledWindow {...desktopHeroWindow} minScale={0}>
      <Window
        interactive
        place={place}
        onNavigate={onNavigate}
        className="h-full w-full"
        sidebar={sidebar}
        sidebarWidth={sidebarWidth}
        sidebarOpen={Boolean(sidebar) && sidebarOpen}
        onToggleSidebar={sidebar ? () => setSidebarOpen((open) => !open) : undefined}
        tabs={tabs}
        headerEnd={headerEnd}
        main={main}
        panel={panel}
        panelBar={panelBar}
        panelWidth={panelWidth}
      />
    </ScaledWindow>
  );
}

/// A list row in a feature's own sidebar, lit while it is the page shown.
export function NavRow({ icon, label, active, onClick, trailing }: {
  icon?: ReactNode;
  label: ReactNode;
  active?: boolean;
  onClick?: () => void;
  trailing?: ReactNode;
}) {
  const Row = onClick ? "button" : "div";
  return (
    <Row {...(onClick && { type: "button" as const, onClick, "aria-current": active ? ("page" as const) : undefined })}
      className={[
        "flex h-7 w-full min-w-0 shrink-0 items-center gap-2 rounded-md px-2 text-left text-ui",
        active ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-sidebar-foreground/80",
        onClick && !active ? "hover:bg-sidebar-accent/50" : "",
        "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      ].join(" ")}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing && <span className="shrink-0 text-muted-foreground">{trailing}</span>}
    </Row>
  );
}

/// A small heading over a run of sidebar rows.
export function NavHeading({ children }: { children: ReactNode }) {
  return <div className="mt-4 mb-1 px-2 text-ui text-muted-foreground">{children}</div>;
}
