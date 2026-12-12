import overview from "../../public/llms.txt?raw";
import { THEMES } from "@/app/roadmap/items";
import { loadChangelog } from "./changelog";
import { DOCS_SEARCH_INDEX } from "./docs-origin";
import { SITE } from "./links";

type SearchPage = {
  path: string;
  title: string;
  description: string;
  passages: string[];
};

const publicPages = [
  {
    path: "/download",
    title: "Download Carbon",
    description: "Choose a Carbon desktop download for your platform.",
  },
  {
    path: "/font",
    title: "Carbon Sans Variable",
    description: "Download Carbon Sans Variable, an upright sans from 100 to 900 with Japanese and Chinese glyphs, free under the SIL Open Font License.",
  },
  {
    path: "/game",
    title: "Tower Shift · Carbon Arcade",
    description: "Cross the tower’s exterior catwalks, collect keycards, rescue four coding agents, and restore the signal on the fifth floor.",
  },
  {
    path: "/presentation",
    title: "Carbon presentation",
    description: "An interactive presentation of Carbon’s agents, coding workspace, and canvas.",
  },
];

function marketingPages(): SearchPage[] {
  return [
    {
      path: "/",
      title: "Carbon",
      description: "Build with agents.",
      passages: overview.split("\n## ", 1)[0].split("\n")
        .filter((line) => /^[-\u003e] /.test(line))
        .map((line) => line.slice(2)),
    },
    ...publicPages.map((page) => ({ ...page, passages: [] })),
    {
      path: "/roadmap",
      title: "Carbon Roadmap",
      description: "What Carbon has shipped, what is on the beta channel, and what comes next.",
      passages: THEMES.flatMap((theme) => theme.items.map((item) => `${item.title} (${item.status}). ${item.body}`)),
    },
    ...loadChangelog().filter((release) => (!release.beta || release.date) && release.sections.length > 0).map((release) => ({
      path: "/changelog",
      title: `Carbon Changelog · ${release.version}`,
      description: release.date
        ? `Changes in Carbon ${release.version}, released on ${release.date}.`
        : `Changes in Carbon ${release.version}.`,
      passages: release.sections.flatMap((section) => section.items.map((item) =>
        [item.title, item.body].filter(Boolean).join(". "),
      )),
    })),
  ];
}

function isDocsEntry(value: unknown): value is {
  route: string;
  title: string;
  description: string;
  content: string;
} {
  return typeof value === "object" && value !== null
    && "route" in value && typeof value.route === "string" && value.route.startsWith("/")
    && "title" in value && typeof value.title === "string"
    && "description" in value && typeof value.description === "string"
    && "content" in value && typeof value.content === "string";
}

async function docsPages(): Promise<SearchPage[]> {
  const response = await fetch(DOCS_SEARCH_INDEX, {
    next: { revalidate: 300 },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`Docs index returned ${response.status}`);

  const entries: unknown = await response.json();
  if (!Array.isArray(entries) || !entries.length || !entries.every(isDocsEntry)) {
    throw new Error("Docs index has an unexpected format");
  }

  return entries.map(({ route, title, description, content }) => ({
    path: route === "/" ? "/docs" : `/docs${route}`,
    title,
    description,
    passages: (content.match(/(?:\S+\s*){1,55}/g) ?? []).map((passage, index, passages) =>
      `${index > 0 ? "…" : ""}${passage.trim()}${index < passages.length - 1 ? "…" : ""}`,
    ),
  }));
}

const stopWords = new Set("a an and are can do does for from how i in is it of on or that the to use what when where which with you your".split(" "));

function words(text: string): Set<string> {
  const tokens = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+(?:\.\p{N}+)*/gu) ?? [];
  return new Set(tokens.map((word) => word.replace(/(\p{L}{3}[^s])s$/u, "$1")));
}

function markdownText(value: string): string {
  return value.trim().replace(/\s+/gu, " ").replace(/[\\`*_\[\]<>]/g, "\\$&");
}

/// Rank public website and docs pages, returning one excerpt per source URL.
export async function searchSite(query: string): Promise<string> {
  const heading = `# Search results for: "${markdownText(query)}"\n\n`;
  const terms = [...words(query)].filter((word) => !stopWords.has(word));
  if (terms.length > 1 && terms.includes("carbon")) terms.splice(terms.indexOf("carbon"), 1);
  if (!terms.length) return heading + "No results found.\n";

  const pages = [...marketingPages(), ...await docsPages()];
  const pathsByTerm = new Map(terms.map((term) => [term, new Set<string>()]));
  for (const page of pages) {
    const tokens = words([page.title, page.description, ...page.passages].join(" "));
    for (const [term, paths] of pathsByTerm) {
      if (tokens.has(term)) paths.add(page.path);
    }
  }
  const sourceCount = new Set(pages.map((page) => page.path)).size;
  const weights = [...pathsByTerm].map(([term, paths]) => ({
    term,
    weight: 1 + Math.log((sourceCount + 1) / (paths.size + 1)),
  }));
  const score = (text: string) => {
    const tokens = words(text);
    return weights.reduce((sum, { term, weight }) => sum + (tokens.has(term) ? weight : 0), 0);
  };
  const ranked = pages.map((page) => {
    let excerpt = page.description;
    let excerptScore = 0;
    for (const passage of page.passages) {
      const passageScore = score(passage);
      if (passageScore > excerptScore) {
        excerpt = passage;
        excerptScore = passageScore;
      }
    }

    return {
      ...page,
      excerpt,
      score: score(page.title) * 7 + score(page.description) * 3 + excerptScore * 2
        + (page.title.toLowerCase() === query.toLowerCase() ? 5 : 0),
    };
  }).filter((page) => page.score > 0).sort((a, b) => b.score - a.score);

  const byPath = new Map<string, (typeof ranked)[number]>();
  for (const page of ranked) {
    if (!byPath.has(page.path)) byPath.set(page.path, page);
    if (byPath.size === 8) break;
  }
  const results = [...byPath.values()];
  if (!results.length) return heading + "No results found.\n";

  return heading + results.map(({ title, path, excerpt }) =>
    `## [${markdownText(title)}](<${SITE}${path}>)\n\n${markdownText(excerpt)}`,
  ).join("\n\n") + "\n";
}
