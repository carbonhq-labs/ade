import { readFileSync } from "node:fs";
import path from "node:path";
import { agentMeta } from "@/lib/agent-discovery";
import { REPO, SITE } from "@/lib/links";
import { SITE_ANALYTICS_OPTIONS, SITE_ANALYTICS_PROPERTIES } from "@/lib/site-analytics";

export const dynamic = "force-static";

const TITLE = "Carbon — Build with agents";
const DESCRIPTION = "Run Claude Code, Codex, and other coding agents side by side. Keep tasks, conversations, designs, and pull requests in one place.";
const SHARE_IMAGE = `${SITE}/opengraph-image.png?v=2`;
const SHARE_IMAGE_ALT = "Carbon. Build with agents. A halftone atom with five orbiting spheres.";
const SCHEMA = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "WebSite", "@id": `${SITE}/#website`, name: "Carbon", url: SITE, publisher: { "@id": `${SITE}/#org` } },
    {
      "@type": "Organization",
      "@id": `${SITE}/#org`,
      name: "Carbon",
      url: SITE,
      logo: `${SITE}/icon.png`,
      sameAs: [REPO],
    },
    {
      "@type": "SoftwareApplication",
      name: "Carbon",
      url: SITE,
      description: DESCRIPTION,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "macOS",
      downloadUrl: `${SITE}/download`,
      license: "https://www.apache.org/licenses/LICENSE-2.0",
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      publisher: { "@id": `${SITE}/#org` },
    },
  ],
};

const METADATA = `
${agentMeta.map(({ name, content }) => `<meta name="${name}" content="${content}">`).join("\n")}
<meta name="description" content="${DESCRIPTION}">
<link rel="canonical" href="${SITE}/">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="icon" href="/icon-dark.svg" type="image/svg+xml" media="(prefers-color-scheme: dark)">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Carbon">
<meta property="og:url" content="${SITE}/">
<meta property="og:title" content="${TITLE}">
<meta property="og:description" content="${DESCRIPTION}">
<meta property="og:image" content="${SHARE_IMAGE}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${SHARE_IMAGE_ALT}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${TITLE}">
<meta name="twitter:description" content="${DESCRIPTION}">
<meta name="twitter:image" content="${SHARE_IMAGE}">
<meta name="twitter:image:alt" content="${SHARE_IMAGE_ALT}">
<script type="application/ld+json">${JSON.stringify(SCHEMA)}</script>
<script async src="/fonts/carbon-sans-cjk/load.js"></script>
<script defer src="/webmcp.js"></script>
`;

function analyticsScript(key: string) {
  return `<script type="module">
    import posthog from "/homepage-posthog.js";
    posthog.init(${JSON.stringify(key).replace(/</g, "\\u003c")}, {
      ...${JSON.stringify(SITE_ANALYTICS_OPTIONS)},
      loaded: ph => ph.register(${JSON.stringify(SITE_ANALYTICS_PROPERTIES)})
    });
    document.addEventListener("click", event => {
      const link = event.target instanceof Element && event.target.closest("[data-download-from]");
      if (link) posthog.capture("download", { platform: "selection", from: link.dataset.downloadFrom }, { transport: "sendBeacon" });
    });
  </script>`;
}

export function GET() {
  const document = readFileSync(path.join(process.cwd(), "public/design-proposals/carbon-for-designers/apple-style.html"), "utf8");
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  const head = METADATA + (key ? analyticsScript(key) : "");

  return new Response(document.replace("</head>", `${head}</head>`), {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
