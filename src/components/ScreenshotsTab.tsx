import { useCallback, useEffect, useState } from "react";
import {
  ButtonItem,
  DropdownItem,
  PanelSection,
  PanelSectionRow,
  TextField,
  ToggleField,
} from "@decky/ui";
import { AlvaDeckError, backend } from "../api/rpc";
import { alvaTheme } from "../theme";
import type {
  LocalScreenshot,
  PluginSettings,
  ResolvedGame,
  RunningSteamApp,
  ScreenshotTarget,
  Visibility,
} from "../types";
import { formatShortDate } from "../utils/text";

interface ScreenshotsTabProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  settings: PluginSettings;
  runningApp: RunningSteamApp | null;
  matchedGame: ResolvedGame | null;
}

function shotGameId(
  shot: LocalScreenshot,
  runningApp: RunningSteamApp | null,
  matchedGame: ResolvedGame | null,
): string {
  if (shot.game_id) return shot.game_id;
  if (matchedGame?.game_id && runningApp && shot.steam_appid === runningApp.appid) {
    return matchedGame.game_id;
  }
  return "";
}

function steamClientDisplayName(steamAppId: string): string | null {
  try {
    const store = (
      window as unknown as {
        appStore?: { GetAppOverviewByAppID?: (id: number) => { display_name?: string } | null };
      }
    ).appStore;
    const overview = store?.GetAppOverviewByAppID?.(Number(steamAppId));
    return overview?.display_name?.trim() || null;
  } catch {
    return null;
  }
}

