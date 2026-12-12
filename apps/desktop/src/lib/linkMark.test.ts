import { describe, expect, it } from "vitest";
import { siFigma, siGithub, siLinear, siVercel } from "simple-icons";

import { brandOf, linkMark, safeLinkUrl } from "./linkMark";

describe("safeLinkUrl", () => {
  it("passes http and https", () => {
    expect(safeLinkUrl("https://example.com/a?b=1")?.href).toBe("https://example.com/a?b=1");
    expect(safeLinkUrl("http://localhost:3000")?.href).toBe("http://localhost:3000/");
  });

  it("refuses every other scheme, however it is cased or padded", () => {
    for (const href of ["javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)",
      "data:text/html,<script>alert(1)</script>", "file:///etc/passwd", "vbscript:x", "carbon://x"]) {
      expect(safeLinkUrl(href), href).toBeNull();
    }
  });

  it("refuses what is no URL at all", () => {
    expect(safeLinkUrl(undefined)).toBeNull();
    expect(safeLinkUrl("")).toBeNull();
    expect(safeLinkUrl("/relative/path")).toBeNull();
    expect(safeLinkUrl("not a url")).toBeNull();
  });
});

describe("brandOf", () => {
  it("knows a service by its host and its subdomains", () => {
    expect(brandOf("github.com")).toBe(siGithub);
    expect(brandOf("gist.github.com")).toBe(siGithub);
    expect(brandOf("linear.app")).toBe(siLinear);
    expect(brandOf("www.figma.com")).toBe(siFigma);
    expect(brandOf("carbon-git-main.vercel.app")).toBe(siVercel);
    expect(brandOf("GitHub.com.")).toBe(siGithub);
  });

  it("never matches a host that only ends in the same letters", () => {
    expect(brandOf("notgithub.com")).toBeNull();
    expect(brandOf("github.com.evil.example")).toBeNull();
    expect(brandOf("example.com")).toBeNull();
  });
});

describe("linkMark", () => {
  it("draws a known service's mark", () => {
    expect(linkMark("https://github.com/matthieu-pm/carbonhq/pull/1")).toEqual({ kind: "brand", icon: siGithub });
    expect(linkMark("https://linear.app/carbon/issue/CBN-1")).toEqual({ kind: "brand", icon: siLinear });
  });

  it("asks any other site for its own favicon", () => {
    expect(linkMark("https://example.com/some/page?x=1#y")).toEqual({ kind: "favicon", src: "https://example.com/favicon.ico" });
    expect(linkMark("http://localhost:5173/a")).toEqual({ kind: "favicon", src: "http://localhost:5173/favicon.ico" });
  });

  it("falls back to a plain link glyph for anything it cannot open", () => {
    expect(linkMark("javascript:alert(1)")).toEqual({ kind: "generic" });
    expect(linkMark(undefined)).toEqual({ kind: "generic" });
  });
});
