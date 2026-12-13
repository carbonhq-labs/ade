import { REPO } from "@/lib/links";

const STABLE_MANIFEST = "https://carbonhq-labs.github.io/ade/stable.json";
const MACOS_FALLBACK = `${REPO}/releases/download/v1.0.0/Carbon_1.0.0_universal.dmg`;

/// Keep a known stable installer available if Pages or GitHub is unreachable.
export async function macosDownload(): Promise<string> {
  return (await stableDownload()) ?? MACOS_FALLBACK;
}

/// The stable manifest selects the desktop release independently of CLI tags.
async function stableDownload(): Promise<string | null> {
  const options = { next: { revalidate: 60 } };

  try {
    const manifest = await fetch(STABLE_MANIFEST, { ...options, signal: AbortSignal.timeout(5000) });
    if (!manifest.ok) return null;
    const { version } = await manifest.json();
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return null;

    const mirror = process.env.DOWNLOADS_URL?.replace(/\/$/, "");
    if (mirror) return `${mirror}/Carbon_universal.dmg`;

    const repo = new URL(REPO).pathname.slice(1);
    const release = await fetch(`https://api.github.com/repos/${repo}/releases/tags/v${version}`, {
      ...options,
      signal: AbortSignal.timeout(5000),
    });
    if (!release.ok) return null;
    const { assets } = await release.json() as {
      assets: { name: string; browser_download_url: string }[];
    };
    return assets.find((asset) => asset.name.endsWith("_universal.dmg"))?.browser_download_url ?? null;
  } catch {
    return null;
  }
}
