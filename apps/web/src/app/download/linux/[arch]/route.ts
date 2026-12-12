import { LINUX_ARCHES, LINUX_FORMATS, linuxDownloads, type LinuxArch, type LinuxFormat } from "@/lib/linux-download";

/// Recheck availability so stale pages cannot redirect to an unpublished installer.
export async function GET(request: Request, { params }: { params: Promise<{ arch: string }> }) {
  const { arch } = await params;
  const headers = { "Cache-Control": "no-store" };
  if (!LINUX_ARCHES.includes(arch as LinuxArch)) return new Response("Unknown Linux architecture.", { status: 404, headers });
  const format = new URL(request.url).searchParams.get("format") ?? "appimage";
  if (!LINUX_FORMATS.includes(format as LinuxFormat)) return new Response("Unknown Linux package format.", { status: 404, headers });
  const url = (await linuxDownloads())[arch as LinuxArch]?.[format as LinuxFormat];
  if (!url) return new Response("No signed Linux release is available for this architecture. Check /download for available platforms.", { status: 503, headers });
  return new Response(null, { status: 307, headers: { ...headers, Location: url } });
}
