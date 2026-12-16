/// The changelog parser, apart from the file it reads so `node --test` can
/// load it: no path aliases and no `?raw` import here.
///
/// Format is written down at the top of CHANGELOG.md itself.

export type Media = { kind: "image" | "video"; url: string; alt: string };
/// How many people voted for the roadmap card an item shipped. `roadmap` is the
/// card's art id, which is also its anchor on `/roadmap`.
export type Votes = { count: number; roadmap: string };
/// `title` is the item's bold lead when it ends a sentence — `**Title.** Rest`.
/// A bold run mid-sentence (`**⌘E** opens it`) is not a title, and the item is
/// a one-liner with `title: null`.
export type Item = { title: string | null; body: string; media: Media[]; votes: Votes | null };
export type SectionKind = "new" | "improved" | "fixed";
export type Section = { kind: SectionKind; items: Item[] };
/// `github` is the login for a name written `@login`, and null for a plain name.
export type Contributor = { name: string; github: string | null };
export type Release = {
  version: string;
  date: string | null;
  /// Raises the app's what's-new card for readers who update to it.
  notify: boolean;
  /// The app shows these on its beta channel; the site includes dated betas.
  beta: boolean;
  sections: Section[];
  contributors: Contributor[];
};

/// Media lives in this site's `public/changelog/`. Absolute, since the app
/// reads the same URLs out of `/changelog.json`.
const MEDIA_BASE = "https://carbonhq.sh";

const SECTIONS: Record<string, SectionKind> = {
  New: "new",
  Improved: "improved",
  Fixed: "fixed",
};
const CONTRIBUTORS = "Contributors";
const MEDIA_LINE = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/;
// A label with no number is a card named before `pnpm credits` counted it.
const VOTES_LINE = /^\s*\[(?:(\d+) )?voters?\]\((?:https:\/\/carbonhq\.sh)?\/roadmap#([\w-]+)\)\s*$/;
const VIDEO = /\.(mp4|m4v|mov|webm)$/i;
const TITLE = /^\*\*(.+?)[.!?]\*\*\s*/s;
const LOGIN = /^@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)$/;

function toItem(lines: string[], media: Media[], votes: Votes | null): Item {
  const text = lines
    .join("\n")
    .split(/\n\s*\n/)
    .map((p) => p.split("\n").map((l) => l.trim()).join(" ").trim())
    .filter(Boolean)
    .join("\n\n");
  const m = TITLE.exec(text);
  return m
    ? { title: m[1], body: text.slice(m[0].length), media, votes }
    : { title: null, body: text, media, votes };
}

/// One line of the Contributors section: names split on commas, a list
/// marker allowed, so `- @a, @b` and `@a, Jane Doe` both read.
function toContributors(line: string): Contributor[] {
  return line
    .replace(/^\s*-\s+/, "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => {
      const login = LOGIN.exec(name)?.[1] ?? null;
      return { name: login ?? name, github: login };
    });
}

/// Pure, so it is testable without the file.
export function parseChangelog(md: string, mediaBase = MEDIA_BASE): Release[] {
  const releases: Release[] = [];
  let section: Section | null = null;
  let crediting = false;
  let lines: string[] | null = null;
  let media: Media[] = [];
  let votes: Votes | null = null;

  const flush = () => {
    if (section && lines) section.items.push(toItem(lines, media, votes));
    lines = null;
    media = [];
    votes = null;
  };

  for (const line of md.split("\n")) {
    if (line.startsWith("## ")) {
      flush();
      section = null;
      crediting = false;
      const [version, ...rest] = line.slice(3).split("·").map((s) => s.trim());
      releases.push({
        version,
        date: rest.find((r) => /^\d{4}-\d{2}-\d{2}$/.test(r)) ?? null,
        notify: rest.includes("notify"),
        beta: version.includes("-") || rest.includes("beta"),
        sections: [],
        contributors: [],
      });
    } else if (line.startsWith("### ")) {
      flush();
      const heading = line.slice(4).trim();
      const kind = SECTIONS[heading];
      const release = releases.at(-1);
      crediting = heading === CONTRIBUTORS && release !== undefined;
      section = kind && release ? { kind, items: [] } : null;
      if (section) release!.sections.push(section);
    } else if (crediting) {
      const release = releases.at(-1)!;
      for (const person of toContributors(line)) {
        const seen = release.contributors.some((c) => c.name.toLowerCase() === person.name.toLowerCase());
        if (!seen) release.contributors.push(person);
      }
    } else if (!section) {
      continue;
    } else if (line.startsWith("- ")) {
      flush();
      lines = [line.slice(2)];
    } else if (lines) {
      const vote = VOTES_LINE.exec(line);
      const m = MEDIA_LINE.exec(line);
      if (vote) {
        if (vote[1] !== undefined) votes = { count: Number(vote[1]), roadmap: vote[2] };
      } else if (m)
        media.push({
          kind: VIDEO.test(m[2]) ? "video" : "image",
          url: /^https?:/.test(m[2]) ? m[2] : `${mediaBase}/${m[2].replace(/^\.?\//, "")}`,
          alt: m[1],
        });
      else lines.push(line);
    }
  }
  flush();
  return releases.filter((release) => release.version !== "Unreleased");
}

/// Installed apps filter the shared feed by the beta flag alone. Everything below
/// 0.1.0 is the 0.30–0.33 beta line from before the renumbering (#91), so stable
/// readers never see it.
export function appChangelog(releases: Release[]): Release[] {
  const start = releases.findIndex((release) => release.version === "0.1.0");
  return releases.map((release, i) =>
    start >= 0 && i > start ? { ...release, beta: true } : release,
  );
}
