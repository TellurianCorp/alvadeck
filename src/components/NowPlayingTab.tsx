import { useCallback, useEffect, useState } from "react";
import {
  ButtonItem,
  DialogButton,
  DropdownItem,
  Focusable,
  PanelSection,
  PanelSectionRow,
  SliderField,
  TextField,
  ToggleField,
} from "@decky/ui";
import { AlvaDeckError, backend } from "../api/rpc";
import { gameCompanionCache } from "../cache/gameCompanionCache";
import { alvaTheme } from "../theme";
import type {
  CheckInStatus,
  GameCompanionData,
  GameReviewItem,
  GameSearchItem,
  GamelogItemView,
  ResolvedGame,
  ResolvedLocale,
  RunningSteamApp,
} from "../types";
import { extractFirstImageUrl, formatShortDate, stripHtml, truncateText } from "../utils/text";

interface NowPlayingTabProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  locale: ResolvedLocale;
  runningApp: RunningSteamApp | null;
  matchedGame: ResolvedGame | null;
  onSelectGame: (game: ResolvedGame) => void;
}

type CompanionTab = "actions" | "tips" | "reviews" | "gamelog" | "feed";
type GamelogFilter = "all" | "note" | "screenshot" | "audio" | "video";

const CHECKIN_STATUSES: CheckInStatus[] = ["playing", "played", "finished", "replaying", "dropped"];

function pickReviewContent(
  review: GameReviewItem,
  locale: ResolvedLocale,
): { title: string; body: string } {
  const map = review.content ?? {};
  const preferred =
    map[locale] ?? map.pt ?? map.en ?? Object.values(map).find((v) => v && (v.body || v.title));
  return {
    title: stripHtml(preferred?.title || ""),
    body: stripHtml(preferred?.body || ""),
  };
}

