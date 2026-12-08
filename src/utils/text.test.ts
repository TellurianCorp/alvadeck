import { describe, expect, it } from "vitest";
import en from "../i18n/locales/en.json";
import pt from "../i18n/locales/pt.json";
import { resolveLocale, translate } from "../i18n";
import { AlvaDeckError, unwrapRpc } from "../api/errors";
import { isCacheFresh, socialCache } from "../cache/socialCache";
import { extractFirstImageUrl, formatPlaytime, stripHtml, truncateText } from "./text";

describe("text utilities", () => {
  it("strips HTML and decodes basic entities", () => {
    expect(stripHtml("<p>Hello <b>Deck</b> &amp; Gamers!</p><p>Line 2</p>")).toBe(
      "Hello Deck & Gamers!\nLine 2",
    );
  });

  it("truncates long strings with ellipsis", () => {
    expect(truncateText("short", 20)).toBe("short");
    expect(truncateText("abcdefghij", 6)).toBe("abcde…");
  });

  it("extracts the first HTTPS image URL from post HTML", () => {
    expect(
      extractFirstImageUrl('<p>Hello</p><p><img src="https://cdn.alvanista.com/a.webp" alt="" /></p>'),
    ).toBe("https://cdn.alvanista.com/a.webp");
    expect(extractFirstImageUrl('<img src="http://insecure.example/a.png">')).toBeNull();
  });

  it("formats playtime without inventing zero values", () => {
    expect(formatPlaytime(0, 0)).toBeNull();
    expect(formatPlaytime(undefined, undefined)).toBeNull();
    expect(formatPlaytime(2, 15)).toBe("2h 15m");
    expect(formatPlaytime(0, 45)).toBe("45m");
    expect(formatPlaytime(10, 0)).toBe("10h");
  });
});

describe("i18n parity (pt & en)", () => {
  it("keeps identical translation keys across pt and en", () => {
    const enKeys = Object.keys(en).sort();
    expect(Object.keys(pt).sort()).toEqual(enKeys);
  });

  it("interpolates placeholders and resolves pt/en locales", () => {
    expect(resolveLocale("auto", "pt-BR")).toBe("pt");
    expect(resolveLocale("auto", "brazilian")).toBe("pt");
    expect(resolveLocale("auto", "en-US")).toBe("en");
    expect(resolveLocale("auto", "fr-FR")).toBe("en");
    expect(translate("pt", "now.matched", { title: "Hades" })).toBe("Vinculado no Alvanista: Hades");
    expect(translate("en", "social.readMore")).toBe("Read more");
    expect(translate("pt", "social.readMore")).toBe("Ler mais");
  });
});

describe("social cache", () => {
  it("caches feed posts, checks freshness, updates likes in place, and clears on logout", () => {
    socialCache.clear();
    expect(socialCache.getFeed()).toBeNull();

    socialCache.setFeed([{ id: "p1", liked: false, likes_count: 2 }], 1000);
    expect(isCacheFresh(socialCache.getFeed()?.updatedAt, 60_000, 30_000)).toBe(true);
    expect(isCacheFresh(socialCache.getFeed()?.updatedAt, 60_000, 100_000)).toBe(false);

    socialCache.updateFeedPost("p1", (p) => ({ ...p, liked: true, likes_count: 3 }));
    expect(socialCache.getFeed()?.items[0]).toMatchObject({ liked: true, likes_count: 3 });

    socialCache.clear();
    expect(socialCache.getFeed()).toBeNull();
  });
});

describe("RPC unwrapping", () => {
  it("returns data on ok response and throws AlvaDeckError on failure", () => {
    expect(unwrapRpc({ ok: true, data: { count: 3 } })).toEqual({ count: 3 });
    expect(() =>
      unwrapRpc({ ok: false, status: 401, code: "not_authenticated", error: "Sign in required" }),
    ).toThrow(AlvaDeckError);
  });
});
