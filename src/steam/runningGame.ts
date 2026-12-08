import { useEffect, useState } from "react";
import { Router } from "@decky/ui";
import type { RunningSteamApp } from "../types";

export function readMainRunningApp(): RunningSteamApp | null {
  try {
    const app = Router?.MainRunningApp as
      | { appid?: string | number; display_name?: string }
      | null
      | undefined;
    if (!app || !app.appid) return null;
    const appid = String(app.appid).trim();
    if (!appid || appid === "0") return null;
    return {
      appid,
      displayName: String(app.display_name || `Steam App ${appid}`).trim(),
    };
  } catch {
    return null;
  }
}

export function useRunningGame(pollMs = 3000): RunningSteamApp | null {
  const [running, setRunning] = useState<RunningSteamApp | null>(() => readMainRunningApp());

  useEffect(() => {
    const check = () => {
      const next = readMainRunningApp();
      setRunning((prev) => {
        if (!prev && !next) return prev;
        if (prev && next && prev.appid === next.appid && prev.displayName === next.displayName) {
          return prev;
        }
        return next;
      });
    };
    const timer = setInterval(check, pollMs);
    return () => clearInterval(timer);
  }, [pollMs]);

  return running;
}
