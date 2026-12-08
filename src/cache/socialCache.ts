import type { GamerItem, NotificationItem, TimelinePost } from "../types";

export const DEFAULT_CACHE_TTL_MS = 2 * 60 * 1000;

export interface CachedSlice<T> {
  items: T[];
  updatedAt: number;
}

interface SocialCacheState {
  feed: CachedSlice<TimelinePost> | null;
  gamers: (CachedSlice<GamerItem> & { onlineOnly: boolean }) | null;
  notifications: (CachedSlice<NotificationItem> & { unread?: number }) | null;
}

const state: SocialCacheState = {
  feed: null,
  gamers: null,
  notifications: null,
};

export function isCacheFresh(
  updatedAt: number | undefined,
  ttlMs = DEFAULT_CACHE_TTL_MS,
  now = Date.now(),
): boolean {
  if (typeof updatedAt !== "number" || updatedAt <= 0) return false;
  return now - updatedAt < ttlMs;
}

export const socialCache = {
  getFeed(): CachedSlice<TimelinePost> | null {
    return state.feed;
  },
  setFeed(items: TimelinePost[], now = Date.now()): void {
    state.feed = { items, updatedAt: now };
  },
  updateFeedPost(postId: string, updater: (post: TimelinePost) => TimelinePost): void {
    if (!state.feed) return;
    state.feed = {
      ...state.feed,
      items: state.feed.items.map((p) => ((p.post_id || p.id) === postId ? updater(p) : p)),
    };
  },

  getGamers(onlineOnly: boolean): CachedSlice<GamerItem> | null {
    if (!state.gamers || state.gamers.onlineOnly !== onlineOnly) return null;
    return state.gamers;
  },
  setGamers(items: GamerItem[], onlineOnly: boolean, now = Date.now()): void {
    state.gamers = { items, onlineOnly, updatedAt: now };
  },

  getNotifications(): (CachedSlice<NotificationItem> & { unread?: number }) | null {
    return state.notifications;
  },
  setNotifications(items: NotificationItem[], unread?: number, now = Date.now()): void {
    state.notifications = { items, unread, updatedAt: now };
  },
  markNotificationRead(id: string): void {
    if (!state.notifications) return;
    const nextUnread =
      typeof state.notifications.unread === "number"
        ? Math.max(0, state.notifications.unread - 1)
        : undefined;
    state.notifications = {
      ...state.notifications,
      unread: nextUnread,
      items: state.notifications.items.map((n) => (n.id === id ? { ...n, is_read: true } : n)),
    };
  },
  markAllNotificationsRead(): void {
    if (!state.notifications) return;
    state.notifications = {
      ...state.notifications,
      unread: 0,
      items: state.notifications.items.map((n) => ({ ...n, is_read: true })),
    };
  },

  clear(): void {
    state.feed = null;
    state.gamers = null;
    state.notifications = null;
  },
};
