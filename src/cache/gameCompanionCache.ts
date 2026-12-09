import type { GameCompanionData } from "../types";

export const COMPANION_CACHE_TTL_MS = 3 * 60 * 1000;

interface CachedCompanion {
  data: GameCompanionData;
  updatedAt: number;
}

const byGameId = new Map<string, CachedCompanion>();

export const gameCompanionCache = {
  get(gameId: string): CachedCompanion | null {
    return byGameId.get(gameId) ?? null;
  },
  set(gameId: string, data: GameCompanionData, now = Date.now()): void {
    byGameId.set(gameId, { data, updatedAt: now });
  },
  isFresh(entry: CachedCompanion | null, now = Date.now()): boolean {
    if (!entry) return false;
    return now - entry.updatedAt < COMPANION_CACHE_TTL_MS;
  },
  invalidate(gameId?: string): void {
    if (gameId) byGameId.delete(gameId);
    else byGameId.clear();
  },
};
