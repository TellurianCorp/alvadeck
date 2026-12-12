export type Visibility = "public" | "friends" | "private";
export type ScreenshotTarget = "gamelog" | "timeline";
export type LanguageSetting = "auto" | "pt" | "en";
export type ResolvedLocale = "pt" | "en";

export type CheckInStatus = "playing" | "played" | "finished" | "replaying" | "dropped";
export type HistoryStatus =
  | "playing"
  | "played"
  | "finished"
  | "completed"
  | "abandoned"
  | "unplayed"
  | "backlog"
  | "want_to_play";

export interface PluginSettings {
  auto_presence: boolean;
  auto_history_sync: boolean;
  auto_checkin: boolean;
  auto_checkin_delay_min: number;
  auto_upload_screenshots: boolean;
  auto_sync_achievements: boolean;
  auto_register_console: boolean;
  show_toasts: boolean;
  default_visibility: Visibility;
  default_screenshot_target: ScreenshotTarget;
  share_gamelog_by_default: boolean;
  language: LanguageSetting;
  pc_platform_id: number;
  steam_userdata_dir: string;
  custom_appid_map: Record<string, string>;
}

export interface UserIdentity {
  user_id: string;
  alva_id: string;
  gamer_id: string;
  username: string;
  avatar_url: string;
  friends_count?: number;
  following_count?: number;
}

export interface SessionState {
  authenticated: boolean;
  me: UserIdentity | null;
  expired?: boolean;
  settings: PluginSettings;
}

export interface DeviceAuthStartResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

export interface DeviceAuthPollResponse {
  status: "pending" | "approved" | "expired";
  authenticated?: boolean;
}

export interface DeckConsoleRegistrationResult {
  status: "created" | "updated_serial" | "already_registered" | "disabled";
  entry_id?: string;
  name?: string;
  model_number?: string;
  has_serial: boolean;
  serial_masked?: string;
}

export interface ResolvedGame {
  game_id: string;
  title: string;
  cover_url: string;
  source: string;
}

export interface GameSearchItem {
  game_id: string;
  title: string;
  cover_url: string;
  steamdb_id: string;
  release_year?: number | null;
}

export interface RunningSteamApp {
  appid: string;
  displayName: string;
}

export interface LocalScreenshot {
  id: string;
  steam_appid: string;
  game_name: string;
  game_id?: string;
  file_path: string;
  thumbnail_path: string;
  filename: string;
  size_bytes: number;
  taken_at: string;
  mtime: number;
}

export interface GamelogAlbum {
  id: string;
  title: string;
  description?: string;
  visibility?: Visibility;
  item_count?: number;
}

export interface GameTipItem {
  id?: number | string;
  post_id?: string;
  content?: string;
  author_username?: string;
  author_avatar_url?: string;
  categories?: string[];
  helpful_count?: number;
  created_at?: string;
}

export interface GameGuideItem {
  id?: number | string;
  post_id?: string;
  title?: string;
  summary?: string;
  content?: string;
  author_username?: string;
  categories?: string[];
  helpful_count?: number;
  created_at?: string;
}

export interface GameReviewItem {
  id: string;
  author_name?: string;
  content?: Record<string, { title?: string; body?: string }>;
  scores?: {
    overall?: number;
    gameplay?: number;
    story?: number;
    music?: number;
    graphics?: number;
    accessibility?: number;
  };
  helpful_count?: number;
  created_at?: string;
}

export interface GamelogItemView {
  id: string;
  kind: "note" | "screenshot" | "video" | "audio";
  title?: string | null;
  body?: string | null;
  visibility?: Visibility;
  taken_at?: string | null;
  created_at?: string;
  media?: {
    content_type?: string;
    duration_ms?: number | null;
    urls?: {
      master?: string;
      w480?: string | null;
      w960?: string | null;
      poster?: string | null;
    };
  } | null;
}

export interface GamelogSummaryView {
  counts?: {
    note?: number;
    screenshot?: number;
    video?: number;
    audio?: number;
  };
  albums?: number;
  last_item_at?: string | null;
}

