export function stripHtml(raw: string | undefined | null): string {
  if (!raw) return "";
  return raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function truncateText(text: string, maxLen = 160): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function formatPlaytime(hours?: number, minutes?: number): string | null {
  const h = typeof hours === "number" && Number.isFinite(hours) ? Math.max(0, Math.floor(hours)) : 0;
  const m =
    typeof minutes === "number" && Number.isFinite(minutes) ? Math.max(0, Math.floor(minutes)) : 0;
  if (h === 0 && m === 0) return null;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

export function extractFirstImageUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const match = /<img[^>]+src=["'](https:\/\/[^"']+)["']/i.exec(raw);
  return match ? match[1] : null;
}

export function extractAllImageUrls(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const re = /<img[^>]+src=["'](https:\/\/[^"']+)["']/gi;
  const seen = new Set<string>();
  const urls: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const url = m[1];
    if (!seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  }
  return urls;
}

export interface SteamStoreLink {
  kind: "app" | "bundle" | "sub";
  id: string;
  appId?: number;
  label: string;
  storeUrl: string;
}

function prettifySteamSlug(rawSlug: string | undefined): string {
  if (!rawSlug) return "";
  try {
    const decoded = decodeURIComponent(rawSlug);
    return decoded.replace(/[_+]+/g, " ").replace(/\s+/g, " ").trim();
  } catch {
    return rawSlug.replace(/[_+]+/g, " ").replace(/\s+/g, " ").trim();
  }
}

function parseSteamUrl(
  rawUrl: string,
  anchorLabel?: string,
  fallbackGameTitle?: string,
): SteamStoreLink | null {
  const cleanedUrl = rawUrl.replace(/&amp;/gi, "&").trim();
  const appMatch =
    /^https?:\/\/(?:(?:store\.steampowered\.com|steamcommunity\.com)\/app|s\.team\/a)\/(\d+)(?:\/([^/?#]+))?/i.exec(
      cleanedUrl,
    );
  if (appMatch) {
    const id = appMatch[1];
    const appId = Number(id);
    const slugLabel = prettifySteamSlug(appMatch[2]);
    const cleanAnchor =
      anchorLabel && !/^https?:\/\//i.test(anchorLabel.trim()) ? anchorLabel.trim() : "";
    const label = cleanAnchor || slugLabel || fallbackGameTitle?.trim() || `Steam App ${id}`;
    return {
      kind: "app",
      id,
      appId: Number.isFinite(appId) ? appId : undefined,
      label,
      storeUrl: `https://store.steampowered.com/app/${id}/`,
    };
  }

  const bundleOrSub =
    /^https?:\/\/store\.steampowered\.com\/(bundle|sub)\/(\d+)(?:\/([^/?#]+))?/i.exec(cleanedUrl);
  if (bundleOrSub) {
    const kind = bundleOrSub[1].toLowerCase() as "bundle" | "sub";
    const id = bundleOrSub[2];
    const slugLabel = prettifySteamSlug(bundleOrSub[3]);
    const cleanAnchor =
      anchorLabel && !/^https?:\/\//i.test(anchorLabel.trim()) ? anchorLabel.trim() : "";
    const defaultLabel = kind === "bundle" ? `Steam Bundle ${id}` : `Steam Package ${id}`;
    return {
      kind,
      id,
      label: cleanAnchor || slugLabel || fallbackGameTitle?.trim() || defaultLabel,
      storeUrl: `https://store.steampowered.com/${kind}/${id}/`,
    };
  }

  return null;
}

/**
 * Extracts Steam Store game/bundle/package links from post HTML or plain text,
 * normalizing s.team/a/ and steamcommunity.com/app/ URLs to Steam Store URLs.
 */
export function extractSteamStoreLinks(
  raw: string | undefined | null,
  fallbackGameTitle?: string,
): SteamStoreLink[] {
  if (!raw) return [];
  const byKey = new Map<string, SteamStoreLink>();

  const upsert = (link: SteamStoreLink | null) => {
    if (!link) return;
    const key = `${link.kind}:${link.id}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, link);
      return;
    }
    const existingGeneric = /^Steam (?:App|Bundle|Package) \d+$/i.test(existing.label);
    const nextGeneric = /^Steam (?:App|Bundle|Package) \d+$/i.test(link.label);
    if (existingGeneric && !nextGeneric) {
      byKey.set(key, link);
    }
  };

  // 1. Scan HTML anchors first so human anchor labels take priority
  const anchorRe = /<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(raw)) !== null) {
    const href = m[1];
    const innerText = stripHtml(m[2]);
    upsert(parseSteamUrl(href, innerText, fallbackGameTitle));
  }

  // 2. Scan bare URLs in text or attributes
  const bareUrlRe =
    /https?:\/\/(?:store\.steampowered\.com\/(?:app|bundle|sub)\/\d+(?:\/[^\s"'<>)]*)?|steamcommunity\.com\/app\/\d+(?:\/[^\s"'<>)]*)?|s\.team\/a\/\d+)/gi;
  while ((m = bareUrlRe.exec(raw)) !== null) {
    const cleaned = m[0].replace(/[.,!?;:]+$/, "");
    upsert(parseSteamUrl(cleaned, undefined, fallbackGameTitle));
  }

  return Array.from(byKey.values());
}

export function formatShortDate(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
