import type { Metadata } from "next";

import { MarketingFooter } from "@/components/home/MarketingFooter";
import { MarketingNav } from "@/components/home/MarketingNav";
import { MACOS_BETA, macosDownload } from "@/lib/download";
import { linuxDownloads } from "@/lib/linux-download";

import { PlatformDownloads } from "./client";

export const metadata: Metadata = {
  title: "Download - Carbon",
  description: "Choose a Carbon desktop download for your platform.",
};

export default async function Download() {
  const [url, linux] = await Promise.all([macosDownload(), linuxDownloads()]);

  return (
    <div
      data-home
      className="min-h-screen overflow-x-clip bg-black font-sans text-white antialiased light:bg-[#F4F4F2] light:text-[#0A0A0A]"
    >
      <MarketingNav />
      <header className="px-5 pb-[120px] sm:px-8">
        <div className="mx-auto w-full max-w-[960px]">
          <div data-page-part="intro">
            <h1 className="pt-16 font-sans text-[28px] leading-[32px] font-normal tracking-[-0.03em] text-balance sm:pt-[101px] sm:text-[36px] sm:leading-[40px]">
              Download Carbon.
            </h1>
            <p className="mt-3 text-[16px] leading-6 text-white/60 light:text-black/55">
              Free and open source. Pick your platform.
            </p>
            <PlatformDownloads macos={url} macosBeta={url === MACOS_BETA} linux={linux} />
          </div>
        </div>
      </header>
      <MarketingFooter />
    </div>
  );
}
