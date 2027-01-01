import { describe, expect, it } from "bun:test";
import { sanitizeIngestPayload } from "../../src/DuckBug/sanitizeIngestPayload";

const clean = (url: string, extra?: string[]) =>
  sanitizeIngestPayload({ url }, extra).url;

describe("URL masking", () => {
  it("masks sensitive query parameters and keeps the rest", () => {
    expect(clean("https://a.test/p?x=1&token=abc&y=2#part")).toBe(
      "https://a.test/p?x=1&token=***&y=2#part",
    );
    expect(clean("/p?API%5Fkey=abc&page=2")).toBe("/p?API%5Fkey=***&page=2");
    expect(clean("/p?invite=abc", ["invite"])).toBe("/p?invite=***");
  });

  it("removes the user name and password", () => {
    expect(clean("https://user:p@ss@a.test/p")).toBe("https://a.test/p");
    expect(clean("//user@a.test/p")).toBe("//a.test/p");
  });

  it("leaves other URLs as they were", () => {
    for (const url of [
      "https://a.test/@user?mail=a@b.test",
      "https://a.test/p?broken=%E0%A4%A",
      "/p?token",
      "mailto:a@b.test",
      "",
    ]) {
      expect(clean(url)).toBe(url);
    }
  });

  it("covers breadcrumbs and the referer header", () => {
    const event = sanitizeIngestPayload({
      headers: { Referer: "https://a.test/?token=abc" },
      breadcrumbs: [
        { category: "navigation", data: { from: "/?token=abc", to: "/next" } },
      ],
    });
    expect(JSON.stringify(event)).not.toContain("abc");
    expect(event.breadcrumbs[0]?.data.to).toBe("/next");
  });
});