function formatMsDuration(ms?: number | null): string {
  if (!ms || ms <= 0) return "";
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function NowPlayingTab({
  t,
  locale,
  runningApp,
  matchedGame,
  onSelectGame,
}: NowPlayingTabProps) {
  const [companionTab, setCompanionTab] = useState<CompanionTab>("actions");
  const [companion, setCompanion] = useState<GameCompanionData | null>(() =>
    matchedGame ? (gameCompanionCache.get(matchedGame.game_id)?.data ?? null) : null,
  );
  const [loadingCompanion, setLoadingCompanion] = useState<boolean>(false);
  const [gamelogFilter, setGamelogFilter] = useState<GamelogFilter>("all");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [revealedSpoilers, setRevealedSpoilers] = useState<Record<string, boolean>>({});

  // Game search / manual link
  const [showSearch, setShowSearch] = useState<boolean>(!matchedGame);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchResults, setSearchResults] = useState<GameSearchItem[]>([]);
  const [searching, setSearching] = useState<boolean>(false);

  // Actions: Check-in, Review, Tip
  const [checkInStatus, setCheckInStatus] = useState<CheckInStatus>("playing");
  const [checkInComment, setCheckInComment] = useState<string>("");
  const [checkInSpoiler, setCheckInSpoiler] = useState<boolean>(false);
  const [postingCheckIn, setPostingCheckIn] = useState<boolean>(false);

  const [reviewTitle, setReviewTitle] = useState<string>("");
  const [reviewBody, setReviewBody] = useState<string>("");
  const [reviewScore, setReviewScore] = useState<number>(8);
  const [postingReview, setPostingReview] = useState<boolean>(false);

  const [showTipComposer, setShowTipComposer] = useState<boolean>(false);
  const [tipBody, setTipBody] = useState<string>("");
  const [postingTip, setPostingTip] = useState<boolean>(false);

  const [presenceBusy, setPresenceBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadCompanion = useCallback(async (gameId: string, force = false) => {
    const cached = gameCompanionCache.get(gameId);
    if (cached) {
      setCompanion(cached.data);
      if (!force && gameCompanionCache.isFresh(cached)) {
        return;
      }
    }
    setLoadingCompanion(true);
    try {
      const data = await backend.getGameCompanion(gameId);
      gameCompanionCache.set(gameId, data);
      setCompanion(data);
    } catch {
      /* companion load is best-effort */
    } finally {
      setLoadingCompanion(false);
    }
  }, []);

  useEffect(() => {
    if (!matchedGame?.game_id) {
      setCompanion(null);
      setShowSearch(true);
      return;
    }
    setShowSearch(false);
    void loadCompanion(matchedGame.game_id, false);
  }, [matchedGame?.game_id, loadCompanion]);

  const handleSearch = async () => {
    const q = searchQuery.trim() || runningApp?.displayName || "";
    if (!q) return;
    setSearching(true);
    setFeedback(null);
    try {
      const items = await backend.searchGames(q, 6);
      setSearchResults(items);
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setSearching(false);
    }
  };

  const handleMatchCandidate = async (item: GameSearchItem) => {
    if (runningApp) {
      try {
        await backend.setAppIdMapping(runningApp.appid, item.game_id);
      } catch {
        /* non-fatal */
      }
    }
    onSelectGame({
      game_id: item.game_id,
      title: item.title,
      cover_url: item.cover_url,
      source: "manual",
    });
    setSearchResults([]);
    setShowSearch(false);
  };

  const handleUpdatePresence = async () => {
    const title = matchedGame?.title || runningApp?.displayName || "";
    if (!title) return;
    setPresenceBusy(true);
    setFeedback(null);
    try {
      await backend.setPlayingStatus(matchedGame?.game_id || "", title, "", 4);
      setFeedback({ kind: "ok", text: t("now.presenceActive") });
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setPresenceBusy(false);
    }
  };

  const handleClearPresence = async () => {
    setPresenceBusy(true);
    setFeedback(null);
    try {
      await backend.clearMyStatus();
      setFeedback({ kind: "ok", text: t("now.presenceClear") });
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setPresenceBusy(false);
    }
  };

  const handlePostCheckIn = async () => {
    if (!matchedGame) return;
    setPostingCheckIn(true);
    setFeedback(null);
    try {
      await backend.createCheckIn(
        matchedGame.game_id,
        checkInStatus,
        checkInComment,
        0,
        checkInSpoiler,
        matchedGame.title,
      );
      setCheckInComment("");
      setCheckInSpoiler(false);
      setFeedback({ kind: "ok", text: t("now.checkInSent") });
      gameCompanionCache.invalidate(matchedGame.game_id);
      void loadCompanion(matchedGame.game_id, true);
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setPostingCheckIn(false);
    }
  };

  const handlePostReview = async () => {
    if (!matchedGame || !reviewBody.trim()) return;
    setPostingReview(true);
    setFeedback(null);
    try {
      await backend.createReview(matchedGame.game_id, reviewTitle, reviewBody, locale, {
        overall: reviewScore,
      });
      setReviewTitle("");
      setReviewBody("");
      setFeedback({ kind: "ok", text: t("now.reviewSent") });
      gameCompanionCache.invalidate(matchedGame.game_id);
      void loadCompanion(matchedGame.game_id, true);
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setPostingReview(false);
    }
  };

  const handlePostTip = async () => {
    if (!matchedGame || !tipBody.trim()) return;
    setPostingTip(true);
    setFeedback(null);
    try {
      await backend.createTip(matchedGame.game_id, tipBody.trim(), "public");
      setTipBody("");
      setShowTipComposer(false);
      setFeedback({ kind: "ok", text: t("companion.tipSent") });
      gameCompanionCache.invalidate(matchedGame.game_id);
      void loadCompanion(matchedGame.game_id, true);
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setPostingTip(false);
    }
  };

  const pillStyle = (active: boolean) => ({
    minWidth: 0,
    padding: "6px 4px",
    borderRadius: 6,
    border: `1px solid ${active ? alvaTheme.brand : alvaTheme.border}`,
    background: active ? alvaTheme.brandDark : alvaTheme.surface,
    color: alvaTheme.text,
    fontSize: 10,
    fontWeight: 700,
    textAlign: "center" as const,
    whiteSpace: "nowrap" as const,
    overflow: "hidden" as const,
    textOverflow: "ellipsis" as const,
  });

  const smallBtnStyle = (active = false) => ({
    flex: 1,
    minWidth: 0,
    padding: "6px 8px",
    borderRadius: 6,
    border: `1px solid ${active ? alvaTheme.brand : alvaTheme.border}`,
    background: active ? alvaTheme.brandDark : alvaTheme.surface2,
    color: alvaTheme.text,
    fontSize: 10,
    fontWeight: 600,
    textAlign: "center" as const,
  });

  const tipsCount = (companion?.tips.length ?? 0) + (companion?.guides.length ?? 0);
  const reviewsCount = companion?.reviews.length ?? 0;
  const gamelogCounts = companion?.gamelog_summary?.counts;
  const gamelogTotal =
    (gamelogCounts?.note ?? 0) +
    (gamelogCounts?.screenshot ?? 0) +
    (gamelogCounts?.audio ?? 0) +
    (gamelogCounts?.video ?? 0);
  const feedCount = companion?.feed.length ?? 0;

  const filteredGamelogItems: GamelogItemView[] = (companion?.gamelog_items ?? []).filter((item) =>
    gamelogFilter === "all" ? true : item.kind === gamelogFilter,
  );

  return (
    <>
      <PanelSection title={matchedGame ? t("companion.title") : t("now.runningGame")}>
        {/* Game Context Header Card */}
        <PanelSectionRow>
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 8,
              background: alvaTheme.surface,
              border: `1px solid ${matchedGame ? alvaTheme.brand : alvaTheme.border}`,
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {matchedGame?.cover_url && (
                <img
                  src={matchedGame.cover_url}
                  alt=""
                  style={{
                    width: 40,
                    height: 54,
                    borderRadius: 6,
                    objectFit: "cover",
                    flexShrink: 0,
                  }}
                />
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
                {matchedGame ? (
                  <>
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 700,
                        color: alvaTheme.text,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {matchedGame.title || matchedGame.game_id}
                    </div>
                    {runningApp ? (
                      <div style={{ fontSize: 10, color: alvaTheme.emerald, fontWeight: 600 }}>
                        ● {t("now.runningGame")}
                      </div>
                    ) : (
                      <div style={{ fontSize: 10, color: alvaTheme.brandLight }}>
                        {t("companion.contextActive")}
                      </div>
                    )}
                    {gamelogCounts && gamelogTotal > 0 && (
                      <div style={{ fontSize: 10, color: alvaTheme.textMuted, marginTop: 2 }}>
                        📝 {gamelogCounts.note ?? 0} · 📷 {gamelogCounts.screenshot ?? 0} · 🎙{" "}
                        {gamelogCounts.audio ?? 0} · 🎬 {gamelogCounts.video ?? 0}
                      </div>
                    )}
                  </>
                ) : runningApp ? (
                  <>
                    <div style={{ fontSize: 14, fontWeight: 700, color: alvaTheme.text }}>
                      {runningApp.displayName}
                    </div>
                    <div style={{ fontSize: 11, color: alvaTheme.accent }}>
                      {t("now.unmatched")} (AppID {runningApp.appid})
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ fontSize: 13, fontWeight: 600, color: alvaTheme.textDim }}>
                      {t("now.noGameRunning")}
                    </div>
                    <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>
                      {t("now.noGameHint")}
                    </div>
                  </>
                )}
              </div>
            </div>

            {matchedGame && (
              <Focusable style={{ display: "flex", gap: 6, width: "100%" }} flow-children="horizontal">
                <DialogButton
                  style={smallBtnStyle(showSearch)}
                  onClick={() => setShowSearch((v) => !v)}
                >
                  {t("gamelog.changeGame")}
                </DialogButton>
                <DialogButton
                  style={smallBtnStyle(false)}
                  disabled={loadingCompanion}
                  onClick={() => void loadCompanion(matchedGame.game_id, true)}
                >
                  {loadingCompanion ? t("common.loading") : `↻ ${t("social.refresh")}`}
                </DialogButton>
              </Focusable>
            )}
          </div>
        </PanelSectionRow>

        {feedback && (
          <PanelSectionRow>
            <div
              style={{
                fontSize: 12,
                color: feedback.kind === "ok" ? alvaTheme.emerald : alvaTheme.danger,
              }}
            >
              {feedback.text}
            </div>
          </PanelSectionRow>
        )}

        {/* Search / Game picker (collapsed by default once a game is matched) */}
        {showSearch && (
          <>
            <PanelSectionRow>
              <TextField
                label={t("now.searchPlaceholder")}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem layout="below" disabled={searching} onClick={() => void handleSearch()}>
                {searching ? t("common.loading") : t("now.searchAction")}
              </ButtonItem>
            </PanelSectionRow>
            {searchResults.map((item) => (
              <PanelSectionRow key={item.game_id}>
                <ButtonItem layout="below" onClick={() => void handleMatchCandidate(item)}>
                  {t("now.selectMatch")}: {item.title}
                  {item.release_year ? ` (${item.release_year})` : ""}
                </ButtonItem>
              </PanelSectionRow>
            ))}
          </>
        )}

        {/* Companion Sub-Navigation */}
        {matchedGame && (
          <PanelSectionRow>
            <Focusable
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                gap: 4,
                width: "100%",
              }}
              flow-children="horizontal"
            >
              <DialogButton
                style={pillStyle(companionTab === "actions")}
                onClick={() => setCompanionTab("actions")}
              >
                {t("companion.tab.actions")}
              </DialogButton>
              <DialogButton
                style={pillStyle(companionTab === "tips")}
                onClick={() => setCompanionTab("tips")}
              >
                {tipsCount > 0 ? `${t("companion.tab.tips")} (${tipsCount})` : t("companion.tab.tips")}
              </DialogButton>
              <DialogButton
                style={pillStyle(companionTab === "reviews")}
                onClick={() => setCompanionTab("reviews")}
              >
                {reviewsCount > 0
                  ? `${t("companion.tab.reviews")} (${reviewsCount})`
                  : t("companion.tab.reviews")}
              </DialogButton>
              <DialogButton
                style={pillStyle(companionTab === "gamelog")}
                onClick={() => setCompanionTab("gamelog")}
              >
                {gamelogTotal > 0
                  ? `${t("companion.tab.gamelog")} (${gamelogTotal})`
                  : t("companion.tab.gamelog")}
              </DialogButton>
              <DialogButton
                style={pillStyle(companionTab === "feed")}
                onClick={() => setCompanionTab("feed")}
              >
                {feedCount > 0 ? `${t("companion.tab.feed")} (${feedCount})` : t("companion.tab.feed")}
              </DialogButton>
            </Focusable>
          </PanelSectionRow>
        )}
      </PanelSection>

      {/* ── COMPANION: ACTIONS (PRESENCE, CHECK-IN, MICRO-REVIEW) ───── */}
      {matchedGame && companionTab === "actions" && (
        <>
          <PanelSection title={t("now.quickCheckIn")}>
            <PanelSectionRow>
              <Focusable style={{ display: "flex", gap: 6, width: "100%" }} flow-children="horizontal">
                <DialogButton
                  style={smallBtnStyle(false)}
                  disabled={presenceBusy}
                  onClick={() => void handleUpdatePresence()}
                >
                  {t("now.presenceUpdate")}
                </DialogButton>
                <DialogButton
                  style={smallBtnStyle(false)}
                  disabled={presenceBusy}
                  onClick={() => void handleClearPresence()}
                >
                  {t("now.presenceClear")}
                </DialogButton>
              </Focusable>
            </PanelSectionRow>
            <PanelSectionRow>
              <DropdownItem
                label={t("now.status")}
                rgOptions={CHECKIN_STATUSES.map((s) => ({
                  data: s,
                  label: t(`now.status.${s}`),
                }))}
                selectedOption={checkInStatus}
                onChange={(opt) => setCheckInStatus(opt.data as CheckInStatus)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <TextField
                label={t("now.comment")}
                value={checkInComment}
                onChange={(e) => setCheckInComment(e.target.value)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <ToggleField
                label={t("now.spoiler")}
                checked={checkInSpoiler}
                onChange={(v) => setCheckInSpoiler(v)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem layout="below" disabled={postingCheckIn} onClick={() => void handlePostCheckIn()}>
                {postingCheckIn ? t("common.loading") : t("now.postCheckIn")}
              </ButtonItem>
            </PanelSectionRow>
          </PanelSection>

          <PanelSection title={t("now.quickReview")}>
            <PanelSectionRow>
              <SliderField
                label={t("now.reviewScore", { score: reviewScore })}
                value={reviewScore}
                min={0}
                max={10}
                step={0.5}
                showValue={false}
                onChange={(v) => setReviewScore(v)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <TextField
                label={t("now.reviewTitle")}
                value={reviewTitle}
                onChange={(e) => setReviewTitle(e.target.value)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <TextField
                label={t("now.reviewBody")}
                value={reviewBody}
                onChange={(e) => setReviewBody(e.target.value)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem
                layout="below"
                disabled={postingReview || !reviewBody.trim()}
                onClick={() => void handlePostReview()}
              >
                {postingReview ? t("common.loading") : t("now.postReview")}
              </ButtonItem>
            </PanelSectionRow>
          </PanelSection>
        </>
      )}

      {/* ── COMPANION: TIPS & GUIDES ────────────────────────────────── */}
      {matchedGame && companionTab === "tips" && (
        <PanelSection title={t("companion.tipsHeading")}>
          <PanelSectionRow>
            <Focusable style={{ display: "flex", gap: 6, width: "100%" }} flow-children="horizontal">
              <DialogButton
                style={smallBtnStyle(showTipComposer)}
                onClick={() => setShowTipComposer((v) => !v)}
              >
                {showTipComposer ? t("social.cancel") : t("companion.addTip")}
              </DialogButton>
            </Focusable>
          </PanelSectionRow>

          {showTipComposer && (
            <>
              <PanelSectionRow>
                <TextField
                  label={t("companion.tipPlaceholder")}
                  value={tipBody}
                  onChange={(e) => setTipBody(e.target.value)}
                />
              </PanelSectionRow>
              <PanelSectionRow>
                <ButtonItem
                  layout="below"
                  disabled={postingTip || !tipBody.trim()}
                  onClick={() => void handlePostTip()}
                >
                  {postingTip ? t("common.loading") : t("companion.postTip")}
                </ButtonItem>
              </PanelSectionRow>
            </>
          )}

          {loadingCompanion && tipsCount === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("common.loading")}</div>
            </PanelSectionRow>
          )}

          {!loadingCompanion && tipsCount === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("companion.emptyTips")}</div>
            </PanelSectionRow>
          )}

          {(companion?.tips ?? []).map((tip, idx) => {
            const key = `tip:${tip.post_id || tip.id || idx}`;
            const text = stripHtml(tip.content || "");
            const isLong = text.length > 180;
            const expanded = Boolean(expandedIds[key]);
            return (
              <PanelSectionRow key={key}>
                <div
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    padding: "8px 10px",
                    border: `1px solid ${alvaTheme.border}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10 }}>
                    <span style={{ fontWeight: 700, color: alvaTheme.accent }}>
                      💡 {t("companion.badgeTip")} · @{tip.author_username || "Gamer"}
                    </span>
                    <span style={{ color: alvaTheme.textMuted }}>
                      {formatShortDate(tip.created_at)}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: alvaTheme.textDim,
                      lineHeight: 1.4,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    {expanded ? text : truncateText(text, 180)}
                  </div>
                  {isLong && (
                    <Focusable style={{ display: "flex" }}>
                      <DialogButton
                        style={smallBtnStyle(expanded)}
                        onClick={() =>
                          setExpandedIds((prev) => ({ ...prev, [key]: !prev[key] }))
                        }
                      >
                        {expanded ? t("social.showLess") : t("social.readMore")}
                      </DialogButton>
                    </Focusable>
                  )}
                </div>
              </PanelSectionRow>
            );
          })}

          {(companion?.guides ?? []).map((guide, idx) => {
            const key = `guide:${guide.post_id || guide.id || idx}`;
            const body = stripHtml(guide.summary || guide.content || "");
            const isLong = body.length > 180;
            const expanded = Boolean(expandedIds[key]);
            return (
              <PanelSectionRow key={key}>
                <div
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    padding: "8px 10px",
                    border: `1px solid ${alvaTheme.brand}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10 }}>
                    <span style={{ fontWeight: 700, color: alvaTheme.brandLight }}>
                      📖 {t("companion.badgeGuide")} · @{guide.author_username || "Gamer"}
                    </span>
                    <span style={{ color: alvaTheme.textMuted }}>
                      {formatShortDate(guide.created_at)}
                    </span>
                  </div>
                  {guide.title && (
                    <div style={{ fontSize: 13, fontWeight: 700, color: alvaTheme.text }}>
                      {guide.title}
                    </div>
                  )}
                  {body && (
                    <div
                      style={{
                        fontSize: 12,
                        color: alvaTheme.textDim,
                        lineHeight: 1.4,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                      }}
                    >
                      {expanded ? body : truncateText(body, 180)}
                    </div>
                  )}
                  {isLong && (
                    <Focusable style={{ display: "flex" }}>
                      <DialogButton
                        style={smallBtnStyle(expanded)}
                        onClick={() =>
                          setExpandedIds((prev) => ({ ...prev, [key]: !prev[key] }))
                        }
                      >
                        {expanded ? t("social.showLess") : t("social.readMore")}
                      </DialogButton>
                    </Focusable>
                  )}
                </div>
              </PanelSectionRow>
            );
          })}
        </PanelSection>
      )}

      {/* ── COMPANION: COMMUNITY REVIEWS ────────────────────────────── */}
      {matchedGame && companionTab === "reviews" && (
        <PanelSection title={t("companion.reviewsHeading")}>
          {loadingCompanion && reviewsCount === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("common.loading")}</div>
            </PanelSectionRow>
          )}
          {!loadingCompanion && reviewsCount === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>
                {t("companion.emptyReviews")}
              </div>
            </PanelSectionRow>
          )}
          {(companion?.reviews ?? []).map((rev) => {
            const key = `rev:${rev.id}`;
            const { title, body } = pickReviewContent(rev, locale);
            const isLong = body.length > 200;
            const expanded = Boolean(expandedIds[key]);
            return (
              <PanelSectionRow key={key}>
                <div
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    padding: "8px 10px",
                    border: `1px solid ${alvaTheme.border}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      fontSize: 11,
                    }}
                  >
                    <span style={{ fontWeight: 700, color: alvaTheme.brandLight }}>
                      @{rev.author_name || "Gamer"}
                    </span>
                    {typeof rev.scores?.overall === "number" && (
                      <span
                        style={{
                          fontWeight: 700,
                          color: alvaTheme.accent,
                          background: alvaTheme.surface2,
                          padding: "2px 6px",
                          borderRadius: 4,
                        }}
                      >
                        ★ {rev.scores.overall}/10
                      </span>
                    )}
                  </div>
                  {title && (
                    <div style={{ fontSize: 13, fontWeight: 700, color: alvaTheme.text }}>
                      {title}
                    </div>
                  )}
                  {body && (
                    <div
                      style={{
                        fontSize: 12,
                        color: alvaTheme.textDim,
                        lineHeight: 1.4,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                      }}
                    >
                      {expanded ? body : truncateText(body, 200)}
                    </div>
                  )}
                  {isLong && (
                    <Focusable style={{ display: "flex" }}>
                      <DialogButton
                        style={smallBtnStyle(expanded)}
                        onClick={() =>
                          setExpandedIds((prev) => ({ ...prev, [key]: !prev[key] }))
                        }
                      >
                        {expanded ? t("social.showLess") : t("social.readMore")}
                      </DialogButton>
                    </Focusable>
                  )}
                </div>
              </PanelSectionRow>
            );
          })}
        </PanelSection>
      )}

      {/* ── COMPANION: MY GAMELOG FOR THIS GAME ─────────────────────── */}
      {matchedGame && companionTab === "gamelog" && (
        <PanelSection title={t("companion.gamelogHeading")}>
          <PanelSectionRow>
            <Focusable
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
                gap: 4,
                width: "100%",
              }}
              flow-children="horizontal"
            >
              {(["all", "note", "screenshot", "audio", "video"] as GamelogFilter[]).map((f) => (
                <DialogButton
                  key={f}
                  style={pillStyle(gamelogFilter === f)}
                  onClick={() => setGamelogFilter(f)}
                >
                  {t(`companion.glFilter.${f}`)}
                </DialogButton>
              ))}
            </Focusable>
          </PanelSectionRow>

          {loadingCompanion && filteredGamelogItems.length === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("common.loading")}</div>
            </PanelSectionRow>
          )}
          {!loadingCompanion && filteredGamelogItems.length === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>
                {t("companion.emptyGamelog")}
              </div>
            </PanelSectionRow>
          )}

          {filteredGamelogItems.map((item) => {
            const imgUrl = item.media?.urls?.w480 || item.media?.urls?.master || "";
            const audioUrl = item.media?.urls?.master || "";
            const posterUrl = item.media?.urls?.poster || "";
            const dur = formatMsDuration(item.media?.duration_ms);
            return (
              <PanelSectionRow key={item.id}>
                <div
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    padding: "8px 10px",
                    border: `1px solid ${alvaTheme.border}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10 }}>
                    <span style={{ fontWeight: 700, color: alvaTheme.brandLight }}>
                      {item.kind === "note" && "📝"}
                      {item.kind === "screenshot" && "📷"}
                      {item.kind === "audio" && "🎙"}
                      {item.kind === "video" && "🎬"}{" "}
                      {item.title || t(`companion.glFilter.${item.kind}`)}
                      {dur ? ` · ${dur}` : ""}
                    </span>
                    <span style={{ color: alvaTheme.textMuted }}>
                      {formatShortDate(item.taken_at || item.created_at)}
                    </span>
                  </div>

                  {item.kind === "screenshot" && imgUrl && (
                    <img
                      src={imgUrl}
                      alt={item.title || ""}
                      style={{ width: "100%", maxHeight: 150, borderRadius: 6, objectFit: "cover" }}
                    />
                  )}

                  {item.kind === "video" && posterUrl && (
                    <img
                      src={posterUrl}
                      alt={item.title || ""}
                      style={{ width: "100%", maxHeight: 140, borderRadius: 6, objectFit: "cover" }}
                    />
                  )}

                  {item.kind === "audio" && audioUrl && (
                    <audio
                      controls
                      preload="metadata"
                      src={audioUrl}
                      style={{ width: "100%", height: 32 }}
                    />
                  )}

                  {item.body && (
                    <div
                      style={{
                        fontSize: 12,
                        color: alvaTheme.textDim,
                        lineHeight: 1.4,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                      }}
                    >
                      {stripHtml(item.body)}
                    </div>
                  )}
                </div>
              </PanelSectionRow>
            );
          })}
        </PanelSection>
      )}

      {/* ── COMPANION: GAME COMMUNITY FEED ──────────────────────────── */}
      {matchedGame && companionTab === "feed" && (
        <PanelSection title={t("companion.feedHeading")}>
          {loadingCompanion && feedCount === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("common.loading")}</div>
            </PanelSectionRow>
          )}
          {!loadingCompanion && feedCount === 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>
                {t("companion.emptyFeed")}
              </div>
            </PanelSectionRow>
          )}
          {(companion?.feed ?? []).map((post, idx) => {
            const pid = post.post_id || post.id || String(idx);
            const author =
              post.actor_username || post.author_username || post.username || "Gamer";
            const rawHtml = post.summary || post.content || "";
            const body = stripHtml(rawHtml);
            const isSpoilerHidden = Boolean(post.is_spoiler && !revealedSpoilers[pid]);
            const img = !isSpoilerHidden && !post.is_nsfw ? post.image_url || extractFirstImageUrl(rawHtml) : null;
            const expanded = Boolean(expandedIds[`gfeed:${pid}`]);
            const isLong = body.length > 180;
            return (
              <PanelSectionRow key={pid}>
                <div
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    padding: "8px 10px",
                    border: `1px solid ${alvaTheme.border}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11 }}>
                    <span style={{ fontWeight: 700, color: alvaTheme.brandLight }}>@{author}</span>
                    <span style={{ color: alvaTheme.textMuted }}>
                      {formatShortDate(post.created_at)}
                    </span>
                  </div>
                  {isSpoilerHidden ? (
                    <Focusable style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ fontSize: 11, color: alvaTheme.accent, fontStyle: "italic" }}>
                        {t("social.spoilerHidden")}
                      </div>
                      <DialogButton
                        style={smallBtnStyle(false)}
                        onClick={() =>
                          setRevealedSpoilers((prev) => ({ ...prev, [pid]: true }))
                        }
                      >
                        {t("social.revealSpoiler")}
                      </DialogButton>
                    </Focusable>
                  ) : (
                    <>
                      {body && (
                        <div
                          style={{
                            fontSize: 12,
                            color: alvaTheme.textDim,
                            lineHeight: 1.4,
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                          }}
                        >
                          {expanded ? body : truncateText(body, 180)}
                        </div>
                      )}
                      {img && (
                        <img
                          src={img}
                          alt=""
                          style={{ width: "100%", maxHeight: 130, borderRadius: 6, objectFit: "cover" }}
                        />
                      )}
                      {isLong && (
                        <Focusable style={{ display: "flex" }}>
                          <DialogButton
                            style={smallBtnStyle(expanded)}
                            onClick={() =>
                              setExpandedIds((prev) => ({
                                ...prev,
                                [`gfeed:${pid}`]: !prev[`gfeed:${pid}`],
                              }))
                            }
                          >
                            {expanded ? t("social.showLess") : t("social.readMore")}
                          </DialogButton>
                        </Focusable>
                      )}
                    </>
                  )}
                </div>
              </PanelSectionRow>
            );
          })}
        </PanelSection>
      )}
    </>
  );
}
