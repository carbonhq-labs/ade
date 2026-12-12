import { docView, openDocTab, type DocView } from "@/lib/docTabs";
import { createDeck, createPage } from "@/lib/pages";
import type { ServerId } from "@/lib/transport";

/// A New tab's Page or Slides: creates the document in Spaces, as ⌘⇧P does,
/// and opens it as a tab in `row`. Answers the view to light.
export async function newDocTab(row: string, deck: boolean, server: ServerId, projectPaths: string[]): Promise<DocView> {
  const created = await (deck ? createDeck : createPage)(server, projectPaths);
  const doc = { id: created.id, server: created.server, title: created.title, deck };
  openDocTab(row, doc);
  return docView(doc);
}
