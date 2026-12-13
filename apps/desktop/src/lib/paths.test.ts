import { describe, expect, it } from "vitest";
import { isAbsolutePath, pathBasename, relativePath, stripVerbatim } from "./paths";
import { displayPath, qualify, readablePath } from "./transport";

describe("machine paths", () => {
  it.each([String.raw`C:\work\été.ts`, "D:/work/été.ts", String.raw`\\nas\share\été.ts`, "/work/été.ts"])
    ("reads paths from either machine: %s", (path) => {
      expect(isAbsolutePath(path)).toBe(true);
      expect(pathBasename(path)).toBe("été.ts");
    });

  it("reads the basename of a remote Windows key", () => {
    const path = String.raw`C:\work\été.ts`;
    expect(pathBasename(`carbon-windows://pc/${encodeURIComponent(path)}`)).toBe("été.ts");
    expect(isAbsolutePath("C:relative.ts")).toBe(false);
    expect(isAbsolutePath("https://example.com/file.ts")).toBe(false);
  });

  it("compares Windows folder boundaries and case without merging machines", () => {
    expect(relativePath(String.raw`c:\Work\src\a.ts`, "C:/work")).toBe("src/a.ts");
    expect(relativePath(String.raw`C:\work2\a.ts`, String.raw`C:\work`)).toBeNull();
    expect(relativePath(String.raw`\\nas\share\src\a.ts`, String.raw`\\NAS\share`)).toBe("src/a.ts");
    const cwd = `carbon-windows://win/${encodeURIComponent(String.raw`C:\work`)}`;
    const child = `carbon-windows://win/${encodeURIComponent(String.raw`C:\work\src\a.ts`)}`;
    expect(relativePath(child, cwd)).toBe("src/a.ts");
    expect(relativePath(child.replace("//win/", "//other/"), cwd)).toBeNull();
    expect(relativePath("/Work/a.ts", "/work")).toBeNull();
  });

  it("keeps tree keys relative when Files appends a row to a drive or share root", () => {
    for (const root of ["C:\\", "\\\\nas\\share\\"]) {
      const remote = `carbon-windows://win/${encodeURIComponent(root)}`;
      for (const cwd of [root, remote]) {
        expect(relativePath(`${cwd}/src/100% #1.ts`, cwd)).toBe("src/100% #1.ts");
      }
    }
  });
});

describe("verbatim prefix", () => {
  it("reads Windows' \\\\?\\ prefix away and leaves every other path alone", () => {
    expect(stripVerbatim("\\\\?\\C:\\Users\\Mengde\\carbon\\ade")).toBe("C:\\Users\\Mengde\\carbon\\ade");
    expect(stripVerbatim("\\\\?\\UNC\\host\\share\\ade")).toBe("\\\\host\\share\\ade");
    for (const path of ["C:\\ade", "\\\\host\\share", "/Users/me/ade", "\\\\?\\Volume{x}\\ade"]) {
      expect(stripVerbatim(path)).toBe(path);
    }
    const key = qualify("\\\\?\\C:\\Users\\Mengde\\ade", "niisan");
    expect(readablePath(key)).toBe("C:\\Users\\Mengde\\ade");
    // What goes back to the server keeps the spelling it sent.
    expect(displayPath(key)).toBe("\\\\?\\C:\\Users\\Mengde\\ade");
  });
});
