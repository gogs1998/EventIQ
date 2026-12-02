import { describe, expect, it } from "vitest";
import { webUrl } from "@/lib/web-url";

/** A sponsor's link goes into an href on every public programme. */
describe("webUrl", () => {
  it("takes a web address, with or without its scheme", () => {
    expect(webUrl("https://mouthguards.pro")).toBe("https://mouthguards.pro/");
    expect(webUrl("http://example.com/shop?x=1")).toBe("http://example.com/shop?x=1");
    expect(webUrl("  mouthguards.pro  ")).toBe("https://mouthguards.pro/");
    expect(webUrl("www.example.co.uk/path")).toBe("https://www.example.co.uk/path");
  });

  it("refuses every scheme that is not the web", () => {
    for (const bad of [
      "javascript:alert(document.cookie)",
      "JavaScript:alert(1)",
      " javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "mailto:someone@example.com",
      "ftp://example.com",
    ]) {
      expect(webUrl(bad), bad).toBeNull();
    }
  });

  it("refuses what is not an address at all, and one carrying a login", () => {
    expect(webUrl("")).toBeNull();
    expect(webUrl(null)).toBeNull();
    expect(webUrl("not a website")).toBeNull();
    expect(webUrl("localhost")).toBeNull();
    expect(webUrl("https://user:pass@example.com")).toBeNull();
  });
});
