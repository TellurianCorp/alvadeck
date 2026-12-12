import { callable } from "@decky/api";
import { AlvaDeckError, unwrapRpc } from "./errors";
export { AlvaDeckError, unwrapRpc };
import type {
  AudioRecorderStatus,
  CheckInStatus,
  CheckInUploadResult,
  CloudSaveOverview,
  DeckConsoleRegistrationResult,
  DeviceAuthPollResponse,
  DeviceAuthStartResponse,
  GameCompanionData,
  GameSearchItem,
  GamelogAlbum,
  GamerItem,
  HistoryEntry,
  HistoryStats,
  HistoryStatus,
  LocalScreenshot,
  LocalVideoClip,
  NotificationItem,
  PluginSettings,
  ResolvedGame,
  RpcResponse,
  SessionState,
  TimelinePost,
  UpdateCheckInfo,
  Visibility,
} from "../types";

async function callBackend<T>(method: string, ...args: unknown[]): Promise<T> {
  const fn = callable<unknown[], RpcResponse<T>>(method);
  const res = await fn(...args);
  return unwrapRpc(res);
}

export const backend = {
  // Settings & Auth
  getSettings: () => callBackend<PluginSettings>("get_settings"),
  updateSettings: (patch: Partial<PluginSettings>) =>
    callBackend<PluginSettings>("update_settings", patch),
  setAppIdMapping: (steamAppId: string, gameId: string) =>
    callBackend<PluginSettings>("set_appid_mapping", steamAppId, gameId),
  reportRunningGame: (steamAppId = "", displayName = "") =>
    callBackend<{
      active_appid: string;
      active_name: string;
      game_id: string;
      elapsed_sec: number;
      presence_sent: boolean;
      history_sent: boolean;
      checkin_done: boolean;
      achievements_unlocked?: number;
    }>("report_running_game", steamAppId, displayName),
  recordAchievementUnlocked: (steamAppId = "") =>
    callBackend<{ count: number }>("record_achievement_unlocked", steamAppId),
  handleNewScreenshot: (steamAppId = "") =>
    callBackend<{ uploaded: boolean; mode?: string; checkin_updated?: boolean; filename?: string; reason?: string }>(
      "handle_new_screenshot",
      steamAppId,
    ),
  drainToastEvents: () =>
    callBackend<Array<{ kind: string; title: string; body: string }>>("drain_toast_events"),
  checkForUpdate: (force = false) =>
    callBackend<UpdateCheckInfo>("check_for_update", force),
  getSessionState: () => callBackend<SessionState>("get_session_state"),
  deviceAuthStart: (deviceName = "Steam Deck") =>
    callBackend<DeviceAuthStartResponse>("device_auth_start", deviceName),
  deviceAuthPoll: (deviceCode: string) =>
    callBackend<DeviceAuthPollResponse>("device_auth_poll", deviceCode),
  exchangeHandoffCode: (code: string) =>
    callBackend<{ authenticated: boolean }>("exchange_handoff_code", code),
  loginWithPassword: (identifier: string, password: string) =>
    callBackend<{ authenticated: boolean }>("login_with_password", identifier, password),
  saveSessionToken: (token: string) =>
    callBackend<{ authenticated: boolean }>("save_session_token", token),
  logout: () => callBackend<{ authenticated: boolean }>("logout"),
  registerDeckConsole: (
    serialNumber = "",
    biosVersion = "",
    osName = "",
    hostname = "",
    force = false,
  ) =>
    callBackend<DeckConsoleRegistrationResult>(
      "register_deck_console",
      serialNumber,
      biosVersion,
      osName,
      hostname,
      force,
    ),

  // Game resolution & Steam local files
  resolveSteamGame: (steamAppId: string, gameName = "") =>
    callBackend<ResolvedGame | null>("resolve_steam_game", steamAppId, gameName),
  searchGames: (query: string, limit = 10) =>
    callBackend<GameSearchItem[]>("search_games", query, limit),
  listLocalScreenshots: (steamAppId = "", limit = 24) =>
    callBackend<LocalScreenshot[]>("list_local_screenshots", steamAppId, limit),
  getScreenshotThumbnail: (thumbnailPath: string) =>
    callBackend<string | null>("get_screenshot_thumbnail", thumbnailPath),

  // Presence, History, Check-ins & Reviews
  setPlayingStatus: (gameId = "", gameTitle = "", customMessage = "", expiresInHours = 4) =>
    callBackend<unknown>("set_playing_status", gameId, gameTitle, customMessage, expiresInHours),
  clearMyStatus: () => callBackend<unknown>("clear_my_status"),
  upsertHistory: (
    gameId: string,
    status: HistoryStatus,
    gameTitle = "",
    playtimeMinutes: number | null = null,
    playtimeMode: "add" | "replace" | null = null,
    progress: number | null = null,
    source = "manual",
  ) =>
    callBackend<unknown>(
      "upsert_history",
      gameId,
      status,
      gameTitle,
      playtimeMinutes,
      playtimeMode,
      progress,
      source,
    ),
  getHistory: (status = "", limit = 20, offset = 0) =>
    callBackend<{ entries?: HistoryEntry[]; total?: number }>("get_history", status, limit, offset),
  getHistoryStats: () => callBackend<HistoryStats>("get_history_stats"),
  triggerSteamSync: () => callBackend<Record<string, unknown>>("trigger_steam_sync"),
  getCloudSaveOverview: () => callBackend<CloudSaveOverview>("get_cloud_save_overview"),
  registerDeckSaveDevice: (label = "Steam Deck") =>
    callBackend<{ id: string; label: string; client_kind: string; token_prefix: string }>(
      "register_deck_save_device",
      label,
    ),
  revokeSaveDevice: (deviceId: string) =>
    callBackend<{ revoked: boolean }>("revoke_save_device", deviceId),
  pairRetroArchNew: (configPath: string, label = "Steam Deck (RetroArch)") =>
    callBackend<{ device_id: string; label: string; path: string; backup: string }>(
      "pair_retroarch_new",
      configPath,
      label,
    ),
  pairRetroArchWithCode: (configPath: string, pairCode: string) =>
    callBackend<{ label: string; path: string; backup: string }>(
      "pair_retroarch_with_code",
      configPath,
      pairCode,
    ),
  createCheckIn: (
    gameId: string,
    status: CheckInStatus,
    comment = "",
    playtimeMin = 0,
    spoiler = false,
    gameTitle = "",
  ) => callBackend<unknown>("create_checkin", gameId, status, comment, playtimeMin, spoiler, gameTitle),
  autoCheckInGame: (
    gameId: string,
    gameTitle = "",
    gameCoverUrl = "",
    playtimeMin = 0,
  ) =>
    callBackend<{ created: boolean; reason?: string; checkin_id?: string }>(
      "auto_checkin_game",
      gameId,
      gameTitle,
      gameCoverUrl,
      playtimeMin,
    ),
  createReview: (
    gameId: string,
    title: string,
    body: string,
    locale = "pt",
    scores?: Record<string, number>,
  ) => callBackend<unknown>("create_review", gameId, title, body, locale, scores ?? null),
  createTip: (gameId: string, body: string, visibility: Visibility = "public") =>
    callBackend<unknown>("create_tip", gameId, body, visibility),
  getGameCompanion: (gameId: string) =>
    callBackend<GameCompanionData>("get_game_companion", gameId),

  // Gamelog (Screenshots, Notes, Audio, Videos, Albums) & Check-in Grouping
  listGamelogAlbums: (gameId: string) =>
    callBackend<GamelogAlbum[]>("list_gamelog_albums", gameId),
  createGamelogAlbum: (
    gameId: string,
    title: string,
    description = "",
    visibility: Visibility = "private",
  ) =>
    callBackend<GamelogAlbum>("create_gamelog_album", gameId, title, description, visibility),
  createGamelogNote: (
    gameId: string,
    body: string,
    title = "",
    visibility: Visibility = "private",
  ) => callBackend<unknown>("create_gamelog_note", gameId, body, title, visibility),
  audioStatus: () => callBackend<AudioRecorderStatus>("audio_status"),
  audioStart: () => callBackend<AudioRecorderStatus>("audio_start"),
  audioStop: () => callBackend<AudioRecorderStatus>("audio_stop"),
  audioDiscard: () => callBackend<AudioRecorderStatus>("audio_discard"),
  uploadGamelogAudio: (
    gameId: string,
    title = "",
    body = "",
    visibility: Visibility = "private",
  ) => callBackend<unknown>("upload_gamelog_audio", gameId, title, body, visibility),
  listLocalVideos: (limit = 20) => callBackend<LocalVideoClip[]>("list_local_videos", limit),
  uploadGamelogVideo: (
    gameId: string,
    filePath: string,
    caption = "",
    visibility: Visibility = "private",
    albumId = "",
    takenAt = "",
    shareToTimeline = false,
  ) =>
    callBackend<{ item?: { id?: string }; shared_post?: { post_id?: string } | null }>(
      "upload_gamelog_video",
      gameId,
      filePath,
      caption,
      visibility,
      albumId,
      takenAt,
      shareToTimeline,
    ),
  uploadScreenshotToGamelog: (
    gameId: string,
    filePath: string,
    caption = "",
    visibility: Visibility = "public",
    takenAt = "",
    shareToTimeline = false,
    shareText = "",
    albumId = "",
  ) =>
    callBackend<{
      item?: { id?: string };
      shared_post?: { post_id?: string } | null;
      checkin_updated?: boolean;
      checkin_id?: string | number;
    }>(
      "upload_screenshot_to_gamelog",
      gameId,
      filePath,
      caption,
      visibility,
      takenAt,
      shareToTimeline,
      shareText,
      albumId,
    ),
  uploadScreenshotsToCheckin: (
    filePaths: string[],
    caption = "",
    visibility: Visibility = "public",
    gameId = "",
    gameTitle = "",
    isSpoiler = false,
    groupIntoCheckin = true,
  ) =>
    callBackend<CheckInUploadResult>(
      "upload_screenshots_to_checkin",
      filePaths,
      caption,
      visibility,
      gameId,
      gameTitle,
      isSpoiler,
      groupIntoCheckin,
    ),
  uploadScreenshotToTimeline: (
    filePath: string,
    caption = "",
    visibility: Visibility = "public",
    gameId = "",
    gameTitle = "",
    isSpoiler = false,
    groupIntoCheckin = true,
  ) =>
    callBackend<CheckInUploadResult>(
      "upload_screenshot_to_timeline",
      filePath,
      caption,
      visibility,
      gameId,
      gameTitle,
      isSpoiler,
      groupIntoCheckin,
    ),

  // Social
  getHomeTimeline: (page = 1, pageSize = 12, scope = "") =>
    callBackend<{ items: TimelinePost[]; page: number; page_size: number; has_more: boolean }>(
      "get_home_timeline",
      page,
      pageSize,
      scope,
    ),
  toggleLike: (targetType: string, targetId: string) =>
    callBackend<{ liked: boolean; count: number }>("toggle_like", targetType, targetId),
  createComment: (targetType: string, targetId: string, body: string) =>
    callBackend<unknown>("create_comment", targetType, targetId, body),
  repostPost: (postId: string) =>
    callBackend<{ id?: string; post_id?: string }>("repost_post", postId),
  listGamers: (onlineOnly = false, page = 1, pageSize = 30) =>
    callBackend<{ items?: GamerItem[]; total?: number }>("list_gamers", onlineOnly, page, pageSize),
  listNotifications: (page = 1, pageSize = 20) =>
    callBackend<{ items?: NotificationItem[]; unread?: number }>(
      "list_notifications",
      page,
      pageSize,
    ),
  getUnreadNotificationsCount: () => callBackend<number>("get_unread_notifications_count"),
  markNotificationRead: (notificationId: string) =>
    callBackend<{ ok: boolean }>("mark_notification_read", notificationId),
  markAllNotificationsRead: () => callBackend<{ ok: boolean }>("mark_all_notifications_read"),
};
