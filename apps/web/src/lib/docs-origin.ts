import { SITE } from "./links";

// Blume serves under /docs in dev and at the output root in production.
export const DOCS_ORIGIN =
  process.env.DOCS_ORIGIN ||
  (process.env.NODE_ENV === "development" ? "http://localhost:4321/docs" : "");

export const DOCS_SEARCH_INDEX = `${DOCS_ORIGIN || `${SITE}/docs`}/blume-search.json`;
