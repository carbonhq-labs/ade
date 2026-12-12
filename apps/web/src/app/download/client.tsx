"use client";

import { useEffect, useState } from "react";
import { AppleGlyph } from "@/components/AppleGlyph";
import { RELEASE_REPO } from "@/lib/links";
import { LINUX_ARCHES, LINUX_BETA, LINUX_FORMATS, type LinuxDownloads } from "@/lib/linux-download";

type Platform = "macos" | "linux" | "windows";

const ARCH_LABEL = { x86_64: "Intel / AMD · x86_64", aarch64: "ARM64 · aarch64" } as const;
const FORMAT_LABEL = { appimage: "AppImage", deb: ".deb", rpm: ".rpm" } as const;
const WINDOWS_BETA = `${RELEASE_REPO}/releases/download/windows-v0.33.7-beta.1`;

const primary =
  "inline-flex h-10 items-center justify-center gap-2 self-start rounded-[6px] bg-white px-4 text-[14px] leading-5 font-medium text-[#0B0B0F] shadow-[inset_0_-1px_0_#4D4C4C,0_1px_2px_#00000040] transition-opacity hover:opacity-90 light:bg-[#0A0A0A] light:text-white light:shadow-[inset_0_-1px_0_#000,0_1px_2px_#00000040] [&>svg]:-mt-0.5";
const secondary =
  "inline-flex h-8 items-center rounded-[6px] px-3 text-[13px] leading-5 font-medium text-white shadow-[inset_0_0_0_1px_#FFFFFF33] transition-colors hover:bg-white/10 light:text-[#0A0A0A] light:shadow-[inset_0_0_0_1px_#0000001F] light:hover:bg-black/5";

/// Three platforms side by side, the reader's own marked. Architecture stays an explicit
/// choice: browser user agents often hide ARM hardware.
export function PlatformDownloads({ macos, macosBeta, linux }: { macos: string; macosBeta: boolean; linux: LinuxDownloads }) {
  const linuxBeta = Object.keys(linux).length === 0;
  const packages = linuxBeta ? LINUX_BETA : linux;
  const [platform, setPlatform] = useState<Platform | null>(null);
  useEffect(() => {
    const agent = navigator.userAgent;
    if (/Windows/i.test(agent)) setPlatform("windows");
    else if (/Linux/i.test(agent) && !/Android/i.test(agent)) setPlatform("linux");
    else if (/Macintosh|MacIntel/i.test(agent)) setPlatform("macos");
  }, []);

  return (
    <div className="mt-10 font-sans">
      <div className="grid divide-y divide-white/20 border-y border-white/20 bg-white/[0.04] md:grid-cols-3 md:divide-x md:divide-y-0 md:border-x light:divide-black/10 light:border-black/10 light:bg-white">
        <Column name="macOS" beta={macosBeta} mine={platform === "macos"} note="Apple silicon and Intel">
          <a href={macos} className={primary}>
            <AppleGlyph className="size-4" />
            Download for macOS
          </a>
        </Column>

        <Column name="Linux" beta={linuxBeta} mine={platform === "linux"} note="Signed packages">
          <div className="flex flex-col gap-4">
            {LINUX_ARCHES.map((arch) => {
              const formats = LINUX_FORMATS.filter((format) => packages[arch]?.[format]);
              return (
                <div key={arch} className="flex flex-col gap-2">
                  <p className="text-[13px] leading-5 text-white/60 light:text-black/55">{ARCH_LABEL[arch]}</p>
                  {formats.length ? (
                    <div className="flex flex-wrap gap-2">
                      {formats.map((format) => (
                        <a
                          key={format}
                          href={linuxBeta ? LINUX_BETA[arch][format] : `/download/linux/${arch}?format=${format}`}
                          aria-label={`Download ${FORMAT_LABEL[format]} for ${ARCH_LABEL[arch]}`}
                          className={secondary}
                        >
                          {FORMAT_LABEL[format]}
                        </a>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[13px] leading-5 text-white/40 light:text-black/40">No signed build yet.</p>
                  )}
                </div>
              );
            })}
          </div>
        </Column>

        <Column name="Windows" beta mine={platform === "windows"} note="Windows 11 x64 · Unsigned installer">
          <div className="flex flex-col items-start gap-3">
            <a href={`${WINDOWS_BETA}/SHA256SUMS`} className="text-[13px] leading-5 text-white/70 underline underline-offset-4 light:text-black/60">
              SHA-256 checksum
            </a>
            <a href={`${WINDOWS_BETA}/Carbon_0.33.7_x64-setup.exe`} className={primary}>
              <svg className="size-4" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M0 0h7.5v7.5H0zM8.5 0H16v7.5H8.5zM0 8.5h7.5V16H0zM8.5 8.5H16V16H8.5z" />
              </svg>
              Download for Windows
            </a>
          </div>
        </Column>
      </div>

      <p className="mt-6 text-[14px] leading-5 text-white/60 light:text-black/55">
        Need a hand?{" "}
        <a
          href="/docs/get-started/install"
          className="text-white underline decoration-white/30 underline-offset-4 light:text-[#0A0A0A] light:decoration-black/30"
        >
          Installation instructions
        </a>
      </p>
    </div>
  );
}

/// One platform: its name, a line on what it covers, and the downloads at the foot.
function Column({ name, note, mine, beta, children }: { name: string; note: string; mine: boolean; beta?: boolean; children: React.ReactNode }) {
  return (
    <section className="flex min-h-[220px] min-w-0 flex-col justify-between gap-8 p-6">
      <div className="flex flex-col gap-1.5">
        <p className="flex items-center gap-2 font-mono text-[11px] leading-[14px] tracking-[0.06em] text-white/60 uppercase light:text-black/50">
          {mine ? "Your platform" : "Desktop"}
        </p>
        <h2 className="flex items-center gap-2 text-[20px] leading-[26px] tracking-[-0.02em] text-white light:text-[#0A0A0A]">
          {name}
          {beta && <span className="rounded border border-current/20 px-1.5 text-[11px] leading-4 tracking-normal text-white/70 light:text-black/60">Beta</span>}
        </h2>
        <p className="text-[14px] leading-5 text-white/60 light:text-black/55">{note}</p>
      </div>
      {children}
    </section>
  );
}
