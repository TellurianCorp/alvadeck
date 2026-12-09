import { useCallback, useEffect, useState } from "react";
import {
  ButtonItem,
  DialogButton,
  Focusable,
  PanelSection,
  PanelSectionRow,
  TextField,
  ToggleField,
} from "@decky/ui";
import { AlvaDeckError, backend } from "../api/rpc";
import { isCacheFresh, socialCache } from "../cache/socialCache";
import {
  openInSteamDeckStore,
  openSteamStoreSearch,
  resolveSteamAppTitle,
} from "../steam/storeNav";
import { alvaTheme } from "../theme";
import type { FeedScope, GamerItem, NotificationItem, ResolvedLocale, TimelinePost } from "../types";
import { formatNotification } from "../utils/notifications";
import {
  extractAllImageUrls,
  extractSteamStoreLinks,
  formatPlaytime,
  formatShortDate,
  stripHtml,
  truncateText,
} from "../utils/text";

interface SocialTabProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  locale: ResolvedLocale;
  unreadCount: number;
  onUnreadCountChange: (count: number) => void;
}

type SocialSubTab = "feed" | "gamers" | "notifications";

const KNOWN_CHECKIN_STATUSES = new Set(["playing", "played", "finished", "replaying", "dropped"]);
const PREVIEW_CHAR_LIMIT = 180;

