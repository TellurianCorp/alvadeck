import type { NotificationItem, ResolvedLocale } from "../types";
import { stripHtml } from "./text";

export interface FormattedNotification {
  headline: string;
  preview: string;
}

const DOTTED_I18N_KEY_RE = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+){2,}$/i;

export function looksLikeI18nKey(value: string | undefined | null): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  return DOTTED_I18N_KEY_RE.test(trimmed);
}

function strField(obj: Record<string, unknown> | null | undefined, key: string): string {
  if (!obj) return "";
  const val = obj[key];
  return typeof val === "string" ? val.trim() : "";
}

function numField(obj: Record<string, unknown> | null | undefined, key: string): number {
  if (!obj) return 0;
  const val = obj[key];
  return typeof val === "number" && Number.isFinite(val) ? Math.floor(val) : 0;
}

function localizedMapValue(
  obj: Record<string, unknown> | null | undefined,
  key: string,
  locale: ResolvedLocale,
): string {
  if (!obj) return "";
  const raw = obj[key];
  if (!raw || typeof raw !== "object") return "";
  const map = raw as Record<string, unknown>;
  const preferred = map[locale];
  if (typeof preferred === "string" && preferred.trim()) return preferred.trim();
  const fallbackEn = map.en;
  if (typeof fallbackEn === "string" && fallbackEn.trim()) return fallbackEn.trim();
  const fallbackPt = map.pt;
  if (typeof fallbackPt === "string" && fallbackPt.trim()) return fallbackPt.trim();
  return "";
}

const ACTOR_TYPE_KEY: Record<string, string> = {
  "social.like": "notif.type.like",
  like: "notif.type.like",
  "social.boost": "notif.type.boost",
  "social.comment": "notif.type.comment",
  comment: "notif.type.comment",
  "social.reply": "notif.type.reply",
  reply: "notif.type.reply",
  "social.thread_comment": "notif.type.threadComment",
  "social.follow": "notif.type.follow",
  follow: "notif.type.follow",
  "social.mention": "notif.type.mention",
  mention: "notif.type.mention",
  "social.friend_request": "notif.type.friendRequest",
  "social.friend_accepted": "notif.type.friendAccepted",
  "social.community_invitation": "notif.type.communityInvite",
  "coop.party_invite": "notif.type.coopPartyInvite",
  "coop.party_joined": "notif.type.coopPartyJoined",
  "coop.party_request": "notif.type.coopPartyRequest",
  "coop.help_offer": "notif.type.coopHelpOffer",
  "collection.loan_request": "notif.type.loanRequest",
};

const STANDALONE_TYPE_KEY: Record<string, string> = {
  "social.review_helpful_milestone": "notif.type.reviewHelpful",
  "social.post_featured": "notif.type.postFeatured",
  "promotions.wishlist_match": "notif.type.promotionMatch",
  "demos.wishlist_available": "notif.type.demoAvailable",
  "marketplace.price_match": "notif.type.priceMatch",
  "marketplace.availability": "notif.type.availability",
  "subscriptions.catalog_exit": "notif.type.catalogExit",
  "subscriptions.catalog_leaving": "notif.type.catalogLeaving",
  "submissions.game_approved": "notif.type.submissionApproved",
  "submissions.game_rejected": "notif.type.submissionRejected",
  "system.post_approved": "notif.type.postApproved",
  "system.post_rejected": "notif.type.postRejected",
  "system.announcement": "notif.type.announcement",
  "referral.invitee_active": "notif.type.referralActive",
  "live.ended": "notif.type.liveEnded",
};

/**
 * Formats an Alvanista notification cleanly for Steam Deck UI without ever
 * exposing raw backend i18n keys (such as "notification.social.reply.title").
 */
export function formatNotification(
  notif: NotificationItem,
  t: (key: string, params?: Record<string, string | number>) => string,
  locale: ResolvedLocale = "pt",
): FormattedNotification {
  const data = notif.data && typeof notif.data === "object" ? notif.data : null;
  const actor = notif.actor_username?.trim() ? `@${notif.actor_username.trim()}` : t("notif.someone");
  const rawBody = stripHtml(notif.body);
  const cleanBody = looksLikeI18nKey(rawBody) ? "" : rawBody;
  const rawTitle = stripHtml(notif.title);
  const cleanTitle = looksLikeI18nKey(rawTitle) ? "" : rawTitle;
  const type = (notif.type || "").trim();

  // Special data-rich notification types
  if (type === "social.comment_reaction") {
    const emoji = strField(data, "emoji");
    const headline = emoji
      ? t("notif.type.commentReactionEmoji", { actor, emoji })
      : t("notif.type.commentReaction", { actor });
    return { headline, preview: cleanBody };
  }

  if (type === "sync.achievement_unlocked") {
    const badgeName = localizedMapValue(data, "names", locale) || cleanBody;
    const badgeDesc = localizedMapValue(data, "descriptions", locale);
    return {
      headline: badgeName
        ? t("notif.type.badgeUnlockedNamed", { name: badgeName })
        : t("notif.type.badgeUnlocked"),
      preview: badgeDesc || (badgeName === cleanBody ? "" : cleanBody),
    };
  }

  if (type === "achievement" || type === "ra.achievement_unlocked") {
    const gameTitle = strField(data, "game_title");
    return {
      headline: gameTitle
        ? t("notif.type.achievementGame", { game: gameTitle })
        : t("notif.type.achievement"),
      preview: cleanBody,
    };
  }

  if (type === "sync.checkin_trophies_linked" || type === "checkin.trophies") {
    const count = numField(data, "count") || 1;
    const gameTitle = strField(data, "game_title");
    return {
      headline: gameTitle
        ? t("notif.type.checkinTrophiesGame", { count, game: gameTitle })
        : t("notif.type.checkinTrophies", { count }),
      preview: strField(data, "first_title") || cleanBody,
    };
  }

  if (type in ACTOR_TYPE_KEY) {
    const community = strField(data, "community_name");
    const headline = t(ACTOR_TYPE_KEY[type], {
      actor,
      community: community || cleanBody,
    });
    return {
      headline,
      preview: type === "social.community_invitation" && !community ? "" : cleanBody,
    };
  }

  if (type in STANDALONE_TYPE_KEY) {
    const game = strField(data, "game_title") || cleanBody;
    const headline = t(STANDALONE_TYPE_KEY[type], { game });
    return {
      headline,
      preview: cleanBody && cleanBody !== game ? cleanBody : "",
    };
  }

  // Fallback: never display raw dotted i18n keys
  if (cleanTitle) {
    return {
      headline: cleanTitle,
      preview: cleanBody && cleanBody !== cleanTitle ? cleanBody : "",
    };
  }

  return {
    headline: notif.actor_username?.trim()
      ? t("notif.type.genericActor", { actor })
      : t("notif.type.generic"),
    preview: cleanBody,
  };
}
