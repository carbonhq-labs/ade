import { ArrowDownToLine, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { FontCodeBlock } from "./FontCodeBlock";
import s from "./FontInstallation.module.css";

const PACKAGE_FILE = "carbonfamily-1.0.0.tgz";
const NEXT_IMPORT = 'import "carbonfamily/style.css";';
const CSS_USAGE = `body {
  font-family: "Carbon Sans Variable", sans-serif;
}`;
const SELF_HOST_CSS = `@font-face {
  font-family: "Carbon Sans Variable";
  src: url("/fonts/CarbonSansVariable.woff2") format("woff2");
  font-weight: 100 900;
  font-style: normal;
  font-display: swap;
}`;

function InstallItem({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details open={open} className={s.item}>
      <summary>
        {title}
        <ChevronDown aria-hidden="true" />
      </summary>
      <div className={s.answer}>{children}</div>
    </details>
  );
}

export function FontInstallation({
  assetDirectory,
  zip,
  cjkZip,
}: {
  assetDirectory: string;
  zip: string;
  cjkZip: string;
}) {
  const tarball = `${assetDirectory}/${PACKAGE_FILE}`;

  return (
    <section id="install" aria-labelledby="install-title" className={s.section}>
      <div className={s.layout}>
        <div className={s.intro}>
          <h2 id="install-title">How to install</h2>
          <a className={s.download} href={zip} download>
            <ArrowDownToLine aria-hidden="true" />
            Download font ZIP
          </a>
        </div>
        <div>
          <InstallItem title="Install with npm" open>
            <p>Install the web font and its stylesheet in your project.</p>
            <FontCodeBlock label="npm install command" code="npm i carbonfamily" />
            <p><a href={tarball} download>Download the npm package archive</a></p>
            <h3>Use with Next.js</h3>
            <p>Import the stylesheet in <code>app/layout.tsx</code>.</p>
            <FontCodeBlock label="Next.js import" code={NEXT_IMPORT} />
            <p>Set the font family in your global CSS.</p>
            <FontCodeBlock label="font family CSS" code={CSS_USAGE} />
          </InstallItem>
          <InstallItem title="Self-host on the web">
            <p>
              Download the ZIP and copy <code>CarbonSansVariable.woff2</code> to the directory
              your site serves at <code>/fonts/</code>. Add this to your stylesheet.
            </p>
            <FontCodeBlock label="self-hosted CSS" code={`${SELF_HOST_CSS}\n\n${CSS_USAGE}`} />
          </InstallItem>
          <InstallItem title="Install on your computer">
            <p>
              Extract the ZIP, open <code>CarbonSansVariable.ttf</code> in your system’s font
              installer, and install it. In your app, look for <strong>Carbon Sans Variable</strong>.
            </p>
            <p>
              For Japanese and Chinese, <a href={cjkZip} download>download the CJK ZIP</a> (25 MB) and
              install <strong>Carbon Sans JP</strong>, <strong>SC</strong> or <strong>TC</strong> the
              same way.
            </p>
          </InstallItem>
        </div>
      </div>
    </section>
  );
}
