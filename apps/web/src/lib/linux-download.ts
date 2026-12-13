const REPO = "https://github.com/carbonhq-labs/ade";
const MANIFEST = "https://carbonhq-labs.github.io/ade/stable.json";
export const LINUX_ARCHES = ["x86_64", "aarch64"] as const;
export type LinuxArch = typeof LINUX_ARCHES[number];
export const LINUX_FORMATS = ["appimage", "deb", "rpm"] as const;
export type LinuxFormat = typeof LINUX_FORMATS[number];
export type LinuxDownloads = Partial<Record<LinuxArch, Partial<Record<LinuxFormat, string>>>>;

// Linux betas ship on their own tag, outside the stable updater manifest.
const beta = `https://github.com/matthieu-pm/carbonhq/releases/download/linux-v0.33.6-beta.1`;
export const LINUX_BETA = {
  x86_64: {
    appimage: `${beta}/Carbon_0.33.6-beta.1_amd64.AppImage`,
    deb: `${beta}/Carbon_0.33.6-beta.1_amd64.deb`,
    rpm: `${beta}/Carbon-0.33.6-0.beta.1.x86_64.rpm`,
  },
  aarch64: {
    appimage: `${beta}/Carbon_0.33.6-beta.1_aarch64.AppImage`,
    deb: `${beta}/Carbon_0.33.6-beta.1_arm64.deb`,
    rpm: `${beta}/Carbon-0.33.6-0.beta.1.aarch64.rpm`,
  },
} satisfies Record<LinuxArch, Record<LinuxFormat, string>>;

type Asset = { name: string; browser_download_url: string; size: number; state: string };

/// Offer only manifest-selected packages whose package and matching signature are published.
export async function linuxDownloads(request: typeof fetch = fetch): Promise<LinuxDownloads> {
  const get = (url: string) => request(url, {
    next: { revalidate: 60 }, signal: AbortSignal.timeout(5000), redirect: "manual",
  });
  try {
    const response = await get(MANIFEST);
    if (!response.ok) return {};
    const manifest = await response.json();
    if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) return {};
    if (!manifest.platforms || !LINUX_ARCHES.some(arch => LINUX_FORMATS.some(format => manifest.platforms[`linux-${arch}-${format}`]))) return {};
    const releaseResponse = await get(`https://api.github.com/repos/carbonhq-labs/ade/releases/tags/v${manifest.version}`);
    if (!releaseResponse.ok) return {};
    const release = await releaseResponse.json();
    if (release.draft || release.prerelease || release.tag_name !== `v${manifest.version}` || !Array.isArray(release.assets)) return {};
    const assets: Asset[] = release.assets;
    const available: LinuxDownloads = {};
    await Promise.allSettled(LINUX_ARCHES.flatMap(arch => LINUX_FORMATS.map(async format => {
      const entry = manifest.platforms[`linux-${arch}-${format}`];
      if (!entry || typeof entry.url !== "string" || typeof entry.signature !== "string" || !entry.signature.trim()) return;
      const prefix = `${REPO}/releases/download/v${manifest.version}/`;
      if (!entry.url.startsWith(prefix)) return;
      const name = decodeURIComponent(entry.url.slice(prefix.length));
      const extension = { appimage: ".AppImage", deb: ".deb", rpm: ".rpm" }[format];
      const debArch = { x86_64: "amd64", aarch64: "arm64" }[arch];
      const architectures = format === "appimage" ? [arch, debArch] : [format === "deb" ? debArch : arch];
      if (!name.startsWith("Carbon") || !name.includes(manifest.version) || !architectures.some(alias => name.includes(alias)) || !name.endsWith(extension) || /[/\\?#]/.test(name)) return;
      const published = (asset: Asset) => asset.state === "uploaded" && asset.size > 0;
      if (!assets.some(asset => published(asset) && asset.name === name && asset.browser_download_url === entry.url)) return;
      const signature = assets.find(asset => published(asset) && asset.name === `${name}.sig` && asset.browser_download_url === `${entry.url}.sig`);
      if (!signature) return;
      // GitHub redirects asset downloads; fetch follows only this already constrained URL.
      const signed = await request(signature.browser_download_url, { next: { revalidate: 60 }, signal: AbortSignal.timeout(5000) });
      if (!signed.ok || (await signed.text()).trim() !== entry.signature.trim()) return;
      (available[arch] ??= {})[format] = entry.url;
    })));
    return available;
  } catch {
    return {};
  }
}
