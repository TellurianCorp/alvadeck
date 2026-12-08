import { useCallback, useEffect, useState } from "react";
import { ButtonItem, Focusable, PanelSection, PanelSectionRow, ToggleField } from "@decky/ui";
import { AlvaDeckError, backend } from "../api/rpc";
import { alvaTheme } from "../theme";
import type { GamerItem, NotificationItem, TimelinePost } from "../types";
import {
  extractFirstImageUrl,
  formatPlaytime,
  formatShortDate,
  stripHtml,
  truncateText,
} from "../utils/text";

interface SocialTabProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  unreadCount: number;
  onUnreadCountChange: (count: number) => void;
}

type SocialSubTab = "feed" | "gamers" | "notifications";

const KNOWN_CHECKIN_STATUSES = new Set(["playing", "played", "finished", "replaying", "dropped"]);

export function SocialTab({ t, unreadCount, onUnreadCountChange }: SocialTabProps) {
  const [subTab, setSubTab] = useState<SocialSubTab>("feed");
  const [posts, setPosts] = useState<TimelinePost[]>([]);
  const [gamers, setGamers] = useState<GamerItem[]>([]);
  const [onlineOnly, setOnlineOnly] = useState<boolean>(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");

  const loadFeed = useCallback(async () => {
    setLoading(true);
    setErrorMsg("");
    try {
      const res = await backend.getHomeTimeline(1, 12);
      setPosts(res.items ?? []);
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadGamers = useCallback(async () => {
    setLoading(true);
    setErrorMsg("");
    try {
      const res = await backend.listGamers(onlineOnly, 1, 30);
      setGamers(res.items ?? []);
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setLoading(false);
    }
  }, [onlineOnly, t]);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setErrorMsg("");
    try {
      const res = await backend.listNotifications(1, 20);
      setNotifications(res.items ?? []);
      if (typeof res.unread === "number") {
        onUnreadCountChange(res.unread);
      }
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setLoading(false);
    }
  }, [onUnreadCountChange, t]);

  useEffect(() => {
    if (subTab === "feed") void loadFeed();
    else if (subTab === "gamers") void loadGamers();
    else void loadNotifications();
  }, [subTab, loadFeed, loadGamers, loadNotifications]);

  const handleToggleLike = async (post: TimelinePost) => {
    const postId = post.post_id || post.id;
    if (!postId) return;
    try {
      const res = await backend.toggleLike("post", postId);
      setPosts((prev) =>
        prev.map((p) =>
          (p.post_id || p.id) === postId ? { ...p, liked: res.liked, likes_count: res.count } : p,
        ),
      );
    } catch {
      /* ignore transient error */
    }
  };

  const handleMarkRead = async (notif: NotificationItem) => {
    if (notif.is_read) return;
    try {
      await backend.markNotificationRead(notif.id);
      setNotifications((prev) => prev.map((n) => (n.id === notif.id ? { ...n, is_read: true } : n)));
      onUnreadCountChange(Math.max(0, unreadCount - 1));
    } catch {
      /* ignore */
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await backend.markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      onUnreadCountChange(0);
    } catch {
      /* ignore */
    }
  };

  const pillStyle = (active: boolean) => ({
    flex: 1,
    padding: "6px 6px",
    borderRadius: 6,
    border: `1px solid ${active ? alvaTheme.brand : alvaTheme.border}`,
    background: active ? alvaTheme.brandDark : alvaTheme.surface,
    color: alvaTheme.text,
    fontSize: 11,
    fontWeight: 600,
    cursor: "pointer",
    textAlign: "center" as const,
  });

  return (
    <PanelSection>
      <PanelSectionRow>
        <Focusable style={{ display: "flex", gap: 6, width: "100%" }} flow-children="horizontal">
          <button type="button" style={pillStyle(subTab === "feed")} onClick={() => setSubTab("feed")}>
            {t("social.feed")}
          </button>
          <button type="button" style={pillStyle(subTab === "gamers")} onClick={() => setSubTab("gamers")}>
            {t("social.gamers")}
          </button>
          <button
            type="button"
            style={pillStyle(subTab === "notifications")}
            onClick={() => setSubTab("notifications")}
          >
            {t("social.notifications")}
            {unreadCount > 0 ? ` (${unreadCount})` : ""}
          </button>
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
            <ButtonItem layout="below" disabled={loading} onClick={() => void loadFeed()}>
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
            const body = truncateText(stripHtml(rawHtml), 180);
            const postImage =
              !post.is_spoiler && !post.is_nsfw
                ? post.image_url || extractFirstImageUrl(rawHtml)
                : null;
            const checkInStatusLabel =
              post.checkin_status && KNOWN_CHECKIN_STATUSES.has(post.checkin_status)
                ? t(`now.status.${post.checkin_status}`)
                : post.checkin_status || "";
            const checkInPlaytime = formatPlaytime(0, post.checkin_playtime_min);
            const likeLabel =
              typeof post.likes_count === "number"
                ? `${post.liked ? t("social.liked") : t("social.like")} (${post.likes_count})`
                : post.liked
                  ? t("social.liked")
                  : t("social.like");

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
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        background: alvaTheme.surface2,
                        borderRadius: 6,
                        padding: "6px 8px",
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
                      <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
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
                      </div>
                    </div>
                  )}

                  {post.title && (
                    <div style={{ fontSize: 13, fontWeight: 700, color: alvaTheme.text }}>
                      {post.title}
                    </div>
                  )}

                  {post.is_spoiler ? (
                    <div style={{ fontSize: 11, color: alvaTheme.accent, fontStyle: "italic" }}>
                      {t("social.spoilerHidden")}
                    </div>
                  ) : (
                    <>
                      {body && (
                        <div style={{ fontSize: 12, color: alvaTheme.textDim, lineHeight: 1.35 }}>
                          {body}
                        </div>
                      )}
                      {postImage && (
                        <img
                          src={postImage}
                          alt=""
                          style={{
                            width: "100%",
                            maxHeight: 130,
                            borderRadius: 6,
                            objectFit: "cover",
                          }}
                        />
                      )}
                    </>
                  )}

                  <ButtonItem layout="below" onClick={() => void handleToggleLike(post)}>
                    {likeLabel}
                  </ButtonItem>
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

          {notifications.map((n) => (
            <PanelSectionRow key={n.id}>
              <ButtonItem
                layout="below"
                description={truncateText(n.body || formatShortDate(n.created_at), 90)}
                onClick={() => void handleMarkRead(n)}
              >
                {n.is_read ? n.title : `● ${n.title}`}
              </ButtonItem>
            </PanelSectionRow>
          ))}
        </>
      )}
    </PanelSection>
  );
}
