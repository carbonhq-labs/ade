import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { iconButtonsUsingTitle } from "@/lib/iconButtonTitle";

const srcDir = fileURLToPath(new URL("../", import.meta.url));

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...tsxFiles(path));
    else if (name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

describe("icon buttons", () => {
  it("still sees a title after an apostrophe in JSX text", () => {
    const source = [
      "const a = <>",
      "<p>Don't forget</p>",
      '<Button size="icon" // it\'s the refresh action',
      '  title="Refresh" />',
      '<Button size="icon-sm" title="Later" />',
      "</>;",
    ].join("\n");
    expect(iconButtonsUsingTitle(source).map((hit) => hit.line)).toEqual([3, 5]);
  });

  it("does not read a URL in JSX text as a comment", () => {
    const source = 'const a = <><p>https://carbonhq.com</p><Button size="icon" title="Refresh" /></>;';
    expect(iconButtonsUsingTitle(source)).toHaveLength(1);
  });

  it("ignores buttons inside real comments", () => {
    const source = [
      "const a = (",
      "  <>",
      '    {/* <Button size="icon" title="Block" /> */}',
      '    {// <Button size="icon" title="Line" />',
      "    }",
      '    <Button size="icon" aria-label="Kept" />',
      "  </>",
      ");",
      '// const b = <Button size="icon" title="Gone" />;',
      '/* const c = <Button size="icon" title="Gone" />; */',
    ].join("\n");
    expect(iconButtonsUsingTitle(source)).toEqual([]);
  });

  it("matches only icon sizes on Button itself", () => {
    const source = [
      "const a = <>",
      '<Button size="sm" title="Text" />',
      '<IconButton size="icon" title="Other" />',
      '<Button size={"icon-xs"} title="Braced" />',
      '<Button title="Café ☕" size="icon" />',
      "</>;",
    ].join("\n");
    expect(iconButtonsUsingTitle(source).map((hit) => hit.line)).toEqual([4, 5]);
  });

  it("fails loudly on a file it cannot parse", () => {
    expect(() => iconButtonsUsingTitle("const a = <p>", "broken.tsx")).toThrow(/broken\.tsx/);
  });

  it("names the control on aria-label and puts hover text in Tooltip", () => {
    const hits = tsxFiles(srcDir).flatMap((path) =>
      iconButtonsUsingTitle(readFileSync(path, "utf8"), path).map(
        (hit) => `${path.slice(srcDir.length)}:${hit.line}`,
      ),
    );
    expect(
      hits,
      "Put the name on aria-label and the hover text in Tooltip. title is only for text the layout truncates. See DESIGN.md.",
    ).toEqual([]);
  });
});
