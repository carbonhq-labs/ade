import type { Metadata } from "next";
import { Geist_Mono } from "next/font/google";
import localFont from "next/font/local";
import Script from "next/script";
import { SCHEME_SCRIPT } from "@/components/home/scheme";
import { agentMeta } from "@/lib/agent-discovery";
import { SITE } from "@/lib/links";
import "./globals.css";

const carbonSans = localFont({
  src: "../../public/fonts/carbon-sans-variable/CarbonSansVariable.woff2",
  variable: "--font-carbon-sans",
  weight: "100 900",
  // No system-ui: Safari's carries PingFang, which would draw CJK before Carbon
  // Sans JP, SC or TC got the chance. globals.css ends the stack instead.
  fallback: [],
});
const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const title = "Carbon - Run every coding agent in one app.";
const description =
  "Supports Claude Code, Codex, Grok, pi and fx. Free and open source, runs on the subscriptions you already have.";

// Share images must use the public domain, even on a Vercel deployment URL.
const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || SITE;

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title,
  description,
  icons: {
    icon: [
      // Crawlers and browsers that ignore media still need a visible default.
      { url: "/icon.svg", type: "image/svg+xml", sizes: "any" },
      {
        url: "/icon-dark.svg",
        type: "image/svg+xml",
        sizes: "any",
        media: "(prefers-color-scheme: dark)",
      },
      {
        url: "/icon.svg",
        type: "image/svg+xml",
        sizes: "any",
        media: "(prefers-color-scheme: light)",
      },
    ],
  },
  openGraph: { title, description, type: "website", siteName: "Carbon" },
  twitter: { card: "summary_large_image", title, description },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // The font variables go on <html>, not <body>: `@theme` resolves
    // `--font-sans: var(--font-carbon-sans)` at `:root`, so a variable defined
    // one level down resolves to nothing and every utility silently falls back
    // to the system stack. `data-scroll-behavior` keeps a route change jumping
    // to the top rather than gliding there: Next 16 no longer overrides the
    // smooth scroll `globals.css` sets for anchor links unless asked.
    // `data-scheme` is set by the script below before paint, so it differs
    // from the server's HTML by design.
    <html
      lang="en"
      data-theme="dark"
      suppressHydrationWarning
      data-scroll-behavior="smooth"
      className={`${carbonSans.variable} ${geistMono.variable}`}
    >
      <head>
        {agentMeta.map(({ name, content }) => <meta key={name} name={name} content={content} />)}
        {/* Carbon Sans JP, SC and TC: 120 KB of faces no English page needs
            before it paints, so they load beside it. */}
        <script async src="/fonts/carbon-sans-cjk/load.js" />
      </head>
      {/* Nothing analytics-shaped mounts here: PostHog starts from
          `src/instrumentation-client.ts`, which Next runs before hydration. */}
      <body className="font-sans">
        <Script id="scheme" strategy="beforeInteractive">
          {SCHEME_SCRIPT}
        </Script>
        <Script src="/webmcp.js" strategy="beforeInteractive" />
        {children}
      </body>
    </html>
  );
}
