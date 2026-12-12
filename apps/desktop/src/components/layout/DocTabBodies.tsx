import { MountOnce } from "@/components/RightPanel";
import PageTabBody from "@/components/spaces/PageTabBody";
import "@/components/spaces/spaces.css";
import { closeDocTab, docView, retitleDocTab, setDocFlush, useDocTabs } from "@/lib/docTabs";
import type { Project } from "@/types/events";

/// The Pages and slide decks open as tabs in one row, each in the real Spaces
/// editor. Mounted the first time its tab is lit, then hidden rather than
/// unmounted, so switching tabs keeps each editor's place.
///
/// The same document can be open in Spaces at once: both read one draft queue
/// per Page (`usePageDocument`), and only the editor on screen is `active`.
export default function DocTabBodies({ row, tab, visible, projects }: {
  row: string;
  tab: string | null;
  /// The row's owner is on screen.
  visible: boolean;
  projects: Project[];
}) {
  const docs = useDocTabs(row);
  return docs.map((doc) => {
    const view = docView(doc);
    const shown = visible && tab === view;
    return (
      <MountOnce key={view} when={shown}>
        <div className={shown ? "spaces-workspace min-h-0" : "hidden"}>
          <main className="spaces-main library-pane">
            <PageTabBody
              page={{ id: doc.id, server: doc.server, title: doc.title, format: doc.deck ? "opf" : undefined }}
              shown={shown}
              active={shown}
              projects={projects}
              visibleProjects={null}
              onTitle={(title) => retitleDocTab(row, view, title)}
              onFlushReady={(flush) => setDocFlush(row, view, flush)}
              onTrashed={() => closeDocTab(row, view)}
              onHidden={() => {}}
              onOpenCurrent={() => {}}
            />
          </main>
        </div>
      </MountOnce>
    );
  });
}