export function SocialTab({ t, locale, unreadCount, onUnreadCountChange }: SocialTabProps) {
  const [subTab, setSubTab] = useState<SocialSubTab>("feed");
  const [feedScope, setFeedScope] = useState<FeedScope>("following");
  const [posts, setPosts] = useState<TimelinePost[]>(
    () => socialCache.getFeed("following")?.items ?? [],
  );
  const [onlineOnly, setOnlineOnly] = useState<boolean>(false);
  const [gamers, setGamers] = useState<GamerItem[]>(() => socialCache.getGamers(false)?.items ?? []);
  const [notifications, setNotifications] = useState<NotificationItem[]>(
    () => socialCache.getNotifications()?.items ?? [],
  );
  const [expandedPosts, setExpandedPosts] = useState<Record<string, boolean>>({});
  const [revealedSpoilers, setRevealedSpoilers] = useState<Record<string, boolean>>({});
  const [likingIds, setLikingIds] = useState<Record<string, boolean>>({});
  const [repostingIds, setRepostingIds] = useState<Record<string, boolean>>({});
  const [repostedIds, setRepostedIds] = useState<Record<string, boolean>>({});
  const [commentingPostId, setCommentingPostId] = useState<string | null>(null);
  const [commentText, setCommentText] = useState<string>("");
  const [sendingComment, setSendingComment] = useState<boolean>(false);
  const [postToast, setPostToast] = useState<Record<string, string>>({});
  const [openingStoreIds, setOpeningStoreIds] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");

  const loadFeed = useCallback(
    async (force = false) => {
      const cached = socialCache.getFeed(feedScope);
      if (cached) {
        setPosts(cached.items);
        if (!force && isCacheFresh(cached.updatedAt)) {
          return;
        }
      } else {
        setPosts([]);
      }
      setLoading(true);
      setErrorMsg("");
      try {
        const res = await backend.getHomeTimeline(1, 12, feedScope);
        const items = res.items ?? [];
        socialCache.setFeed(items, feedScope);
        setPosts(items);
      } catch (err) {
        setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
      } finally {
        setLoading(false);
      }
    },
    [feedScope, t],
  );

  const loadGamers = useCallback(
    async (force = false) => {
      const cached = socialCache.getGamers(onlineOnly);
      if (cached) {
        setGamers(cached.items);
        if (!force && isCacheFresh(cached.updatedAt)) {
          return;
        }
      }
      setLoading(true);
      setErrorMsg("");
      try {
        const res = await backend.listGamers(onlineOnly, 1, 30);
        const items = res.items ?? [];
        socialCache.setGamers(items, onlineOnly);
        setGamers(items);
      } catch (err) {
        setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
      } finally {
        setLoading(false);
      }
    },
    [onlineOnly, t],
  );

  const loadNotifications = useCallback(
    async (force = false) => {
      const cached = socialCache.getNotifications();
      if (cached) {
        setNotifications(cached.items);
        if (typeof cached.unread === "number") {
          onUnreadCountChange(cached.unread);
        }
        if (!force && isCacheFresh(cached.updatedAt)) {
          return;
        }
      }
      setLoading(true);
      setErrorMsg("");
      try {
        const res = await backend.listNotifications(1, 20);
        const items = res.items ?? [];
        socialCache.setNotifications(items, res.unread);
        setNotifications(items);
        if (typeof res.unread === "number") {
          onUnreadCountChange(res.unread);
        }
      } catch (err) {
        setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
      } finally {
        setLoading(false);
      }
    },
    [onUnreadCountChange, t],
  );

  useEffect(() => {
    if (subTab === "feed") void loadFeed(false);
    else if (subTab === "gamers") void loadGamers(false);
    else void loadNotifications(false);
  }, [subTab, loadFeed, loadGamers, loadNotifications]);

  const handleToggleLike = async (post: TimelinePost) => {
    const postId = post.post_id || post.id;
    if (!postId || likingIds[postId]) return;

    const prevLiked = Boolean(post.liked);
    const prevCount = post.likes_count;
    const optimisticCount =
      typeof prevCount === "number" ? Math.max(0, prevCount + (prevLiked ? -1 : 1)) : prevCount;

    setLikingIds((prev) => ({ ...prev, [postId]: true }));
    setPosts((prev) =>
      prev.map((p) =>
        (p.post_id || p.id) === postId
          ? { ...p, liked: !prevLiked, likes_count: optimisticCount }
          : p,
      ),
    );
    socialCache.updateFeedPost(postId, (p) => ({
      ...p,
      liked: !prevLiked,
      likes_count: optimisticCount,
    }));

    try {
      const res = await backend.toggleLike("post", postId);
      setPosts((prev) =>
        prev.map((p) =>
          (p.post_id || p.id) === postId ? { ...p, liked: res.liked, likes_count: res.count } : p,
        ),
      );
      socialCache.updateFeedPost(postId, (p) => ({
        ...p,
        liked: res.liked,
        likes_count: res.count,
      }));
    } catch {
      // Roll back optimistic toggle on failure
      setPosts((prev) =>
        prev.map((p) =>
          (p.post_id || p.id) === postId ? { ...p, liked: prevLiked, likes_count: prevCount } : p,
        ),
      );
      socialCache.updateFeedPost(postId, (p) => ({
        ...p,
        liked: prevLiked,
        likes_count: prevCount,
      }));
    } finally {
      setLikingIds((prev) => {
        const next = { ...prev };
        delete next[postId];
        return next;
      });
    }
  };

  const handleOpenPostGameInStore = async (post: TimelinePost, postId: string) => {
    const title = (post.game_title || "").trim();
    if (!title || openingStoreIds[postId]) return;

    // If the post already contains a direct Steam app link, jump straight to it
    const directApp = extractSteamStoreLinks(
      `${post.summary || ""}\n${post.content || ""}\n${post.title || ""}`,
      title,
    ).find((l) => l.kind === "app");
    if (directApp) {
      openInSteamDeckStore(directApp.storeUrl, directApp.appId);
      return;
    }

    setOpeningStoreIds((prev) => ({ ...prev, [postId]: true }));
    try {
      const results = await backend.searchGames(title, 5).catch(() => []);
      const lowerTitle = title.toLowerCase();
      const match =
        (post.game_id ? results.find((g) => g.game_id === post.game_id && g.steamdb_id) : null) ??
        results.find((g) => g.title.trim().toLowerCase() === lowerTitle && g.steamdb_id) ??
        results.find((g) => Boolean(g.steamdb_id));

      if (match?.steamdb_id && /^\d+$/.test(match.steamdb_id.trim())) {
        const appId = Number(match.steamdb_id.trim());
        openInSteamDeckStore(`https://store.steampowered.com/app/${appId}/`, appId);
      } else {
        openSteamStoreSearch(title);
      }
    } finally {
      setOpeningStoreIds((prev) => {
        const next = { ...prev };
        delete next[postId];
        return next;
      });
    }
  };

  const handleSendComment = async (postId: string) => {
    const clean = commentText.trim();
    if (!clean || sendingComment) return;
    setSendingComment(true);
    try {
      await backend.createComment("post", postId, clean);
      setCommentText("");
      setCommentingPostId(null);
      setPosts((prev) =>
        prev.map((p) =>
          (p.post_id || p.id) === postId
            ? { ...p, comment_count: (p.comment_count ?? 0) + 1 }
            : p,
        ),
      );
      socialCache.updateFeedPost(postId, (p) => ({
        ...p,
        comment_count: (p.comment_count ?? 0) + 1,
      }));
      setPostToast((prev) => ({ ...prev, [postId]: t("social.commentSent") }));
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setSendingComment(false);
    }
  };

  const handleRepost = async (post: TimelinePost) => {
    const postId = post.post_id || post.id;
    if (!postId || repostingIds[postId] || repostedIds[postId] || post.viewer_repost_id) return;
    setRepostingIds((prev) => ({ ...prev, [postId]: true }));
    try {
      await backend.repostPost(postId);
      setRepostedIds((prev) => ({ ...prev, [postId]: true }));
      setPosts((prev) =>
        prev.map((p) =>
          (p.post_id || p.id) === postId
            ? { ...p, repost_count: (p.repost_count ?? 0) + 1 }
            : p,
        ),
      );
      socialCache.updateFeedPost(postId, (p) => ({
        ...p,
        repost_count: (p.repost_count ?? 0) + 1,
      }));
      setPostToast((prev) => ({ ...prev, [postId]: t("social.reposted") }));
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setRepostingIds((prev) => {
        const next = { ...prev };
        delete next[postId];
        return next;
      });
    }
  };

  const handleMarkRead = async (notif: NotificationItem) => {
    if (notif.is_read) return;
    try {
      await backend.markNotificationRead(notif.id);
      socialCache.markNotificationRead(notif.id);
      setNotifications((prev) => prev.map((n) => (n.id === notif.id ? { ...n, is_read: true } : n)));
      onUnreadCountChange(Math.max(0, unreadCount - 1));
    } catch {
      /* ignore */
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await backend.markAllNotificationsRead();
      socialCache.markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      onUnreadCountChange(0);
    } catch {
      /* ignore */
    }
  };

  const pillStyle = (active: boolean) => ({
    flex: 1,
    minWidth: 0,
    padding: "6px 6px",
    borderRadius: 6,
    border: `1px solid ${active ? alvaTheme.brand : alvaTheme.border}`,
    background: active ? alvaTheme.brandDark : alvaTheme.surface,
    color: alvaTheme.text,
    fontSize: 11,
    fontWeight: 600,
    textAlign: "center" as const,
  });

  const actionBtnStyle = (active = false) => ({
    flex: 1,
    minWidth: 0,
    padding: "7px 8px",
    borderRadius: 6,
    border: `1px solid ${active ? alvaTheme.brand : alvaTheme.border}`,
    background: active ? alvaTheme.brandDark : alvaTheme.surface2,
    color: alvaTheme.text,
    fontSize: 11,
    fontWeight: 600,
    textAlign: "center" as const,
  });

  return (
    <PanelSection>
      <PanelSectionRow>
        <Focusable style={{ display: "flex", gap: 6, width: "100%" }} flow-children="horizontal">
          <DialogButton style={pillStyle(subTab === "feed")} onClick={() => setSubTab("feed")}>
            {t("social.feed")}
          </DialogButton>
          <DialogButton style={pillStyle(subTab === "gamers")} onClick={() => setSubTab("gamers")}>
            {t("social.gamers")}
          </DialogButton>
          <DialogButton
            style={pillStyle(subTab === "notifications")}
            onClick={() => setSubTab("notifications")}
          >
            {t("social.notifications")}
            {unreadCount > 0 ? ` (${unreadCount})` : ""}
          </DialogButton>
        </Focusable>
      </PanelSectionRow>

      {errorMsg && (
        <PanelSectionRow>
          <div style={{ fontSize: 12, color: alvaTheme.danger }}>{errorMsg}</div>
        </PanelSectionRow>
      )}

      {subTab === "feed" && (
        <>
          <PanelSectionRow>
            <Focusable style={{ display: "flex", gap: 6, width: "100%" }} flow-children="horizontal">
              <DialogButton
                style={pillStyle(feedScope === "following")}
                onClick={() => setFeedScope("following")}
              >
                {t("social.scope.following")}
              </DialogButton>
              <DialogButton
                style={pillStyle(feedScope === "discover")}
                onClick={() => setFeedScope("discover")}
              >
                {t("social.scope.discover")}
              </DialogButton>
            </Focusable>
          </PanelSectionRow>

          <PanelSectionRow>
            <ButtonItem layout="below" disabled={loading} onClick={() => void loadFeed(true)}>
              {loading ? t("common.loading") : t("social.refresh")}
            </ButtonItem>
          </PanelSectionRow>

          {!loading && posts.length === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("social.emptyFeed")}</div>
            </PanelSectionRow>
          )}

          {posts.map((post, idx) => {
            const postId = post.post_id || post.id || String(idx);
            const author =
              post.actor_username ||
              post.author_username ||
              post.username ||
              post.author_name ||
              "Gamer";
            const avatarUrl = post.actor_avatar_url || post.avatar_url || "";
            const rawHtml = post.summary || post.content || "";
            const sharedRaw = post.shared_post?.summary || post.shared_post?.content || "";
            const steamLinks = extractSteamStoreLinks(
              `${rawHtml}\n${post.title || ""}\n${sharedRaw}`,
              post.game_title,
            ).map((link) => {
              const localSteamName = resolveSteamAppTitle(link.appId);
              if (localSteamName && /^Steam App \d+$/i.test(link.label)) {
                return { ...link, label: localSteamName };
              }
              return link;
            });
            const fullBody = stripHtml(rawHtml);
            const isLong = fullBody.length > PREVIEW_CHAR_LIMIT;
            const isExpanded = Boolean(expandedPosts[postId]);
            const displayedBody = isExpanded ? fullBody : truncateText(fullBody, PREVIEW_CHAR_LIMIT);
            const isSpoilerHidden = Boolean(post.is_spoiler && !revealedSpoilers[postId]);
            const sessionMedia = Array.isArray(post.checkin_media) ? post.checkin_media : [];
            const allImages: string[] = [];
            if (!isSpoilerHidden && !post.is_nsfw) {
              const seenImgs = new Set<string>();
              const pushImg = (u?: string | null) => {
                if (u && u.startsWith("https://") && !seenImgs.has(u)) {
                  seenImgs.add(u);
                  allImages.push(u);
                }
              };
              for (const m of sessionMedia) {
                if (m.kind === "screenshot") pushImg(m.url);
              }
              for (const u of extractAllImageUrls(rawHtml)) pushImg(u);
              if (allImages.length === 0) pushImg(post.image_url);
            }
            const audioMedia =
              !isSpoilerHidden && !post.is_nsfw
                ? sessionMedia.filter((m) => m.kind === "audio" && m.url)
                : [];
            const noteMedia =
              !isSpoilerHidden && !post.is_nsfw
                ? sessionMedia.filter((m) => m.kind === "note" && (m.caption || m.title))
                : [];
            const visibleImages = isExpanded ? allImages : allImages.slice(0, 2);
            const hasMoreContent = isLong || allImages.length > 2;
            const isReposted = Boolean(repostedIds[postId] || post.viewer_repost_id);
            const checkInStatusLabel =
              post.checkin_status && KNOWN_CHECKIN_STATUSES.has(post.checkin_status)
                ? t(`now.status.${post.checkin_status}`)
                : post.checkin_status || "";
            const checkInPlaytime = formatPlaytime(0, post.checkin_playtime_min);
            const likeLabel =
              typeof post.likes_count === "number"
                ? `${post.liked ? "♥" : "♡"} ${post.likes_count}`
                : `${post.liked ? "♥" : "♡"}`;
            const commentLabel =
              typeof post.comment_count === "number" && post.comment_count > 0
                ? `💬 ${post.comment_count}`
                : "💬";
            const repostLabel =
              typeof post.repost_count === "number" && post.repost_count > 0
                ? `↻ ${post.repost_count}`
                : "↻";

            return (
              <PanelSectionRow key={postId}>
                <div
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    padding: "8px 10px",
                    border: `1px solid ${alvaTheme.border}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 11,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      {avatarUrl && (
                        <img
                          src={avatarUrl}
                          alt=""
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: "50%",
                            objectFit: "cover",
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <span
                        style={{
                          fontWeight: 700,
                          color: alvaTheme.brandLight,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        @{author}
                      </span>
                    </div>
                    <span style={{ color: alvaTheme.textMuted, flexShrink: 0 }}>
                      {formatShortDate(post.created_at)}
                    </span>
                  </div>

                  {post.community_name && (
                    <div style={{ fontSize: 10, color: alvaTheme.accent }}>
                      @{post.community_name}
                    </div>
                  )}

                  {post.game_title && (
                    <Focusable style={{ width: "100%" }}>
                      <DialogButton
                        disabled={Boolean(openingStoreIds[postId])}
                        onClick={() => void handleOpenPostGameInStore(post, postId)}
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          background: alvaTheme.surface2,
                          border: `1px solid ${alvaTheme.border}`,
                          borderRadius: 6,
                          padding: "6px 8px",
                          textAlign: "left",
                        }}
                      >
                        {post.game_cover_url && (
                          <img
                            src={post.game_cover_url}
                            alt=""
                            style={{
                              width: 30,
                              height: 40,
                              borderRadius: 4,
                              objectFit: "cover",
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 2,
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <div
                            style={{
                              fontSize: 12,
                              fontWeight: 700,
                              color: alvaTheme.text,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {post.game_title}
                          </div>
                          {(checkInStatusLabel || post.checkin_platform || checkInPlaytime) && (
                            <div style={{ fontSize: 10, color: alvaTheme.emerald }}>
                              {[checkInStatusLabel, post.checkin_platform, checkInPlaytime]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          )}
                          {typeof post.review_scores?.overall === "number" && (
                            <div style={{ fontSize: 10, color: alvaTheme.accent, fontWeight: 700 }}>
                              ★ {post.review_scores.overall}/10
                            </div>
                          )}
                          <div style={{ fontSize: 10, color: alvaTheme.brandLight }}>
                            {openingStoreIds[postId]
                              ? t("social.openingStore")
                              : t("social.openGameInStore")}
                          </div>
                        </div>
                      </DialogButton>
                    </Focusable>
                  )}

                  {post.title && (
                    <div style={{ fontSize: 13, fontWeight: 700, color: alvaTheme.text }}>
                      {post.title}
                    </div>
                  )}

                  {isSpoilerHidden ? (
                    <div style={{ fontSize: 11, color: alvaTheme.accent, fontStyle: "italic" }}>
                      {t("social.spoilerHidden")}
                    </div>
                  ) : (
                    <>
                      {displayedBody && (
                        <div
                          style={{
                            fontSize: 12,
                            color: alvaTheme.textDim,
                            lineHeight: 1.4,
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                          }}
                        >
                          {displayedBody}
                        </div>
                      )}
                      {visibleImages.length === 1 && (
                        <img
                          src={visibleImages[0]}
                          alt=""
                          style={{
                            width: "100%",
                            maxHeight: isExpanded ? 240 : 140,
                            borderRadius: 6,
                            objectFit: "cover",
                          }}
                        />
                      )}
                      {visibleImages.length > 1 && (
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "1fr 1fr",
                            gap: 4,
                            width: "100%",
                          }}
                        >
                          {visibleImages.map((imgUrl, imgIdx) => (
                            <img
                              key={imgUrl}
                              src={imgUrl}
                              alt=""
                              style={{
                                width: "100%",
                                height: isExpanded ? 110 : 84,
                                borderRadius: 6,
                                objectFit: "cover",
                                gridColumn:
                                  visibleImages.length % 2 === 1 && imgIdx === 0
                                    ? "1 / span 2"
                                    : undefined,
                              }}
                            />
                          ))}
                        </div>
                      )}
                      {!isExpanded && allImages.length > 2 && (
                        <div style={{ fontSize: 10, color: alvaTheme.textMuted }}>
                          {t("social.moreImages", { count: allImages.length - 2 })}
                        </div>
                      )}
                      {audioMedia.map((m) => (
                        <div
                          key={m.id}
                          style={{
                            background: alvaTheme.surface2,
                            borderRadius: 6,
                            padding: "6px 8px",
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                          }}
                        >
                          <div style={{ fontSize: 11, fontWeight: 700, color: alvaTheme.text }}>
                            🎙 {m.title || t("gamelog.tab.audio")}
                          </div>
                          <audio
                            controls
                            preload="metadata"
                            src={m.url}
                            style={{ width: "100%", height: 32 }}
                          />
                        </div>
                      ))}
                      {noteMedia.map((m) => (
                        <div
                          key={m.id}
                          style={{
                            background: alvaTheme.surface2,
                            borderRadius: 6,
                            padding: "6px 8px",
                            fontSize: 11,
                            color: alvaTheme.textDim,
                          }}
                        >
                          {m.title && (
                            <div style={{ fontWeight: 700, color: alvaTheme.text, marginBottom: 2 }}>
                              📝 {m.title}
                            </div>
                          )}
                          {m.caption && <div>{truncateText(m.caption, 140)}</div>}
                        </div>
                      ))}
                      {steamLinks.length > 0 && (
                        <Focusable
                          style={{ display: "flex", flexDirection: "column", gap: 4, width: "100%" }}
                        >
                          {steamLinks.map((link) => (
                            <DialogButton
                              key={`${link.kind}:${link.id}`}
                              onClick={() => openInSteamDeckStore(link.storeUrl, link.appId)}
                              style={{
                                width: "100%",
                                padding: "7px 9px",
                                borderRadius: 6,
                                border: `1px solid ${alvaTheme.brand}`,
                                background: alvaTheme.brandDark,
                                color: alvaTheme.text,
                                fontSize: 11,
                                fontWeight: 700,
                                textAlign: "left",
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              {t("social.openInSteamStore", { title: link.label })}
                            </DialogButton>
                          ))}
                        </Focusable>
                      )}
                    </>
                  )}

                  {postToast[postId] && (
                    <div style={{ fontSize: 10, color: alvaTheme.emerald }}>{postToast[postId]}</div>
                  )}

                  <Focusable
                    style={{ display: "flex", gap: 4, width: "100%", marginTop: 2 }}
                    flow-children="horizontal"
                  >
                    <DialogButton
                      style={actionBtnStyle(Boolean(post.liked))}
                      disabled={Boolean(likingIds[postId])}
                      onClick={() => void handleToggleLike(post)}
                    >
                      {likeLabel}
                    </DialogButton>

                    <DialogButton
                      style={actionBtnStyle(commentingPostId === postId)}
                      onClick={() => {
                        setCommentingPostId((prev) => (prev === postId ? null : postId));
                        setCommentText("");
                      }}
                    >
                      {commentLabel}
                    </DialogButton>

                    <DialogButton
                      style={actionBtnStyle(isReposted)}
                      disabled={Boolean(repostingIds[postId]) || isReposted}
                      onClick={() => void handleRepost(post)}
                    >
                      {repostLabel}
                    </DialogButton>

                    {isSpoilerHidden && (
                      <DialogButton
                        style={actionBtnStyle(false)}
                        onClick={() =>
                          setRevealedSpoilers((prev) => ({ ...prev, [postId]: true }))
                        }
                      >
                        {t("social.revealSpoiler")}
                      </DialogButton>
                    )}

                    {!isSpoilerHidden && hasMoreContent && (
                      <DialogButton
                        style={actionBtnStyle(isExpanded)}
                        onClick={() =>
                          setExpandedPosts((prev) => ({ ...prev, [postId]: !prev[postId] }))
                        }
                      >
                        {isExpanded ? t("social.showLess") : t("social.readMore")}
                      </DialogButton>
                    )}
                  </Focusable>

                  {commentingPostId === postId && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                      <TextField
                        label={t("social.commentPlaceholder")}
                        value={commentText}
                        onChange={(e) => setCommentText(e.target.value)}
                      />
                      <Focusable style={{ display: "flex", gap: 6 }} flow-children="horizontal">
                        <DialogButton
                          style={actionBtnStyle(true)}
                          disabled={sendingComment || !commentText.trim()}
                          onClick={() => void handleSendComment(postId)}
                        >
                          {sendingComment ? t("common.loading") : t("social.sendComment")}
                        </DialogButton>
                        <DialogButton
                          style={actionBtnStyle(false)}
                          onClick={() => {
                            setCommentingPostId(null);
                            setCommentText("");
                          }}
                        >
                          {t("social.cancel")}
                        </DialogButton>
                      </Focusable>
                    </div>
                  )}
                </div>
              </PanelSectionRow>
            );
          })}
        </>
      )}

      {subTab === "gamers" && (
        <>
          <PanelSectionRow>
            <ToggleField
              label={t("social.onlineOnly")}
              checked={onlineOnly}
              onChange={(val) => setOnlineOnly(val)}
            />
          </PanelSectionRow>
          <PanelSectionRow>
            <ButtonItem layout="below" disabled={loading} onClick={() => void loadGamers(true)}>
              {loading ? t("common.loading") : t("social.refresh")}
            </ButtonItem>
          </PanelSectionRow>

          {!loading && gamers.length === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("social.emptyGamers")}</div>
            </PanelSectionRow>
          )}

          {gamers.map((g, idx) => {
            const isOnline = Boolean(g.activity?.active);
            const gameTitle = g.activity?.game_title;
            return (
              <PanelSectionRow key={g.friend_alva_id || g.username || idx}>
                <div
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    padding: "8px 10px",
                    border: `1px solid ${alvaTheme.border}`,
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      background: isOnline ? alvaTheme.emerald : alvaTheme.offline,
                      flexShrink: 0,
                    }}
                  />
                  <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: alvaTheme.text }}>
                      @{g.username}
                    </div>
                    <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>
                      {gameTitle
                        ? t("social.playingNow", { game: gameTitle })
                        : isOnline
                          ? t("social.online")
                          : t("social.offline")}
                    </div>
                  </div>
                </div>
              </PanelSectionRow>
            );
          })}
        </>
      )}

      {subTab === "notifications" && (
        <>
          <PanelSectionRow>
            <ButtonItem layout="below" disabled={loading} onClick={() => void loadNotifications(true)}>
              {loading ? t("common.loading") : t("social.refresh")}
            </ButtonItem>
          </PanelSectionRow>
          {unreadCount > 0 && (
            <PanelSectionRow>
              <ButtonItem layout="below" onClick={() => void handleMarkAllRead()}>
                {t("social.markAllRead")}
              </ButtonItem>
            </PanelSectionRow>
          )}

          {!loading && notifications.length === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>
                {t("social.emptyNotifications")}
              </div>
            </PanelSectionRow>
          )}

          {notifications.map((n) => {
            const { headline, preview } = formatNotification(n, t, locale);
            const dateLabel = formatShortDate(n.created_at);
            return (
              <PanelSectionRow key={n.id}>
                <Focusable style={{ width: "100%" }}>
                  <DialogButton
                    onClick={() => void handleMarkRead(n)}
                    style={{
                      width: "100%",
                      background: n.is_read ? alvaTheme.surface : alvaTheme.surface2,
                      borderRadius: 8,
                      padding: "8px 10px",
                      border: `1px solid ${n.is_read ? alvaTheme.border : alvaTheme.brand}`,
                      borderLeft: `3px solid ${n.is_read ? alvaTheme.border : alvaTheme.brand}`,
                      textAlign: "left",
                      display: "flex",
                      flexDirection: "column",
                      gap: 5,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        justifyContent: "space-between",
                        gap: 8,
                        width: "100%",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 6,
                          minWidth: 0,
                          flex: 1,
                        }}
                      >
                        {!n.is_read && (
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: "50%",
                              background: alvaTheme.brandLight,
                              marginTop: 5,
                              flexShrink: 0,
                            }}
                          />
                        )}
                        {n.actor_avatar_url && (
                          <img
                            src={n.actor_avatar_url}
                            alt=""
                            style={{
                              width: 18,
                              height: 18,
                              borderRadius: "50%",
                              objectFit: "cover",
                              marginTop: 1,
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: n.is_read ? 500 : 700,
                            color: n.is_read ? alvaTheme.textDim : alvaTheme.text,
                            lineHeight: 1.35,
                            whiteSpace: "normal",
                            wordBreak: "break-word",
                          }}
                        >
                          {headline}
                        </span>
                      </div>
                      {dateLabel && (
                        <span
                          style={{
                            fontSize: 10,
                            color: alvaTheme.textMuted,
                            flexShrink: 0,
                            marginTop: 2,
                          }}
                        >
                          {dateLabel}
                        </span>
                      )}
                    </div>

                    {preview && (
                      <div
                        style={{
                          fontSize: 11,
                          color: alvaTheme.textMuted,
                          lineHeight: 1.35,
                          whiteSpace: "normal",
                          wordBreak: "break-word",
                          paddingLeft: n.is_read ? 0 : 13,
                        }}
                      >
                        {truncateText(preview, 110)}
                      </div>
                    )}
                  </DialogButton>
                </Focusable>
              </PanelSectionRow>
            );
          })}
        </>
      )}
    </PanelSection>
  );
}
