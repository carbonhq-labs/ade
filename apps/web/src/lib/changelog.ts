// Bundled rather than read from disk: /.well-known/search parses it per
// request, and the Cloudflare copy of the site has no filesystem to read from.
import changelog from "../../../desktop/CHANGELOG.md?raw";

import { parseChangelog, type Release } from "./changelog-parse";

/// The desktop app's changelog, read at build time. The app fetches the parsed
/// result from `/changelog.json`, so [changelog-parse.ts](./changelog-parse.ts)
/// is the one parser — the app holds only the types.
export type {
  Contributor,
  Item,
  Media,
  Release,
  Section,
  SectionKind,
  Votes,
} from "./changelog-parse";
export { parseChangelog } from "./changelog-parse";

/// The whole file, parsed.
export function loadChangelog(): Release[] {
  return parseChangelog(changelog);
}