export function ScreenshotsTab({ t, settings, runningApp, matchedGame }: ScreenshotsTabProps) {
  const [filterCurrent, setFilterCurrent] = useState<boolean>(Boolean(runningApp));
  const [shots, setShots] = useState<LocalScreenshot[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);

  const [target, setTarget] = useState<ScreenshotTarget>(settings.default_screenshot_target);
  const [shareToTimeline, setShareToTimeline] = useState<boolean>(settings.share_gamelog_by_default);
  const [visibility, setVisibility] = useState<Visibility>(settings.default_visibility);
  const [caption, setCaption] = useState<string>("");
  const [isSpoiler, setIsSpoiler] = useState<boolean>(false);

  const [uploading, setUploading] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadScreenshots = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const appFilter = filterCurrent && runningApp ? runningApp.appid : "";
      const rawList = await backend.listLocalScreenshots(appFilter, 20);
      const list = rawList.map((shot) => {
        if (!shot.game_name || shot.game_name === `Steam App ${shot.steam_appid}`) {
          const steamName = steamClientDisplayName(shot.steam_appid);
          if (steamName) {
            return { ...shot, game_name: steamName };
          }
        }
        return shot;
      });
      setShots(list);
      if (list.length > 0) {
        setSelectedId((prev) => (list.some((s) => s.id === prev) ? prev : list[0].id));
      } else {
        setSelectedId("");
      }

      // Load previews for the top 8 screenshots lazily
      const previewBatch = list.slice(0, 8);
      for (const shot of previewBatch) {
        try {
          const uri = await backend.getScreenshotThumbnail(shot.thumbnail_path);
          if (uri) {
            setThumbs((prev) => ({ ...prev, [shot.id]: uri }));
          }
        } catch {
          /* ignore preview error */
        }
      }
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setLoading(false);
    }
  }, [filterCurrent, runningApp, t]);

  useEffect(() => {
    void loadScreenshots();
  }, [loadScreenshots]);

  const selectedShot = shots.find((s) => s.id === selectedId) ?? null;

  const handleUpload = async () => {
    if (!selectedShot) return;
    setUploading(true);
    setFeedback(null);
    try {
      let targetGameId = shotGameId(selectedShot, runningApp, matchedGame);
      if (!targetGameId) {
        const resolved = await backend.resolveSteamGame(
          selectedShot.steam_appid,
          selectedShot.game_name,
        );
        if (resolved?.game_id) {
          targetGameId = resolved.game_id;
        }
      }

      if (target === "gamelog") {
        if (!targetGameId) {
          setFeedback({ kind: "err", text: t("shots.needGameForGamelog") });
          return;
        }
        const canShare = shareToTimeline && visibility !== "private";
        await backend.uploadScreenshotToGamelog(
          targetGameId,
          selectedShot.file_path,
          caption,
          visibility,
          selectedShot.taken_at,
          canShare,
          caption,
        );
        setCaption("");
        setFeedback({
          kind: "ok",
          text: canShare ? t("shots.uploadedGamelogShared") : t("shots.uploadedGamelog"),
        });
      } else {
        await backend.uploadScreenshotToTimeline(
          selectedShot.file_path,
          caption,
          visibility,
          targetGameId,
          isSpoiler,
        );
        setCaption("");
        setIsSpoiler(false);
        setFeedback({ kind: "ok", text: t("shots.uploadedTimeline") });
      }
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setUploading(false);
    }
  };

  return (
    <PanelSection title={t("shots.title")}>
      {runningApp && (
        <PanelSectionRow>
          <ToggleField
            label={t("shots.filterCurrent")}
            checked={filterCurrent}
            onChange={(val) => setFilterCurrent(val)}
          />
        </PanelSectionRow>
      )}

      <PanelSectionRow>
        <ButtonItem layout="below" disabled={loading} onClick={() => void loadScreenshots()}>
          {loading ? t("common.loading") : t("shots.refresh")}
        </ButtonItem>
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

      {shots.length === 0 && !loading && (
        <PanelSectionRow>
          <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("shots.empty")}</div>
        </PanelSectionRow>
      )}

      {selectedShot && (
        <>
          <PanelSectionRow>
            <div
              style={{
                background: alvaTheme.surface,
                borderRadius: 8,
                border: `1px solid ${alvaTheme.brand}`,
                padding: 8,
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              {thumbs[selectedShot.id] && (
                <img
                  src={thumbs[selectedShot.id]}
                  alt={selectedShot.filename}
                  style={{ width: "100%", borderRadius: 6, objectFit: "cover", maxHeight: 145 }}
                />
              )}
              <div style={{ fontSize: 13, fontWeight: 700, color: alvaTheme.text }}>
                {selectedShot.game_name}
              </div>
              <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>
                {formatShortDate(selectedShot.taken_at)} · {selectedShot.filename}
              </div>
            </div>
          </PanelSectionRow>

          <PanelSectionRow>
            <DropdownItem
              label={t("shots.destination")}
              rgOptions={[
                { data: "gamelog", label: t("shots.dest.gamelog") },
                { data: "timeline", label: t("shots.dest.timeline") },
              ]}
              selectedOption={target}
              onChange={(opt) => setTarget(opt.data as ScreenshotTarget)}
            />
          </PanelSectionRow>

          <PanelSectionRow>
            <DropdownItem
              label={t("shots.visibility")}
              rgOptions={[
                { data: "public", label: t("shots.vis.public") },
                { data: "friends", label: t("shots.vis.friends") },
                { data: "private", label: t("shots.vis.private") },
              ]}
              selectedOption={visibility}
              onChange={(opt) => setVisibility(opt.data as Visibility)}
            />
          </PanelSectionRow>

          {target === "gamelog" && visibility !== "private" && (
            <PanelSectionRow>
              <ToggleField
                label={t("shots.shareToTimeline")}
                checked={shareToTimeline}
                onChange={(v) => setShareToTimeline(v)}
              />
            </PanelSectionRow>
          )}

          {target === "timeline" && (
            <PanelSectionRow>
              <ToggleField
                label={t("shots.spoiler")}
                checked={isSpoiler}
                onChange={(v) => setIsSpoiler(v)}
              />
            </PanelSectionRow>
          )}

          <PanelSectionRow>
            <TextField
              label={t("shots.caption")}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
            />
          </PanelSectionRow>

          <PanelSectionRow>
            <ButtonItem layout="below" disabled={uploading} onClick={() => void handleUpload()}>
              {uploading ? t("shots.uploading") : t("shots.upload")}
            </ButtonItem>
          </PanelSectionRow>
        </>
      )}

      {shots.slice(0, 10).map((shot) => {
        const isSelected = shot.id === selectedId;
        return (
          <PanelSectionRow key={shot.id}>
            <ButtonItem
              layout="below"
              onClick={() => setSelectedId(shot.id)}
              description={`${formatShortDate(shot.taken_at)} · ${shot.filename}`}
            >
              {isSelected ? `● ${shot.game_name}` : shot.game_name}
            </ButtonItem>
          </PanelSectionRow>
        );
      })}
    </PanelSection>
  );
}
