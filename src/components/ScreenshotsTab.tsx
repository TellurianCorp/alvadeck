import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ButtonItem,
  DialogButton,
  DropdownItem,
  Focusable,
  PanelSection,
  PanelSectionRow,
  TextField,
  ToggleField,
} from "@decky/ui";
import { AlvaDeckError, backend } from "../api/rpc";
import { alvaTheme } from "../theme";
import type {
  AudioRecorderStatus,
  GameSearchItem,
  GamelogAlbum,
  LocalScreenshot,
  LocalVideoClip,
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
  onSelectGame: (game: ResolvedGame) => void;
}

type GamelogSubTab = "shots" | "note" | "audio" | "video";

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

function formatDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${bytes} B`;
}

export function ScreenshotsTab({
  t,
  settings,
  runningApp,
  matchedGame,
  onSelectGame,
}: ScreenshotsTabProps) {
  const [subTab, setSubTab] = useState<GamelogSubTab>("shots");
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Shared game picker (when no game is currently matched)
  const [showGameSearch, setShowGameSearch] = useState<boolean>(false);
  const [gameQuery, setGameQuery] = useState<string>("");
  const [gameResults, setGameResults] = useState<GameSearchItem[]>([]);
  const [searchingGames, setSearchingGames] = useState<boolean>(false);

  // Screenshots state (multi-select)
  const [filterCurrent, setFilterCurrent] = useState<boolean>(Boolean(runningApp));
  const [shots, setShots] = useState<LocalScreenshot[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [previewId, setPreviewId] = useState<string>("");
  const [loadingShots, setLoadingShots] = useState<boolean>(false);

  const [target, setTarget] = useState<ScreenshotTarget>(settings.default_screenshot_target);
  const [shareToTimeline, setShareToTimeline] = useState<boolean>(settings.share_gamelog_by_default);
  const [visibility, setVisibility] = useState<Visibility>(settings.default_visibility);
  const [caption, setCaption] = useState<string>("");
  const [isSpoiler, setIsSpoiler] = useState<boolean>(false);
  const [uploadingShots, setUploadingShots] = useState<boolean>(false);

  // Gamelog Albums state (shared by Screenshots Gamelog + Videos)
  const [albums, setAlbums] = useState<GamelogAlbum[]>([]);
  const [selectedAlbumId, setSelectedAlbumId] = useState<string>("");
  const [showNewAlbum, setShowNewAlbum] = useState<boolean>(false);
  const [newAlbumTitle, setNewAlbumTitle] = useState<string>("");
  const [creatingAlbum, setCreatingAlbum] = useState<boolean>(false);

  // Written Note state
  const [noteTitle, setNoteTitle] = useState<string>("");
  const [noteBody, setNoteBody] = useState<string>("");
  const [noteVisibility, setNoteVisibility] = useState<Visibility>(settings.default_visibility);
  const [savingNote, setSavingNote] = useState<boolean>(false);

  // Audio Log state
  const [audioStatus, setAudioStatus] = useState<AudioRecorderStatus | null>(null);
  const [audioTitle, setAudioTitle] = useState<string>("");
  const [audioBody, setAudioBody] = useState<string>("");
  const [audioVisibility, setAudioVisibility] = useState<Visibility>(settings.default_visibility);
  const [audioBusy, setAudioBusy] = useState<boolean>(false);

  // Local Videos state
  const [videos, setVideos] = useState<LocalVideoClip[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState<string>("");
  const [videoCaption, setVideoCaption] = useState<string>("");
  const [videoVisibility, setVideoVisibility] = useState<Visibility>(settings.default_visibility);
  const [videoShare, setVideoShare] = useState<boolean>(settings.share_gamelog_by_default);
  const [loadingVideos, setLoadingVideos] = useState<boolean>(false);
  const [uploadingVideo, setUploadingVideo] = useState<boolean>(false);

  // Sync defaults if settings change in SettingsTab
  useEffect(() => {
    setTarget(settings.default_screenshot_target);
    setShareToTimeline(settings.share_gamelog_by_default);
    setVisibility(settings.default_visibility);
  }, [
    settings.default_screenshot_target,
    settings.share_gamelog_by_default,
    settings.default_visibility,
  ]);

  const previewShot = useMemo(
    () => shots.find((s) => s.id === previewId) ?? shots.find((s) => selectedIds.includes(s.id)) ?? null,
    [shots, previewId, selectedIds],
  );

  const selectedShots = useMemo(
    () => shots.filter((s) => selectedIds.includes(s.id)),
    [shots, selectedIds],
  );

  // Resolve the active game ID for albums / note / audio / video
  const albumContextGameId = useMemo(() => {
    if (subTab === "shots" && previewShot) {
      const sid = shotGameId(previewShot, runningApp, matchedGame);
      if (sid) return sid;
    }
    return matchedGame?.game_id ?? "";
  }, [subTab, previewShot, runningApp, matchedGame]);

  const loadScreenshots = useCallback(async () => {
    setLoadingShots(true);
    setFeedback(null);
    try {
      const appFilter = filterCurrent && runningApp ? runningApp.appid : "";
      const rawList = await backend.listLocalScreenshots(appFilter, 24);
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
        setSelectedIds((prev) => {
          const kept = prev.filter((id) => list.some((s) => s.id === id));
          return kept.length > 0 ? kept : [list[0].id];
        });
        setPreviewId((prev) => (list.some((s) => s.id === prev) ? prev : list[0].id));
      } else {
        setSelectedIds([]);
        setPreviewId("");
      }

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
      setLoadingShots(false);
    }
  }, [filterCurrent, runningApp, t]);

  useEffect(() => {
    if (subTab === "shots") {
      void loadScreenshots();
    }
  }, [subTab, loadScreenshots]);

  // Load Gamelog albums when game changes
  useEffect(() => {
    if (!albumContextGameId) {
      setAlbums([]);
      setSelectedAlbumId("");
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const list = await backend.listGamelogAlbums(albumContextGameId);
        if (alive) {
          setAlbums(list);
          setSelectedAlbumId((prev) => (list.some((a) => a.id === prev) ? prev : ""));
        }
      } catch {
        if (alive) setAlbums([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [albumContextGameId]);

  // Poll audio recorder status on Audio tab
  const refreshAudioStatus = useCallback(async () => {
    try {
      const st = await backend.audioStatus();
      setAudioStatus(st);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (subTab !== "audio") return;
    void refreshAudioStatus();
  }, [subTab, refreshAudioStatus]);

  useEffect(() => {
    if (subTab !== "audio" || !audioStatus?.recording) return;
    const timer = setInterval(() => {
      void refreshAudioStatus();
    }, 1000);
    return () => clearInterval(timer);
  }, [subTab, audioStatus?.recording, refreshAudioStatus]);

  // Load local videos when entering Video tab
  const loadVideos = useCallback(async () => {
    setLoadingVideos(true);
    setFeedback(null);
    try {
      const list = await backend.listLocalVideos(20);
      setVideos(list);
      if (list.length > 0) {
        setSelectedVideoId((prev) => (list.some((v) => v.id === prev) ? prev : list[0].id));
      } else {
        setSelectedVideoId("");
      }
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setLoadingVideos(false);
    }
  }, [t]);

  useEffect(() => {
    if (subTab === "video") {
      void loadVideos();
    }
  }, [subTab, loadVideos]);

  const toggleShotSelection = (shot: LocalScreenshot) => {
    setPreviewId(shot.id);
    setSelectedIds((prev) => {
      if (prev.includes(shot.id)) {
        // Keep at least one selected or allow deselecting down to 0
        return prev.filter((id) => id !== shot.id);
      }
      return [...prev, shot.id];
    });
  };

  const handleSearchGames = async () => {
    const q = gameQuery.trim();
    if (!q) return;
    setSearchingGames(true);
    try {
      const list = await backend.searchGames(q, 6);
      setGameResults(list);
    } catch {
      setGameResults([]);
    } finally {
      setSearchingGames(false);
    }
  };

  const handleCreateAlbum = async () => {
    const title = newAlbumTitle.trim();
    if (!albumContextGameId || !title) return;
    setCreatingAlbum(true);
    setFeedback(null);
    try {
      const created = await backend.createGamelogAlbum(
        albumContextGameId,
        title,
        "",
        subTab === "video" ? videoVisibility : visibility,
      );
      setAlbums((prev) => [created, ...prev]);
      setSelectedAlbumId(created.id);
      setNewAlbumTitle("");
      setShowNewAlbum(false);
      setFeedback({ kind: "ok", text: t("gamelog.albumCreated") });
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setCreatingAlbum(false);
    }
  };

  const handleUploadShots = async () => {
    if (selectedShots.length === 0) return;
    setUploadingShots(true);
    setFeedback(null);
    try {
      // Resolve game_id per unique steam_appid
      const resolvedByApp: Record<string, { gameId: string; title: string }> = {};
      for (const shot of selectedShots) {
        if (resolvedByApp[shot.steam_appid]) continue;
        let gid = shotGameId(shot, runningApp, matchedGame);
        let gtitle = shot.game_name;
        if (!gid) {
          const resolved = await backend
            .resolveSteamGame(shot.steam_appid, shot.game_name)
            .catch(() => null);
          if (resolved?.game_id) {
            gid = resolved.game_id;
            if (resolved.title) gtitle = resolved.title;
          }
        }
        resolvedByApp[shot.steam_appid] = { gameId: gid, title: gtitle };
      }

      if (target === "gamelog") {
        const canShare = shareToTimeline && visibility !== "private";
        let groupedInCheckin = false;
        for (const shot of selectedShots) {
          const info = resolvedByApp[shot.steam_appid];
          if (!info?.gameId) {
            setFeedback({ kind: "err", text: t("shots.needGameForGamelog") });
            return;
          }
          const res = await backend.uploadScreenshotToGamelog(
            info.gameId,
            shot.file_path,
            caption,
            visibility,
            shot.taken_at,
            canShare,
            caption,
            selectedAlbumId,
          );
          if (res.checkin_updated) {
            groupedInCheckin = true;
          }
        }
        setCaption("");
        setFeedback({
          kind: "ok",
          text: groupedInCheckin
            ? t("shots.uploadedGamelogCheckin", { count: selectedShots.length })
            : selectedShots.length > 1
              ? t("shots.uploadedGamelogCount", { count: selectedShots.length })
              : canShare
                ? t("shots.uploadedGamelogShared")
                : t("shots.uploadedGamelog"),
        });
      } else {
        // Direct post -> group images by game inside the same check-in post
        const groups = new Map<string, { gameId: string; title: string; paths: string[] }>();
        for (const shot of selectedShots) {
          const info = resolvedByApp[shot.steam_appid] ?? { gameId: "", title: shot.game_name };
          const key = info.gameId || `__unmatched_${shot.steam_appid}`;
          const existing = groups.get(key);
          if (existing) {
            existing.paths.push(shot.file_path);
          } else {
            groups.set(key, {
              gameId: info.gameId,
              title: info.title,
              paths: [shot.file_path],
            });
          }
        }

        let lastMode: "checkin_updated" | "checkin_created" | "timeline_post" = "timeline_post";
        for (const group of groups.values()) {
          const res = await backend.uploadScreenshotsToCheckin(
            group.paths,
            caption,
            visibility,
            group.gameId,
            group.title,
            isSpoiler,
            true,
          );
          lastMode = res.mode;
        }
        setCaption("");
        setIsSpoiler(false);
        if (lastMode === "checkin_updated") {
          setFeedback({
            kind: "ok",
            text: t("shots.uploadedCheckinUpdated", { count: selectedShots.length }),
          });
        } else if (lastMode === "checkin_created") {
          setFeedback({
            kind: "ok",
            text: t("shots.uploadedCheckinCreated", { count: selectedShots.length }),
          });
        } else {
          setFeedback({ kind: "ok", text: t("shots.uploadedTimeline") });
        }
      }
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setUploadingShots(false);
    }
  };

  const handleSaveNote = async () => {
    if (!matchedGame?.game_id) {
      setFeedback({ kind: "err", text: t("shots.needGameForGamelog") });
      return;
    }
    if (!noteBody.trim()) return;
    setSavingNote(true);
    setFeedback(null);
    try {
      await backend.createGamelogNote(
        matchedGame.game_id,
        noteBody.trim(),
        noteTitle.trim(),
        noteVisibility,
      );
      setNoteTitle("");
      setNoteBody("");
      setFeedback({ kind: "ok", text: t("gamelog.noteSaved") });
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setSavingNote(false);
    }
  };

  const handleAudioStart = async () => {
    setAudioBusy(true);
    setFeedback(null);
    try {
      const st = await backend.audioStart();
      setAudioStatus(st);
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setAudioBusy(false);
    }
  };

  const handleAudioStop = async () => {
    setAudioBusy(true);
    setFeedback(null);
    try {
      const st = await backend.audioStop();
      setAudioStatus(st);
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setAudioBusy(false);
    }
  };

  const handleAudioDiscard = async () => {
    setAudioBusy(true);
    setFeedback(null);
    try {
      const st = await backend.audioDiscard();
      setAudioStatus(st);
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setAudioBusy(false);
    }
  };

  const handleUploadAudio = async () => {
    if (!matchedGame?.game_id) {
      setFeedback({ kind: "err", text: t("shots.needGameForGamelog") });
      return;
    }
    setAudioBusy(true);
    setFeedback(null);
    try {
      await backend.uploadGamelogAudio(
        matchedGame.game_id,
        audioTitle.trim(),
        audioBody.trim(),
        audioVisibility,
      );
      setAudioTitle("");
      setAudioBody("");
      await refreshAudioStatus();
      setFeedback({ kind: "ok", text: t("gamelog.audioSaved") });
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setAudioBusy(false);
    }
  };

  const selectedVideo = videos.find((v) => v.id === selectedVideoId) ?? null;

  const handleUploadVideo = async () => {
    if (!matchedGame?.game_id) {
      setFeedback({ kind: "err", text: t("shots.needGameForGamelog") });
      return;
    }
    if (!selectedVideo) return;
    setUploadingVideo(true);
    setFeedback(null);
    try {
      const canShare = videoShare && videoVisibility !== "private";
      await backend.uploadGamelogVideo(
        matchedGame.game_id,
        selectedVideo.file_path,
        videoCaption.trim(),
        videoVisibility,
        selectedAlbumId,
        selectedVideo.taken_at,
        canShare,
      );
      setVideoCaption("");
      setFeedback({
        kind: "ok",
        text: canShare ? t("gamelog.videoSavedShared") : t("gamelog.videoSaved"),
      });
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setUploadingVideo(false);
    }
  };

  const pillStyle = (active: boolean) => ({
    flex: 1,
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

  const actionBtnStyle = (variant: "default" | "primary" | "danger" = "default") => ({
    flex: 1,
    minWidth: 0,
    padding: "7px 8px",
    borderRadius: 6,
    border: `1px solid ${
      variant === "primary"
        ? alvaTheme.brand
        : variant === "danger"
          ? alvaTheme.danger
          : alvaTheme.border
    }`,
    background:
      variant === "primary"
        ? alvaTheme.brandDark
        : variant === "danger"
          ? "rgba(239, 68, 68, 0.16)"
          : alvaTheme.surface2,
    color: alvaTheme.text,
    fontSize: 11,
    fontWeight: 600,
    textAlign: "center" as const,
  });

  const albumOptions = [
    { data: "", label: t("gamelog.noAlbum") },
    ...albums.map((a) => ({
      data: a.id,
      label: typeof a.item_count === "number" ? `${a.title} (${a.item_count})` : a.title,
    })),
  ];

  const renderGameBanner = () => (
    <>
      <PanelSectionRow>
        <div
          style={{
            background: alvaTheme.surface,
            borderRadius: 8,
            border: `1px solid ${matchedGame ? alvaTheme.brand : alvaTheme.border}`,
            padding: "8px 10px",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <div style={{ fontSize: 10, color: alvaTheme.textMuted, textTransform: "uppercase" }}>
            {t("gamelog.targetGame")}
          </div>
          <div style={{ fontSize: 13, fontWeight: 700, color: alvaTheme.text }}>
            {matchedGame ? matchedGame.title : t("gamelog.noGameSelected")}
          </div>
          <Focusable style={{ display: "flex", gap: 6 }} flow-children="horizontal">
            <DialogButton
              style={actionBtnStyle("default")}
              onClick={() => setShowGameSearch((v) => !v)}
            >
              {matchedGame ? t("gamelog.changeGame") : t("gamelog.selectGame")}
            </DialogButton>
          </Focusable>
        </div>
      </PanelSectionRow>

      {showGameSearch && (
        <>
          <PanelSectionRow>
            <TextField
              label={t("now.searchPlaceholder")}
              value={gameQuery}
              onChange={(e) => setGameQuery(e.target.value)}
            />
          </PanelSectionRow>
          <PanelSectionRow>
            <ButtonItem
              layout="below"
              disabled={searchingGames || !gameQuery.trim()}
              onClick={() => void handleSearchGames()}
            >
              {searchingGames ? t("common.loading") : t("now.searchAction")}
            </ButtonItem>
          </PanelSectionRow>
          {gameResults.map((g) => (
            <PanelSectionRow key={g.game_id}>
              <ButtonItem
                layout="below"
                description={g.release_year ? String(g.release_year) : undefined}
                onClick={() => {
                  onSelectGame({
                    game_id: g.game_id,
                    title: g.title,
                    cover_url: g.cover_url,
                    source: "manual",
                  });
                  setShowGameSearch(false);
                  setGameResults([]);
                  setGameQuery("");
                }}
              >
                {g.title}
              </ButtonItem>
            </PanelSectionRow>
          ))}
        </>
      )}
    </>
  );

  const renderAlbumControls = () => {
    if (!albumContextGameId) return null;
    return (
      <>
        <PanelSectionRow>
          <DropdownItem
            label={t("gamelog.album")}
            rgOptions={albumOptions}
            selectedOption={selectedAlbumId}
            onChange={(opt) => setSelectedAlbumId(String(opt.data))}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <Focusable style={{ display: "flex", gap: 6, width: "100%" }} flow-children="horizontal">
            <DialogButton
              style={actionBtnStyle("default")}
              onClick={() => setShowNewAlbum((v) => !v)}
            >
              {showNewAlbum ? t("gamelog.cancelAlbum") : t("gamelog.newAlbum")}
            </DialogButton>
          </Focusable>
        </PanelSectionRow>
        {showNewAlbum && (
          <>
            <PanelSectionRow>
              <TextField
                label={t("gamelog.albumTitle")}
                value={newAlbumTitle}
                onChange={(e) => setNewAlbumTitle(e.target.value)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem
                layout="below"
                disabled={creatingAlbum || !newAlbumTitle.trim()}
                onClick={() => void handleCreateAlbum()}
              >
                {creatingAlbum ? t("common.loading") : t("gamelog.createAlbum")}
              </ButtonItem>
            </PanelSectionRow>
          </>
        )}
      </>
    );
  };

  return (
    <PanelSection title={t("gamelog.title")}>
      {/* Sub-navigation pills */}
      <PanelSectionRow>
        <Focusable style={{ display: "flex", gap: 4, width: "100%" }} flow-children="horizontal">
          <DialogButton
            style={pillStyle(subTab === "shots")}
            onClick={() => {
              setSubTab("shots");
              setFeedback(null);
            }}
          >
            {t("gamelog.tab.shots")}
          </DialogButton>
          <DialogButton
            style={pillStyle(subTab === "note")}
            onClick={() => {
              setSubTab("note");
              setFeedback(null);
            }}
          >
            {t("gamelog.tab.note")}
          </DialogButton>
          <DialogButton
            style={pillStyle(subTab === "audio")}
            onClick={() => {
              setSubTab("audio");
              setFeedback(null);
            }}
          >
            {t("gamelog.tab.audio")}
          </DialogButton>
          <DialogButton
            style={pillStyle(subTab === "video")}
            onClick={() => {
              setSubTab("video");
              setFeedback(null);
            }}
          >
            {t("gamelog.tab.video")}
          </DialogButton>
        </Focusable>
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

      {/* ── SCREENSHOTS SUB-TAB ─────────────────────────────────────── */}
      {subTab === "shots" && (
        <>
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
            <ButtonItem
              layout="below"
              disabled={loadingShots}
              onClick={() => void loadScreenshots()}
            >
              {loadingShots ? t("common.loading") : t("shots.refresh")}
            </ButtonItem>
          </PanelSectionRow>

          {shots.length === 0 && !loadingShots && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("shots.empty")}</div>
            </PanelSectionRow>
          )}

          {previewShot && (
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
                  {thumbs[previewShot.id] && (
                    <img
                      src={thumbs[previewShot.id]}
                      alt={previewShot.filename}
                      style={{
                        width: "100%",
                        borderRadius: 6,
                        objectFit: "cover",
                        maxHeight: 145,
                      }}
                    />
                  )}
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 700, color: alvaTheme.text }}>
                      {previewShot.game_name}
                    </div>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        padding: "2px 6px",
                        borderRadius: 4,
                        background: alvaTheme.brandDark,
                        color: alvaTheme.text,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {t("shots.selectedCount", { count: selectedShots.length })}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>
                    {formatShortDate(previewShot.taken_at)} · {previewShot.filename}
                  </div>
                  {selectedShots.length > 1 && (
                    <Focusable style={{ display: "flex", gap: 6 }} flow-children="horizontal">
                      <DialogButton
                        style={actionBtnStyle("default")}
                        onClick={() => setSelectedIds([previewShot.id])}
                      >
                        {t("shots.clearSelection")}
                      </DialogButton>
                    </Focusable>
                  )}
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

              {target === "timeline" && (
                <PanelSectionRow>
                  <div style={{ fontSize: 11, color: alvaTheme.textMuted, lineHeight: 1.35 }}>
                    {t("shots.checkinGroupHint")}
                  </div>
                </PanelSectionRow>
              )}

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

              {target === "gamelog" && renderAlbumControls()}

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
                <ButtonItem
                  layout="below"
                  disabled={uploadingShots || selectedShots.length === 0}
                  onClick={() => void handleUploadShots()}
                >
                  {uploadingShots
                    ? t("shots.uploading")
                    : selectedShots.length > 1
                      ? t("shots.uploadCount", { count: selectedShots.length })
                      : t("shots.upload")}
                </ButtonItem>
              </PanelSectionRow>
            </>
          )}

          {shots.length > 0 && (
            <PanelSectionRow>
              <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>
                {t("shots.multiSelectHint")}
              </div>
            </PanelSectionRow>
          )}

          {shots.slice(0, 14).map((shot) => {
            const isSelected = selectedIds.includes(shot.id);
            return (
              <PanelSectionRow key={shot.id}>
                <Focusable style={{ width: "100%" }}>
                  <DialogButton
                    onClick={() => toggleShotSelection(shot)}
                    style={{
                      width: "100%",
                      padding: "8px 10px",
                      borderRadius: 8,
                      border: `1px solid ${isSelected ? alvaTheme.brand : alvaTheme.border}`,
                      background: isSelected ? alvaTheme.brandDark : alvaTheme.surface,
                      color: alvaTheme.text,
                      textAlign: "left",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 700 }}>
                        {isSelected ? "☑ " : "☐ "}
                        {shot.game_name}
                      </span>
                      <span style={{ fontSize: 10, color: alvaTheme.textMuted }}>
                        {formatShortDate(shot.taken_at)}
                      </span>
                    </div>
                    <div style={{ fontSize: 10, color: alvaTheme.textMuted, marginTop: 2 }}>
                      {shot.filename}
                    </div>
                  </DialogButton>
                </Focusable>
              </PanelSectionRow>
            );
          })}
        </>
      )}

      {/* ── WRITTEN NOTE SUB-TAB ────────────────────────────────────── */}
      {subTab === "note" && (
        <>
          {renderGameBanner()}
          <PanelSectionRow>
            <TextField
              label={t("gamelog.noteTitle")}
              value={noteTitle}
              onChange={(e) => setNoteTitle(e.target.value)}
            />
          </PanelSectionRow>
          <PanelSectionRow>
            <TextField
              label={t("gamelog.noteBody")}
              value={noteBody}
              onChange={(e) => setNoteBody(e.target.value)}
            />
          </PanelSectionRow>
          <PanelSectionRow>
            <DropdownItem
              label={t("shots.visibility")}
              rgOptions={[
                { data: "private", label: t("shots.vis.private") },
                { data: "friends", label: t("shots.vis.friends") },
                { data: "public", label: t("shots.vis.public") },
              ]}
              selectedOption={noteVisibility}
              onChange={(opt) => setNoteVisibility(opt.data as Visibility)}
            />
          </PanelSectionRow>
          <PanelSectionRow>
            <ButtonItem
              layout="below"
              disabled={savingNote || !matchedGame?.game_id || !noteBody.trim()}
              onClick={() => void handleSaveNote()}
            >
              {savingNote ? t("shots.uploading") : t("gamelog.saveNote")}
            </ButtonItem>
          </PanelSectionRow>
        </>
      )}

      {/* ── AUDIO LOG SUB-TAB ───────────────────────────────────────── */}
      {subTab === "audio" && (
        <>
          {renderGameBanner()}
          {audioStatus && !audioStatus.supported ? (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.accent }}>
                {t("gamelog.audioUnsupported")}
              </div>
            </PanelSectionRow>
          ) : (
            <>
              <PanelSectionRow>
                <div
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    border: `1px solid ${
                      audioStatus?.recording ? alvaTheme.danger : alvaTheme.border
                    }`,
                    padding: 10,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 700, color: alvaTheme.text }}>
                      {audioStatus?.recording
                        ? `● ${t("gamelog.audioRecording")}`
                        : audioStatus?.has_recording
                          ? t("gamelog.audioReady")
                          : t("gamelog.audioIdle")}
                    </span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: alvaTheme.accent }}>
                      {formatDuration(audioStatus?.elapsed_sec ?? 0)} / 15:00
                    </span>
                  </div>

                  {audioStatus?.has_recording && !audioStatus.recording && (
                    <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>
                      audiolog.ogg · {formatFileSize(audioStatus.size_bytes)}
                    </div>
                  )}

                  <Focusable style={{ display: "flex", gap: 6 }} flow-children="horizontal">
                    {!audioStatus?.recording ? (
                      <DialogButton
                        style={actionBtnStyle("primary")}
                        disabled={audioBusy}
                        onClick={() => void handleAudioStart()}
                      >
                        {audioStatus?.has_recording
                          ? t("gamelog.audioReRecord")
                          : t("gamelog.audioStart")}
                      </DialogButton>
                    ) : (
                      <DialogButton
                        style={actionBtnStyle("danger")}
                        disabled={audioBusy}
                        onClick={() => void handleAudioStop()}
                      >
                        {t("gamelog.audioStop")}
                      </DialogButton>
                    )}

                    {audioStatus?.has_recording && !audioStatus.recording && (
                      <DialogButton
                        style={actionBtnStyle("danger")}
                        disabled={audioBusy}
                        onClick={() => void handleAudioDiscard()}
                      >
                        {t("gamelog.audioDiscard")}
                      </DialogButton>
                    )}
                  </Focusable>
                </div>
              </PanelSectionRow>

              <PanelSectionRow>
                <TextField
                  label={t("gamelog.audioTitle")}
                  value={audioTitle}
                  onChange={(e) => setAudioTitle(e.target.value)}
                />
              </PanelSectionRow>
              <PanelSectionRow>
                <TextField
                  label={t("gamelog.audioDescription")}
                  value={audioBody}
                  onChange={(e) => setAudioBody(e.target.value)}
                />
              </PanelSectionRow>
              <PanelSectionRow>
                <DropdownItem
                  label={t("shots.visibility")}
                  rgOptions={[
                    { data: "private", label: t("shots.vis.private") },
                    { data: "friends", label: t("shots.vis.friends") },
                    { data: "public", label: t("shots.vis.public") },
                  ]}
                  selectedOption={audioVisibility}
                  onChange={(opt) => setAudioVisibility(opt.data as Visibility)}
                />
              </PanelSectionRow>
              <PanelSectionRow>
                <ButtonItem
                  layout="below"
                  disabled={
                    audioBusy ||
                    !matchedGame?.game_id ||
                    !audioStatus?.has_recording ||
                    Boolean(audioStatus?.recording)
                  }
                  onClick={() => void handleUploadAudio()}
                >
                  {audioBusy ? t("shots.uploading") : t("gamelog.saveAudio")}
                </ButtonItem>
              </PanelSectionRow>
            </>
          )}
        </>
      )}

      {/* ── VIDEO CLIPS SUB-TAB ─────────────────────────────────────── */}
      {subTab === "video" && (
        <>
          {renderGameBanner()}
          <PanelSectionRow>
            <ButtonItem layout="below" disabled={loadingVideos} onClick={() => void loadVideos()}>
              {loadingVideos ? t("common.loading") : t("gamelog.refreshVideos")}
            </ButtonItem>
          </PanelSectionRow>

          {videos.length === 0 && !loadingVideos && (
            <PanelSectionRow>
              <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>
                {t("gamelog.emptyVideos")}
              </div>
            </PanelSectionRow>
          )}

          {selectedVideo && (
            <>
              <PanelSectionRow>
                <div
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    border: `1px solid ${alvaTheme.brand}`,
                    padding: "8px 10px",
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 700, color: alvaTheme.text }}>
                    {selectedVideo.filename}
                  </div>
                  <div style={{ fontSize: 11, color: alvaTheme.textMuted, marginTop: 2 }}>
                    {formatFileSize(selectedVideo.size_bytes)} ·{" "}
                    {formatShortDate(selectedVideo.taken_at)}
                  </div>
                </div>
              </PanelSectionRow>

              {renderAlbumControls()}

              <PanelSectionRow>
                <DropdownItem
                  label={t("shots.visibility")}
                  rgOptions={[
                    { data: "private", label: t("shots.vis.private") },
                    { data: "friends", label: t("shots.vis.friends") },
                    { data: "public", label: t("shots.vis.public") },
                  ]}
                  selectedOption={videoVisibility}
                  onChange={(opt) => setVideoVisibility(opt.data as Visibility)}
                />
              </PanelSectionRow>

              {videoVisibility !== "private" && (
                <PanelSectionRow>
                  <ToggleField
                    label={t("shots.shareToTimeline")}
                    checked={videoShare}
                    onChange={(v) => setVideoShare(v)}
                  />
                </PanelSectionRow>
              )}

              <PanelSectionRow>
                <TextField
                  label={t("shots.caption")}
                  value={videoCaption}
                  onChange={(e) => setVideoCaption(e.target.value)}
                />
              </PanelSectionRow>

              <PanelSectionRow>
                <ButtonItem
                  layout="below"
                  disabled={uploadingVideo || !matchedGame?.game_id}
                  onClick={() => void handleUploadVideo()}
                >
                  {uploadingVideo ? t("shots.uploading") : t("gamelog.uploadVideo")}
                </ButtonItem>
              </PanelSectionRow>
            </>
          )}

          {videos.slice(0, 12).map((clip) => {
            const active = clip.id === selectedVideoId;
            return (
              <PanelSectionRow key={clip.id}>
                <Focusable style={{ width: "100%" }}>
                  <DialogButton
                    onClick={() => setSelectedVideoId(clip.id)}
                    style={{
                      width: "100%",
                      padding: "8px 10px",
                      borderRadius: 8,
                      border: `1px solid ${active ? alvaTheme.brand : alvaTheme.border}`,
                      background: active ? alvaTheme.brandDark : alvaTheme.surface,
                      color: alvaTheme.text,
                      textAlign: "left",
                    }}
                  >
                    <div style={{ fontSize: 12, fontWeight: 700 }}>
                      {active ? "● " : ""}
                      {clip.filename}
                    </div>
                    <div style={{ fontSize: 10, color: alvaTheme.textMuted, marginTop: 2 }}>
                      {formatFileSize(clip.size_bytes)} · {formatShortDate(clip.taken_at)}
                    </div>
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
