import { useEffect, useState } from "react";
import { Router } from "@decky/ui";
import type { RunningSteamApp } from "../types";

interface AppLike {
  appid?: string | number;
  display_name?: string;
}

interface SteamWindowGlobals {
  SteamUIStore?: {
    MainRunningApp?: AppLike | null;
    RunningApps?: AppLike[];
    m_runningAppIDs?: number[];
  };
  appStore?: {
    GetAppOverviewByAppID?: (id: number) => { display_name?: string } | null;
  };
  SteamClient?: {
    GameSessions?: {
      RegisterForAppLifetimeNotifications?: (
        cb: (notification: { unAppID?: number; bRunning?: boolean }) => void,
      ) => { unregister?: () => void };
      RegisterForScreenshotNotification?: (
        cb: (notification: {
          unAppID?: number;
          strOperation?: string;
          details?: { nAppID?: number };
        }) => void,
      ) => { unregister?: () => void };
      RegisterForAchievementNotification?: (
        cb: (notification: { unAppID?: number }) => void,
      ) => { unregister?: () => void };
    };
    Screenshots?: {
      RegisterForScreenshotNotification?: (
        cb: (notification: {
          unAppID?: number;
          strOperation?: string;
          details?: { nAppID?: number };
        }) => void,
      ) => { unregister?: () => void };
    };
    Apps?: {
      RegisterForAchievementNotification?: (
        cb: (notification: { unAppID?: number }) => void,
      ) => { unregister?: () => void };
    };
  };
}

function lookupDisplayName(appid: string): string {
  try {
    const globals = window as unknown as SteamWindowGlobals;
    const numId = Number(appid);
    if (Number.isFinite(numId) && numId > 0) {
      const overview = globals.appStore?.GetAppOverviewByAppID?.(numId);
      const name = overview?.display_name?.trim();
      if (name) return name;
    }
  } catch {
    /* ignore */
  }
  return `Steam App ${appid}`;
}

function normalizeApp(app: AppLike | null | undefined): RunningSteamApp | null {
  if (!app || app.appid === undefined || app.appid === null) return null;
  const appid = String(app.appid).trim();
  if (!appid || appid === "0") return null;
  const rawName = typeof app.display_name === "string" ? app.display_name.trim() : "";
  return {
    appid,
    displayName: rawName || lookupDisplayName(appid),
  };
}

/**
 * Reads the currently running Steam/non-Steam app across multiple Steam Deck
 * Gaming Mode globals (Router.MainRunningApp, SteamUIStore.MainRunningApp,
 * SteamUIStore.RunningApps, and m_runningAppIDs) so detection stays reliable
 * across SteamOS updates and overlay switches.
 */
