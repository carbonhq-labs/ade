import type { Metadata } from "next";

import { MarketingNav } from "@/components/home/MarketingNav";
import { SEED } from "@/lib/showcase";
import { Gallery } from "./Gallery";

const title = "Showcase - Carbon";
const description = "Projects built with Carbon. Add yours by sending its address.";

export const metadata: Metadata = {
  title,
  description,
  openGraph: { title, description, url: "/showcase", siteName: "Carbon", type: "website" },
  twitter: { card: "summary_large_image", title, description },
};

/// Light whatever the scheme, like the gallery it is modelled on. The window
/// is the grid; the nav floats over it. The server draws the seed alone, since
/// the Cloudflare copy serves pages as built, and the grid reads the rest.
export default function Showcase() {
  return (
    <div className="fixed inset-0 overflow-hidden bg-[#f3f3f4] font-sans text-[#0c0c0e] antialiased">
      <h1 className="sr-only">Showcase: projects built with Carbon</h1>
      <Gallery initial={SEED} />
      {/* Keeps the nav readable over whatever tile drifts under it. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-linear-to-b from-[#f3f3f4] to-transparent" />
      <div className="absolute inset-x-0 top-0">
        <MarketingNav currentPage="showcase" tone="light" />
      </div>
    </div>
  );
}
