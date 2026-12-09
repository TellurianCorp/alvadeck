import { describe, expect, it } from "vitest";
import en from "../i18n/locales/en.json";
import pt from "../i18n/locales/pt.json";
import { resolveLocale, translate } from "../i18n";
import { AlvaDeckError, unwrapRpc } from "../api/errors";
import { gameCompanionCache } from "../cache/gameCompanionCache";
import { isCacheFresh, socialCache } from "../cache/socialCache";
import {
  BRANDED_QR_ICON_FRACTION,
  BRANDED_QR_MARGIN,
  buildBrandedQrModel,
  buildGamerCardUrl,
} from "../components/BrandedQR";
import { formatNotification, looksLikeI18nKey } from "./notifications";
import {
  extractAllImageUrls,
  extractFirstImageUrl,
  extractSteamStoreLinks,
  formatPlaytime,
  stripHtml,
  truncateText,
} from "./text";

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

  it("extracts the first and all HTTPS image URLs from post HTML", () => {
    expect(
      extractFirstImageUrl('<p>Hello</p><p><img src="https://cdn.alvanista.com/a.webp" alt="" /></p>'),
    ).toBe("https://cdn.alvanista.com/a.webp");
    expect(extractFirstImageUrl('<img src="http://insecure.example/a.png">')).toBeNull();
    expect(
      extractAllImageUrls(
        '<img src="https://cdn.alvanista.com/1.webp"><img src="https://cdn.alvanista.com/2.webp"><img src="https://cdn.alvanista.com/1.webp"><img src="http://bad.example/3.png">',
      ),
    ).toEqual(["https://cdn.alvanista.com/1.webp", "https://cdn.alvanista.com/2.webp"]);
  });

  it("formats playtime without inventing zero values", () => {
    expect(formatPlaytime(0, 0)).toBeNull();
    expect(formatPlaytime(undefined, undefined)).toBeNull();
    expect(formatPlaytime(2, 15)).toBe("2h 15m");
    expect(formatPlaytime(0, 45)).toBe("45m");
    expect(formatPlaytime(10, 0)).toBe("10h");
  });

  it("extracts and normalizes Steam Store links from HTML and bare URLs", () => {
    const html = `
      <p>Olha esse jogo: <a href="https://store.steampowered.com/app/2379780/Balatro/">Balatro</a></p>
      <p>E também https://s.team/a/1145360 e https://store.steampowered.com/app/1145360/Hades_II/!</p>
      <p>https://steamcommunity.com/app/413150 e https://store.steampowered.com/bundle/1234/Mega_Pack/</p>
    `;
    const links = extractSteamStoreLinks(html);
    expect(links).toEqual([
      {
        kind: "app",
        id: "2379780",
        appId: 2379780,
        label: "Balatro",
        storeUrl: "https://store.steampowered.com/app/2379780/",
      },
      {
        kind: "app",
        id: "1145360",
        appId: 1145360,
        label: "Hades II",
        storeUrl: "https://store.steampowered.com/app/1145360/",
      },
      {
        kind: "app",
        id: "413150",
        appId: 413150,
        label: "Steam App 413150",
        storeUrl: "https://store.steampowered.com/app/413150/",
      },
      {
        kind: "bundle",
        id: "1234",
        label: "Mega Pack",
        storeUrl: "https://store.steampowered.com/bundle/1234/",
      },
    ]);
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

    socialCache.setFeed([{ id: "p1", liked: false, likes_count: 2 }], "following", 1000);
    socialCache.setFeed([{ id: "p2", liked: false, likes_count: 9 }], "discover", 1000);
    expect(socialCache.getFeed("following")?.items[0].id).toBe("p1");
    expect(socialCache.getFeed("discover")?.items[0].id).toBe("p2");
    expect(isCacheFresh(socialCache.getFeed("following")?.updatedAt, 60_000, 30_000)).toBe(true);
    expect(isCacheFresh(socialCache.getFeed("following")?.updatedAt, 60_000, 100_000)).toBe(false);

    socialCache.updateFeedPost("p1", (p) => ({ ...p, liked: true, likes_count: 3 }));
    expect(socialCache.getFeed("following")?.items[0]).toMatchObject({ liked: true, likes_count: 3 });

    socialCache.clear();
    expect(socialCache.getFeed("following")).toBeNull();
    expect(socialCache.getFeed("discover")).toBeNull();

    gameCompanionCache.invalidate();
    expect(gameCompanionCache.get("g1")).toBeNull();
    gameCompanionCache.set(
      "g1",
      {
        game_id: "g1",
        tips: [],
        guides: [],
        reviews: [],
        gamelog_summary: null,
        gamelog_items: [],
        feed: [],
      },
      1000,
    );
    expect(gameCompanionCache.isFresh(gameCompanionCache.get("g1"), 60_000)).toBe(true);
    expect(gameCompanionCache.isFresh(gameCompanionCache.get("g1"), 500_000)).toBe(false);
    gameCompanionCache.invalidate("g1");
    expect(gameCompanionCache.get("g1")).toBeNull();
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

describe("BrandedQR GamerCard (spec D11)", () => {
  it("builds canonical percent-encoded GamerCard URLs and fallback", () => {
    expect(buildGamerCardUrl("Toy")).toBe("https://www.alvanista.com/u/Toy");
    expect(buildGamerCardUrl("João Silva")).toBe("https://www.alvanista.com/u/Jo%C3%A3o%20Silva");
    expect(buildGamerCardUrl("", "uid_42")).toBe("alvanista://uid_42");
  });

  it("keeps icon under 22% of symbol, uses 4-module quiet zone, and excavates center", () => {
    const model = buildBrandedQrModel(buildGamerCardUrl("Toy"));
    expect(model.total).toBe(model.symbolSize + BRANDED_QR_MARGIN * 2);
    expect(BRANDED_QR_MARGIN).toBe(4);
    expect(BRANDED_QR_ICON_FRACTION).toBeLessThan(0.22);
    expect(model.iconSize / model.symbolSize).toBeLessThanOrEqual(0.22);
    expect(model.pathD.length).toBeGreaterThan(100);
    // Center module cell must be excavated (never drawn at exact center coordinate)
    const centerCoord = Math.floor(model.total / 2);
    expect(model.pathD).not.toContain(`M${centerCoord} ${centerCoord}h`);
  });
});

describe("notification formatting", () => {
  const tPt = (key: string, params?: Record<string, string | number>) => translate("pt", key, params);
  const tEn = (key: string, params?: Record<string, string | number>) => translate("en", key, params);

  it("never leaks raw dotted i18n keys like notification.social.reply.title", () => {
    expect(looksLikeI18nKey("notification.social.reply.title")).toBe(true);
    expect(looksLikeI18nKey("notificacao.social.reply.title")).toBe(true);
    expect(looksLikeI18nKey("Nova resposta no post")).toBe(false);

    const formattedPt = formatNotification(
      {
        id: "n1",
        type: "social.reply",
        title: "notification.social.reply.title",
        body: "<p>Concordo totalmente!</p>",
        actor_username: "Thiones",
        is_read: false,
        created_at: "2026-12-08T00:00:00Z",
      },
      tPt,
      "pt",
    );
    expect(formattedPt.headline).toBe("@Thiones respondeu ao seu comentário");
    expect(formattedPt.preview).toBe("Concordo totalmente!");

    const formattedEn = formatNotification(
      {
        id: "n2",
        type: "unknown.future_event",
        title: "notification.unknown.future_event.title",
        body: "Some detail",
        actor_username: "Alice",
        is_read: true,
        created_at: "2026-12-08T00:00:00Z",
      },
      tEn,
      "en",
    );
    expect(formattedEn.headline).toBe("@Alice sent you a notification");
    expect(formattedEn.preview).toBe("Some detail");
  });

  it("formats badge and comment reaction notifications with payload data", () => {
    const badge = formatNotification(
      {
        id: "n3",
        type: "sync.achievement_unlocked",
        title: "notification.sync.achievement_unlocked.title",
        body: "Fallback",
        data: { names: { pt: "Veterano do Deck", en: "Deck Veteran" } },
        is_read: false,
        created_at: "2026-12-08T00:00:00Z",
      },
      tPt,
      "pt",
    );
    expect(badge.headline).toBe("Insígnia desbloqueada: Veterano do Deck");

    const reaction = formatNotification(
      {
        id: "n4",
        type: "social.comment_reaction",
        title: "notification.social.comment_reaction.title",
        body: "Boa dica!",
        actor_username: "Bob",
        data: { emoji: "🔥" },
        is_read: false,
        created_at: "2026-12-08T00:00:00Z",
      },
      tPt,
      "pt",
    );
    expect(reaction.headline).toBe("@Bob reagiu 🔥 ao seu comentário");
    expect(reaction.preview).toBe("Boa dica!");
  });
});
