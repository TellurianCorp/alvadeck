import { useState } from "react";
import {
  ButtonItem,
  DropdownItem,
  PanelSection,
  PanelSectionRow,
  SliderField,
  TextField,
  ToggleField,
} from "@decky/ui";
import { AlvaDeckError, backend } from "../api/rpc";
import { alvaTheme } from "../theme";
import type {
  CheckInStatus,
  GameSearchItem,
  ResolvedGame,
  ResolvedLocale,
  RunningSteamApp,
} from "../types";

interface NowPlayingTabProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  locale: ResolvedLocale;
  runningApp: RunningSteamApp | null;
  matchedGame: ResolvedGame | null;
  onSelectGame: (game: ResolvedGame) => void;
}

const CHECKIN_STATUSES: CheckInStatus[] = ["playing", "played", "finished", "replaying", "dropped"];

export function NowPlayingTab({
  t,
  locale,
  runningApp,
  matchedGame,
  onSelectGame,
}: NowPlayingTabProps) {
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchResults, setSearchResults] = useState<GameSearchItem[]>([]);
  const [searching, setSearching] = useState<boolean>(false);

  const [checkInStatus, setCheckInStatus] = useState<CheckInStatus>("playing");
  const [checkInComment, setCheckInComment] = useState<string>("");
  const [checkInSpoiler, setCheckInSpoiler] = useState<boolean>(false);
  const [postingCheckIn, setPostingCheckIn] = useState<boolean>(false);

  const [reviewTitle, setReviewTitle] = useState<string>("");
  const [reviewBody, setReviewBody] = useState<string>("");
  const [reviewScore, setReviewScore] = useState<number>(8);
  const [postingReview, setPostingReview] = useState<boolean>(false);

  const [presenceBusy, setPresenceBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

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
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setPostingReview(false);
    }
  };

  return (
    <>
      <PanelSection title={t("now.runningGame")}>
        <PanelSectionRow>
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 8,
              background: alvaTheme.surface,
              border: `1px solid ${alvaTheme.border}`,
              display: "flex",
              flexDirection: "column",
              gap: 4,
            }}
          >
            {runningApp ? (
              <>
                <div style={{ fontSize: 14, fontWeight: 700, color: alvaTheme.text }}>
                  {runningApp.displayName}
                </div>
                <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>
                  Steam AppID: {runningApp.appid}
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: 13, fontWeight: 600, color: alvaTheme.textDim }}>
                  {t("now.noGameRunning")}
                </div>
                <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>{t("now.noGameHint")}</div>
              </>
            )}

            {matchedGame ? (
              <div style={{ fontSize: 12, color: alvaTheme.emerald, marginTop: 2 }}>
                {t("now.matched", { title: matchedGame.title || matchedGame.game_id })}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: alvaTheme.accent, marginTop: 2 }}>
                {t("now.unmatched")}
              </div>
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

        {(runningApp || matchedGame) && (
          <>
            <PanelSectionRow>
              <ButtonItem layout="below" disabled={presenceBusy} onClick={() => void handleUpdatePresence()}>
                {t("now.presenceUpdate")}
              </ButtonItem>
            </PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem layout="below" disabled={presenceBusy} onClick={() => void handleClearPresence()}>
                {t("now.presenceClear")}
              </ButtonItem>
            </PanelSectionRow>
          </>
        )}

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
      </PanelSection>

      {matchedGame && (
        <>
          <PanelSection title={t("now.quickCheckIn")}>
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
    </>
  );
}
