import { Navigation } from "@decky/ui";

/**
 * Looks up a Steam AppID's display name from Steam's in-memory appStore
 * when available (works for owned, wishlisted, or recently viewed apps).
 */
export function resolveSteamAppTitle(appId?: number): string | null {
  if (!appId || !Number.isFinite(appId)) return null;
  try {
    const store = (
      window as unknown as {
        appStore?: { GetAppOverviewByAppID?: (id: number) => { display_name?: string } | null };
      }
    ).appStore;
    return store?.GetAppOverviewByAppID?.(appId)?.display_name?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Opens a Steam Store page directly inside Steam Deck Gaming Mode's native
 * Store UI and closes the Quick Access Menu so the user lands right on the game.
 */
export function openInSteamDeckStore(storeUrl: string, appId?: number): void {
  try {
    Navigation.CloseSideMenus?.();
  } catch {
    /* ignore if side menu is already closed */
  }

  try {
    if (typeof Navigation.NavigateToSteamWeb === "function") {
      Navigation.NavigateToSteamWeb(storeUrl);
      return;
    }
  } catch {
    /* fall through to SteamClient / ExternalWeb */
  }

  try {
    const steamApps = (
      window as unknown as {
        SteamClient?: { Apps?: { ShowStore?: (id: number) => void } };
      }
    ).SteamClient?.Apps;
    if (appId && typeof steamApps?.ShowStore === "function") {
      steamApps.ShowStore(appId);
      return;
    }
  } catch {
    /* fall through to ExternalWeb */
  }

  try {
    Navigation.NavigateToExternalWeb?.(storeUrl);
  } catch {
    /* last resort no-op */
  }
}

/** Opens the native Steam Deck Store search for a game title when no AppID is known. */
export function openSteamStoreSearch(query: string): void {
  const clean = query.trim();
  if (!clean) return;
  const url = `https://store.steampowered.com/search/?term=${encodeURIComponent(clean)}`;
  openInSteamDeckStore(url);
}
