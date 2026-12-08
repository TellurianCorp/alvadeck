import { useCallback, useEffect, useMemo, useState } from "react";
import { definePlugin } from "@decky/api";
import { DialogButton, Focusable, PanelSection, PanelSectionRow, staticClasses } from "@decky/ui";
import { backend } from "./api/rpc";
import { socialCache } from "./cache/socialCache";
import { AuthScreen } from "./components/AuthScreen";
import { BrandSymbol } from "./components/BrandMark";
import { NowPlayingTab } from "./components/NowPlayingTab";
import { ScreenshotsTab } from "./components/ScreenshotsTab";
import { SettingsTab } from "./components/SettingsTab";
import { SocialTab } from "./components/SocialTab";
import { SyncTab } from "./components/SyncTab";
import { createTranslator, resolveLocale } from "./i18n";
import { readMainRunningApp, useRunningGame } from "./steam/runningGame";
import { alvaTheme } from "./theme";
import type { PluginSettings, ResolvedGame, SessionState } from "./types";

type MainTab = "now" | "shots" | "sync" | "social" | "settings";

function AlvaDeckApp() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [activeTab, setActiveTab] = useState<MainTab>("now");
  const [matchedGame, setMatchedGame] = useState<ResolvedGame | null>(null);
  const [unreadCount, setUnreadCount] = useState<number>(0);

  const runningApp = useRunningGame(3000);

  const locale = useMemo(
    () => resolveLocale(session?.settings.language ?? "auto"),
    [session?.settings.language],
  );
  const t = useMemo(() => createTranslator(locale), [locale]);

  const refreshSession = useCallback(async () => {
    const state = await backend.getSessionState();
    setSession(state);
    if (state.authenticated) {
      try {
        const count = await backend.getUnreadNotificationsCount();
        setUnreadCount(count);
      } catch {
        /* ignore badge error */
      }
    } else {
      socialCache.clear();
      setUnreadCount(0);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  // Resolve the currently running Steam game against Alvanista's catalog
  useEffect(() => {
    if (!session?.authenticated || !runningApp) {
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const resolved = await backend.resolveSteamGame(runningApp.appid, runningApp.displayName);
        if (alive) {
          setMatchedGame(resolved);
        }
      } catch {
        if (alive) setMatchedGame(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [session?.authenticated, runningApp]);

  const handleSettingsUpdated = (next: PluginSettings) => {
    setSession((prev) => (prev ? { ...prev, settings: next } : prev));
  };

  if (!session) {
    return (
      <PanelSection>
        <PanelSectionRow>
          <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("common.loading")}</div>
        </PanelSectionRow>
      </PanelSection>
    );
  }

  if (!session.authenticated) {
    return (
      <AuthScreen
        t={t}
        expired={session.expired}
        onAuthenticated={refreshSession}
      />
    );
  }

  const tabs: Array<{ id: MainTab; label: string }> = [
    { id: "now", label: t("tabs.now") },
    { id: "shots", label: t("tabs.shots") },
    { id: "sync", label: t("tabs.sync") },
    { id: "social", label: unreadCount > 0 ? `${t("tabs.social")} (${unreadCount})` : t("tabs.social") },
    { id: "settings", label: t("tabs.settings") },
  ];

  return (
    <div>
      <PanelSection>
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
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <DialogButton
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  style={{
                    minWidth: 0,
                    padding: "6px 2px",
                    borderRadius: 6,
                    border: `1px solid ${active ? alvaTheme.brand : alvaTheme.border}`,
                    background: active ? alvaTheme.brand : alvaTheme.surface,
                    color: alvaTheme.text,
                    fontSize: 10,
                    fontWeight: 700,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {tab.label}
                </DialogButton>
              );
            })}
          </Focusable>
        </PanelSectionRow>
      </PanelSection>

      {activeTab === "now" && (
        <NowPlayingTab
          t={t}
          locale={locale}
          runningApp={runningApp}
          matchedGame={matchedGame}
          onSelectGame={setMatchedGame}
        />
      )}

      {activeTab === "shots" && (
        <ScreenshotsTab
          t={t}
          settings={session.settings}
          runningApp={runningApp}
          matchedGame={matchedGame}
          onSelectGame={setMatchedGame}
        />
      )}

      {activeTab === "sync" && <SyncTab t={t} />}

      {activeTab === "social" && (
        <SocialTab
          t={t}
          locale={locale}
          unreadCount={unreadCount}
          onUnreadCountChange={setUnreadCount}
        />
      )}

      {activeTab === "settings" && (
        <SettingsTab
          t={t}
          me={session.me}
          settings={session.settings}
          onSettingsUpdated={handleSettingsUpdated}
          onSignedOut={refreshSession}
        />
      )}
    </div>
  );
}

/**
 * Background monitor: keeps Alvanista live presence and play history in sync
 * as the player launches and closes games on Steam Deck, even while the Quick
 * Access Menu is closed.
 *
 * Automatic writes target only the play-history axis (history/upsert) and
 * never modify collection possession/ownership.
 */
function startGameWatcher(): () => void {
  let lastAppId: string | null = null;
  let sessionStartMs = 0;
  let autoCheckedInAppId: string | null = null;
  let lastAutoCheckProbeMs = 0;
  let resolvedSession: {
    appid: string;
    gameId: string;
    gameTitle: string;
    coverUrl: string;
  } | null = null;
  let stopped = false;
  let ticking = false;

  const tick = async () => {
    if (stopped || ticking) return;
    ticking = true;
    try {
      const current = readMainRunningApp();
      const currentId = current?.appid ?? null;

      // Case 1: Game changed (launched or closed)
      if (currentId !== lastAppId) {
        const prevId = lastAppId;
        lastAppId = currentId;
        sessionStartMs = current ? Date.now() : 0;
        autoCheckedInAppId = null;
        lastAutoCheckProbeMs = 0;
        resolvedSession = null;

        const state = await backend.getSessionState();
        if (!state.authenticated) return;

        if (current) {
          const resolved = await backend
            .resolveSteamGame(current.appid, current.displayName)
            .catch(() => null);
          const gameId = resolved?.game_id ?? "";
          const gameTitle = resolved?.title || current.displayName;
          const coverUrl = resolved?.cover_url ?? "";
          resolvedSession = { appid: current.appid, gameId, gameTitle, coverUrl };

          if (state.settings.auto_presence) {
            await backend.setPlayingStatus(gameId, gameTitle, "", 4).catch(() => undefined);
          }
          if (state.settings.auto_history_sync && gameId) {
            await backend
              .upsertHistory(gameId, "playing", gameTitle, null, null, null, "checkin")
              .catch(() => undefined);
          }
        } else if (prevId && state.settings.auto_presence) {
          await backend.clearMyStatus().catch(() => undefined);
        }
        return;
      }

      // Case 2: Same game still running — check if auto check-in delay has elapsed
      if (current && currentId && autoCheckedInAppId !== currentId && sessionStartMs > 0) {
        const now = Date.now();
        // Probe settings at most once every 30s while waiting for the delay threshold
        if (now - lastAutoCheckProbeMs < 30_000) {
          return;
        }
        lastAutoCheckProbeMs = now;

        const state = await backend.getSessionState();
        if (!state.authenticated || !state.settings.auto_checkin) {
          return;
        }
        const delayMin = Math.max(1, Math.min(60, Number(state.settings.auto_checkin_delay_min) || 5));
        const elapsedMs = now - sessionStartMs;
        if (elapsedMs < delayMin * 60_000) {
          return;
        }

        // Resolve game now if initial lookup didn't find a game_id yet
        let session = resolvedSession;
        if (!session || session.appid !== currentId || !session.gameId) {
          const resolved = await backend
            .resolveSteamGame(current.appid, current.displayName)
            .catch(() => null);
          session = {
            appid: current.appid,
            gameId: resolved?.game_id ?? "",
            gameTitle: resolved?.title || current.displayName,
            coverUrl: resolved?.cover_url ?? "",
          };
          resolvedSession = session;
        }

        autoCheckedInAppId = currentId;
        if (session.gameId) {
          const elapsedMin = Math.max(delayMin, Math.floor(elapsedMs / 60_000));
          await backend
            .autoCheckInGame(session.gameId, session.gameTitle, session.coverUrl, elapsedMin)
            .catch(() => undefined);
        }
      }
    } catch {
      /* background sync is best-effort */
    } finally {
      ticking = false;
    }
  };

  const timer = setInterval(() => void tick(), 5000);
  void tick();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export default definePlugin(() => {
  const stopWatcher = startGameWatcher();

  return {
    name: "AlvaDeck",
    titleView: (
      <div
        className={staticClasses.Title}
        style={{ display: "flex", alignItems: "center", gap: 8 }}
      >
        <BrandSymbol size={20} />
        <span>AlvaDeck</span>
      </div>
    ),
    content: <AlvaDeckApp />,
    icon: <BrandSymbol size={18} />,
    onDismount() {
      stopWatcher();
    },
  };
});