export function readMainRunningApp(): RunningSteamApp | null {
  try {
    const fromRouter = normalizeApp(Router?.MainRunningApp as AppLike | null | undefined);
    if (fromRouter) return fromRouter;

    const globals = window as unknown as SteamWindowGlobals;
    const uiStore = globals.SteamUIStore;
    if (!uiStore) return null;

    const fromMain = normalizeApp(uiStore.MainRunningApp);
    if (fromMain) return fromMain;

    if (Array.isArray(uiStore.RunningApps)) {
      for (const candidate of uiStore.RunningApps) {
        const normalized = normalizeApp(candidate);
        if (normalized) return normalized;
      }
    }

    if (Array.isArray(uiStore.m_runningAppIDs)) {
      for (const rawId of uiStore.m_runningAppIDs) {
        if (typeof rawId === "number" && rawId > 0) {
          const appid = String(rawId);
          return { appid, displayName: lookupDisplayName(appid) };
        }
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Subscribes to native SteamClient.GameSessions app launch/exit notifications.
 * Fires immediately when a game starts or exits even while the QAM is closed.
 */
export function subscribeAppLifetime(
  onChange: (app: RunningSteamApp | null) => void,
): () => void {
  try {
    const globals = window as unknown as SteamWindowGlobals;
    const register = globals.SteamClient?.GameSessions?.RegisterForAppLifetimeNotifications;
    if (typeof register !== "function") {
      return () => undefined;
    }
    const handle = register((notif) => {
      try {
        const numId = typeof notif?.unAppID === "number" ? notif.unAppID : 0;
        if (notif?.bRunning && numId > 0) {
          const appid = String(numId);
          const current = readMainRunningApp();
          const displayName =
            current && current.appid === appid ? current.displayName : lookupDisplayName(appid);
          onChange({ appid, displayName });
        } else {
          onChange(readMainRunningApp());
        }
      } catch {
        /* ignore callback error */
      }
    });
    return () => {
      try {
        handle?.unregister?.();
      } catch {
        /* ignore */
      }
    };
  } catch {
    return () => undefined;
  }
}

/**
 * Subscribes to native Steam screenshot captures (STEAM + R1) so AlvaDeck
 * can auto-upload new screenshots to Gamelog / active Check-in.
 */
export function subscribeScreenshotCaptured(onCaptured: (appid: string) => void): () => void {
  const handles: Array<{ unregister?: () => void } | undefined> = [];
  const cb = (notif: { unAppID?: number; strOperation?: string; details?: { nAppID?: number } }) => {
    try {
      if (notif?.strOperation && notif.strOperation !== "written") return;
      const numId =
        (typeof notif?.unAppID === "number" && notif.unAppID > 0 ? notif.unAppID : 0) ||
        (typeof notif?.details?.nAppID === "number" && notif.details.nAppID > 0
          ? notif.details.nAppID
          : 0);
      const appid = numId > 0 ? String(numId) : readMainRunningApp()?.appid ?? "";
      if (appid) onCaptured(appid);
    } catch {
      /* ignore callback error */
    }
  };
  try {
    const globals = window as unknown as SteamWindowGlobals;
    const regs = [
      globals.SteamClient?.Screenshots?.RegisterForScreenshotNotification,
      globals.SteamClient?.GameSessions?.RegisterForScreenshotNotification,
    ];
    for (const register of regs) {
      if (typeof register === "function") {
        try {
          handles.push(register(cb));
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
  return () => {
    for (const handle of handles) {
      try {
        handle?.unregister?.();
      } catch {
        /* ignore */
      }
    }
  };
}

/** Subscribes to native Steam achievement unlock notifications during a play session. */
export function subscribeAchievementUnlocked(onUnlocked: (appid: string) => void): () => void {
  const handles: Array<{ unregister?: () => void } | undefined> = [];
  const cb = (notif: { unAppID?: number }) => {
    try {
      const numId = typeof notif?.unAppID === "number" && notif.unAppID > 0 ? notif.unAppID : 0;
      const appid = numId > 0 ? String(numId) : readMainRunningApp()?.appid ?? "";
      onUnlocked(appid);
    } catch {
      /* ignore callback error */
    }
  };
  try {
    const globals = window as unknown as SteamWindowGlobals;
    const regs = [
      globals.SteamClient?.Apps?.RegisterForAchievementNotification,
      globals.SteamClient?.GameSessions?.RegisterForAchievementNotification,
    ];
    for (const register of regs) {
      if (typeof register === "function") {
        try {
          handles.push(register(cb));
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
  return () => {
    for (const handle of handles) {
      try {
        handle?.unregister?.();
      } catch {
        /* ignore */
      }
    }
  };
}

export function useRunningGame(pollMs = 3000): RunningSteamApp | null {
  const [running, setRunning] = useState<RunningSteamApp | null>(() => readMainRunningApp());

  useEffect(() => {
    const update = (next: RunningSteamApp | null) => {
      setRunning((prev) => {
        if (!prev && !next) return prev;
        if (prev && next && prev.appid === next.appid && prev.displayName === next.displayName) {
          return prev;
        }
        return next;
      });
    };

    const unsub = subscribeAppLifetime(update);
    const timer = setInterval(() => update(readMainRunningApp()), pollMs);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, [pollMs]);

  return running;
}
