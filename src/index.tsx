import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { definePlugin, toaster } from "@decky/api";
import { DialogButton, Focusable, PanelSection, PanelSectionRow, staticClasses } from "@decky/ui";
import { backend } from "./api/rpc";
import { gameCompanionCache } from "./cache/gameCompanionCache";
import { socialCache } from "./cache/socialCache";
import { AuthScreen } from "./components/AuthScreen";
import { BrandSymbol } from "./components/BrandMark";
import { NowPlayingTab } from "./components/NowPlayingTab";
import { ScreenshotsTab } from "./components/ScreenshotsTab";
import { SettingsTab } from "./components/SettingsTab";
import { SocialTab } from "./components/SocialTab";
import { SyncTab } from "./components/SyncTab";
import { createTranslator, resolveLocale } from "./i18n";
import { readSteamDeckHardwareHints } from "./steam/hardwareInfo";
import {
  readMainRunningApp,
  subscribeAchievementUnlocked,
  subscribeAppLifetime,
  subscribeScreenshotCaptured,
  useRunningGame,
} from "./steam/runningGame";
import { alvaTheme } from "./theme";
import type { PluginSettings, ResolvedGame, SessionState } from "./types";

type MainTab = "now" | "shots" | "sync" | "social" | "settings";

function AlvaDeckApp() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [activeTab, setActiveTab] = useState<MainTab>("now");
  const [matchedGame, setMatchedGame] = useState<ResolvedGame | null>(null);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const registeredConsoleForUserRef = useRef<string>("");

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
      gameCompanionCache.invalidate();
      setUnreadCount(0);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  // Automatically register this Steam Deck (and its private serial) in the
  // user's Alvanista Consoles collection once per authenticated account.
  useEffect(() => {
    if (!session?.authenticated || !session.me) {
      registeredConsoleForUserRef.current = "";
      return;
    }
    if (session.settings.auto_register_console === false) {
      return;
    }
    const accountKey = session.me.gamer_id || session.me.user_id || session.me.alva_id;
    if (!accountKey || registeredConsoleForUserRef.current === accountKey) {
      return;
    }
    registeredConsoleForUserRef.current = accountKey;
    let alive = true;
    void (async () => {
      try {
        const hw = await readSteamDeckHardwareHints();
        const res = await backend.registerDeckConsole(
          hw.serialNumber,
          hw.biosVersion,
          hw.osName,
          hw.hostname,
          false,
        );
        if (
          alive &&
          session.settings.show_toasts !== false &&
          (res.status === "created" || res.status === "updated_serial")
        ) {
          const consoleName = res.name || "Steam Deck";
          toaster.toast({
            title: "AlvaDeck",
            body:
              res.status === "updated_serial"
                ? t("settings.consoleToastUpdated", { name: consoleName })
                : t("settings.consoleToastAdded", { name: consoleName }),
            logo: <BrandSymbol size={24} />,
            duration: 4000,
          });
        }
      } catch {
        /* console collection registration is best-effort */
      }
    })();
    return () => {
      alive = false;
    };
  }, [
    session?.authenticated,
    session?.me,
    session?.settings.auto_register_console,
    session?.settings.show_toasts,
    t,
  ]);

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
 * Background bridge: forwards native SteamClient app lifetime events (plus a
 * lightweight fallback poll) to the Python backend's GameSessionMonitor.
 *
 * The actual delay timer, /proc SteamLaunch fallback, live presence, play
 * history sync, and deduplicated auto check-in run inside Decky Loader's
 * Python daemon (plugin_loader.service) so Steam CEF background timer
 * throttling never blocks check-ins while playing fullscreen.
 */
function startGameWatcher(): () => void {
  let lastReportedKey = "__uninitialized__";
  let consecutiveNullPolls = 0;
  let stopped = false;

  const flushToasts = async () => {
    if (stopped) return;
    try {
      const items = await backend.drainToastEvents();
      for (const item of items) {
        try {
          toaster.toast({
            title: item.title || "AlvaDeck",
            body: item.body,
            logo: <BrandSymbol size={24} />,
            duration: 4000,
          });
        } catch {
          /* ignore toaster error */
        }
      }
    } catch {
      /* ignore */
    }
  };

  const pushState = (app: { appid: string; displayName: string } | null, force = false) => {
    if (stopped) return;
    const appid = app?.appid ?? "";
    const name = app?.displayName ?? "";
    const key = `${appid}|${name}`;
    if (!force && key === lastReportedKey) return;
    lastReportedKey = key;
    void backend
      .reportRunningGame(appid, name)
      .then(() => flushToasts())
      .catch(() => {
        if (lastReportedKey === key) {
          lastReportedKey = "__retry__";
        }
      });
  };

  // Instant launch/exit notifications from SteamClient.GameSessions
  const unsubLifetime = subscribeAppLifetime((app) => {
    consecutiveNullPolls = 0;
    pushState(app, true);
  });

  // Auto-upload screenshots captured via STEAM + R1 when enabled in Settings
  const unsubScreenshot = subscribeScreenshotCaptured((appid) => {
    if (stopped) return;
    void backend
      .handleNewScreenshot(appid)
      .then(() => flushToasts())
      .catch(() => undefined);
  });

  // Track unlocked achievements during session so they sync automatically on exit
  const unsubAchievement = subscribeAchievementUnlocked((appid) => {
    if (stopped) return;
    void backend.recordAchievementUnlocked(appid).catch(() => undefined);
  });

  // Fallback poll (tolerates 1 transient null flicker during Proton handoffs) + toast drain
  const poll = () => {
    if (stopped) return;
    void flushToasts();
    const current = readMainRunningApp();
    if (!current) {
      consecutiveNullPolls += 1;
      if (lastReportedKey !== "|" && consecutiveNullPolls < 2) {
        return;
      }
      pushState(null);
      return;
    }
    consecutiveNullPolls = 0;
    pushState(current);
  };

  // Immediately report whatever is already running when Decky loads
  pushState(readMainRunningApp(), true);
  const timer = setInterval(poll, 10_000);

  return () => {
    stopped = true;
    unsubLifetime();
    unsubScreenshot();
    unsubAchievement();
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