export interface GameCompanionData {
  game_id: string;
  tips: GameTipItem[];
  guides: GameGuideItem[];
  reviews: GameReviewItem[];
  gamelog_summary: GamelogSummaryView | null;
  gamelog_items: GamelogItemView[];
  feed: TimelinePost[];
}

export interface AudioRecorderStatus {
  supported: boolean;
  recording: boolean;
  elapsed_sec: number;
  has_recording: boolean;
  file_path: string;
  size_bytes: number;
}

export interface LocalVideoClip {
  id: string;
  file_path: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  taken_at: string;
  mtime: number;
}

export interface CheckInUploadResult {
  mode: "checkin_updated" | "checkin_created" | "timeline_post";
  checkin_id?: string;
  image_urls: string[];
  image_url: string;
}

export interface HistoryEntry {
  id: string;
  game_id: string;
  platform_id: number;
  platform_name?: string | null;
  game_title?: string | null;
  game_cover_url?: string | null;
  status: string;
  playtime_hours?: number;
  playtime_minutes?: number;
  progress?: number | null;
  updated_at?: string;
}

export interface HistoryStats {
  played?: number;
  finished?: number;
  playing?: number;
  queue?: number;
  lists?: number;
}

export type FeedScope = "following" | "discover";

export interface CheckinMediaItem {
  id: string;
  gamelog_item_id?: string;
  kind: "screenshot" | "video" | "audio" | "note";
  url?: string;
  poster_url?: string;
  title?: string;
  caption?: string;
  duration_ms?: number | null;
}

export interface UpdateCheckInfo {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_url: string;
  download_url: string;
}

export interface TimelinePost {
  id?: string;
  post_id?: string;
  actor_id?: string;
  actor_username?: string;
  actor_avatar_url?: string;
  user_id?: string;
  username?: string;
  author_username?: string;
  author_name?: string;
  avatar_url?: string;
  title?: string;
  summary?: string;
  content?: string;
  event_type?: string;
  post_type?: string;
  game_id?: string;
  game_title?: string;
  game_cover_url?: string;
  image_url?: string;
  community_name?: string;
  checkin_id?: string;
  checkin_status?: string;
  checkin_platform?: string;
  checkin_playtime_min?: number;
  review_scores?: {
    overall?: number;
  };
  is_spoiler?: boolean;
  is_nsfw?: boolean;
  comment_count?: number;
  repost_count?: number;
  viewer_repost_id?: string;
  checkin_media?: CheckinMediaItem[];
  created_at?: string;
  liked?: boolean;
  likes_count?: number;
  shared_post?: TimelinePost;
}

export interface GamerItem {
  friend_alva_id?: string;
  friend_gamer_id?: string;
  username: string;
  avatar?: string;
  activity?: {
    active?: boolean;
    status_type?: string;
    game_title?: string;
    custom_message?: string;
    platform?: string;
  };
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string;
  actor_username?: string;
  actor_avatar_url?: string;
  data?: Record<string, unknown> | null;
  is_read: boolean;
  created_at: string;
}

export interface SaveDevice {
  id: string;
  label: string;
  client_kind: string;
  token_prefix?: string;
  last_used_at?: string | null;
  created_at?: string;
}

export interface SaveQuota {
  used_bytes?: number;
  limit_bytes?: number;
  file_count?: number;
}

export interface RetroArchConfigInfo {
  path: string;
  kind: "flatpak" | "steam" | "native";
  cloud_sync_enabled: boolean;
  alvanista_configured: boolean;
}

export interface CloudSaveOverview {
  devices: SaveDevice[];
  quota: SaveQuota | null;
  entitled: boolean;
  this_deck_device_id?: string;
  retroarch_configs: RetroArchConfigInfo[];
  retroarch_running: boolean;
}

export interface RpcSuccess<T> {
  ok: true;
  data: T;
}

export interface RpcFailure {
  ok: false;
  status?: number;
  code?: string;
  error: string;
}

export type RpcResponse<T> = RpcSuccess<T> | RpcFailure;
