import { useCallback, useEffect, useState } from "react";
import { ButtonItem, PanelSection, PanelSectionRow, TextField } from "@decky/ui";
import { AlvaDeckError, backend } from "../api/rpc";
import { alvaTheme } from "../theme";
import type {
  CloudSaveOverview,
  HistoryEntry,
  HistoryStats,
  HistoryStatus,
  RetroArchConfigInfo,
} from "../types";
import { formatPlaytime } from "../utils/text";

interface SyncTabProps {
  t: (key: string, params?: Record<string, string | number>) => string;
}

function formatBytes(bytes?: number): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function SyncTab({ t }: SyncTabProps) {
  const [stats, setStats] = useState<HistoryStats | null>(null);
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [cloud, setCloud] = useState<CloudSaveOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [busyGameId, setBusyGameId] = useState<string>("");
  const [busyCloud, setBusyCloud] = useState<boolean>(false);
  const [pairCode, setPairCode] = useState<string>("");
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [statsRes, histRes, cloudRes] = await Promise.all([
        backend.getHistoryStats().catch(() => null),
        backend.getHistory("", 12, 0).catch(() => ({ entries: [] })),
        backend.getCloudSaveOverview().catch(() => null),
      ]);
      setStats(statsRes);
      setEntries(histRes?.entries ?? []);
      setCloud(cloudRes);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSteamSync = async () => {
    setSyncing(true);
    setFeedback(null);
    try {
      await backend.triggerSteamSync();
      setFeedback({ kind: "ok", text: t("sync.syncDone") });
      await loadData();
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleQuickStatus = async (entry: HistoryEntry, nextStatus: HistoryStatus) => {
    setBusyGameId(entry.game_id);
    setFeedback(null);
    try {
      await backend.upsertHistory(
        entry.game_id,
        nextStatus,
        entry.game_title ?? "",
        null,
        null,
        null,
        "manual",
      );
      setFeedback({ kind: "ok", text: t("sync.updated") });
      await loadData();
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setBusyGameId("");
    }
  };

  const handlePairRetroArch = async (cfg: RetroArchConfigInfo) => {
    setBusyCloud(true);
    setFeedback(null);
    try {
      if (pairCode.trim()) {
        await backend.pairRetroArchWithCode(cfg.path, pairCode.trim());
        setPairCode("");
      } else {
        await backend.pairRetroArchNew(cfg.path, `Steam Deck (${cfg.kind})`);
      }
      setFeedback({ kind: "ok", text: t("cloudSave.pairedOk") });
      await loadData();
    } catch (err) {
      if (err instanceof AlvaDeckError && err.status === 402) {
        setFeedback({ kind: "err", text: t("cloudSave.planRequired") });
      } else if (err instanceof AlvaDeckError && err.code === "retroarch_running") {
        setFeedback({ kind: "err", text: t("cloudSave.closeRetroArch") });
      } else {
        setFeedback({
          kind: "err",
          text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
        });
      }
    } finally {
      setBusyCloud(false);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    setBusyCloud(true);
    setFeedback(null);
    try {
      await backend.revokeSaveDevice(deviceId);
      setFeedback({ kind: "ok", text: t("cloudSave.revoked") });
      await loadData();
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
      });
    } finally {
      setBusyCloud(false);
    }
  };

  const handleRegisterDeck = async () => {
    setBusyCloud(true);
    setFeedback(null);
    try {
      await backend.registerDeckSaveDevice("Steam Deck");
      setFeedback({ kind: "ok", text: t("cloudSave.deckRegistered") });
      await loadData();
    } catch (err) {
      if (err instanceof AlvaDeckError && err.status === 402) {
        setFeedback({ kind: "err", text: t("cloudSave.planRequired") });
      } else {
        setFeedback({
          kind: "err",
          text: err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"),
        });
      }
    } finally {
      setBusyCloud(false);
    }
  };

  // Render only stats actually returned by the server (never invent 0s).
  const statCells: Array<{ label: string; value: number }> = [];
  if (typeof stats?.playing === "number") statCells.push({ label: t("sync.stat.playing"), value: stats.playing });
  if (typeof stats?.played === "number") statCells.push({ label: t("sync.stat.played"), value: stats.played });
  if (typeof stats?.finished === "number") statCells.push({ label: t("sync.stat.finished"), value: stats.finished });
  if (typeof stats?.queue === "number") statCells.push({ label: t("sync.stat.queue"), value: stats.queue });

  const usedLabel = formatBytes(cloud?.quota?.used_bytes);
  const limitLabel = formatBytes(cloud?.quota?.limit_bytes);

  return (
    <>
      <PanelSection title={t("sync.title")}>
        <PanelSectionRow>
          <ButtonItem layout="below" disabled={syncing} onClick={() => void handleSteamSync()}>
            {syncing ? t("sync.syncing") : t("sync.steamSyncBtn")}
          </ButtonItem>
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

        {statCells.length > 0 && (
          <PanelSectionRow>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 6,
              }}
            >
              {statCells.map((cell) => (
                <div
                  key={cell.label}
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    padding: "8px 10px",
                    border: `1px solid ${alvaTheme.border}`,
                  }}
                >
                  <div style={{ fontSize: 18, fontWeight: 700, color: alvaTheme.brandLight }}>
                    {cell.value}
                  </div>
                  <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>{cell.label}</div>
                </div>
              ))}
            </div>
          </PanelSectionRow>
        )}
      </PanelSection>

      <PanelSection title={t("cloudSave.title")}>
        {cloud && !cloud.entitled && (
          <PanelSectionRow>
            <div style={{ fontSize: 12, color: alvaTheme.accent }}>{t("cloudSave.planRequired")}</div>
          </PanelSectionRow>
        )}

        {usedLabel && limitLabel && (
          <PanelSectionRow>
            <div
              style={{
                background: alvaTheme.surface,
                borderRadius: 8,
                padding: "8px 10px",
                border: `1px solid ${alvaTheme.border}`,
                fontSize: 12,
                color: alvaTheme.textDim,
              }}
            >
              {t("cloudSave.quota", { used: usedLabel, limit: limitLabel })}
            </div>
          </PanelSectionRow>
        )}

        {cloud && !cloud.this_deck_device_id && cloud.entitled && (
          <PanelSectionRow>
            <ButtonItem layout="below" disabled={busyCloud} onClick={() => void handleRegisterDeck()}>
              {t("cloudSave.registerDeck")}
            </ButtonItem>
          </PanelSectionRow>
        )}

        {cloud?.retroarch_running && (
          <PanelSectionRow>
            <div style={{ fontSize: 12, color: alvaTheme.accent }}>{t("cloudSave.closeRetroArch")}</div>
          </PanelSectionRow>
        )}

        {cloud && cloud.retroarch_configs.length > 0 ? (
          <>
            <PanelSectionRow>
              <TextField
                label={t("cloudSave.pairCodeOptional")}
                value={pairCode}
                onChange={(e) => setPairCode(e.target.value)}
              />
            </PanelSectionRow>
            {cloud.retroarch_configs.map((cfg) => (
              <PanelSectionRow key={cfg.path}>
                <ButtonItem
                  layout="below"
                  disabled={busyCloud || cloud.retroarch_running}
                  description={`${cfg.kind} · ${cfg.alvanista_configured ? t("cloudSave.configured") : t("cloudSave.notConfigured")}`}
                  onClick={() => void handlePairRetroArch(cfg)}
                >
                  {cfg.alvanista_configured ? t("cloudSave.repairRetroArch") : t("cloudSave.pairRetroArch")}
                </ButtonItem>
              </PanelSectionRow>
            ))}
          </>
        ) : (
          <PanelSectionRow>
            <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("cloudSave.noRetroArch")}</div>
          </PanelSectionRow>
        )}

        {cloud && cloud.devices.length > 0 && (
          <>
            <PanelSectionRow>
              <div style={{ fontSize: 11, color: alvaTheme.textMuted, marginTop: 4 }}>
                {t("cloudSave.devicesHeading", { count: cloud.devices.length })}
              </div>
            </PanelSectionRow>
            {cloud.devices.map((dev) => (
              <PanelSectionRow key={dev.id}>
                <div
                  style={{
                    background: alvaTheme.surface,
                    borderRadius: 8,
                    padding: "8px 10px",
                    border: `1px solid ${alvaTheme.border}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 700, color: alvaTheme.text }}>
                    {dev.label}
                    {cloud.this_deck_device_id === dev.id ? ` (${t("cloudSave.thisDeck")})` : ""}
                  </div>
                  <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>
                    {dev.client_kind}
                    {dev.token_prefix ? ` · ${dev.token_prefix}…` : ""}
                  </div>
                  <ButtonItem
                    layout="below"
                    disabled={busyCloud}
                    onClick={() => void handleRevokeDevice(dev.id)}
                  >
                    {t("cloudSave.revoke")}
                  </ButtonItem>
                </div>
              </PanelSectionRow>
            ))}
          </>
        )}
      </PanelSection>

      <PanelSection title={t("sync.recentHistory")}>
        {loading && entries.length === 0 && (
          <PanelSectionRow>
            <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("common.loading")}</div>
          </PanelSectionRow>
        )}

        {!loading && entries.length === 0 && (
          <PanelSectionRow>
            <div style={{ fontSize: 12, color: alvaTheme.textMuted }}>{t("sync.emptyHistory")}</div>
          </PanelSectionRow>
        )}

        {entries.map((entry) => {
          const playtime = formatPlaytime(entry.playtime_hours, entry.playtime_minutes);
          const nextStatus: HistoryStatus = entry.status === "playing" ? "finished" : "playing";
          const actionLabel =
            nextStatus === "finished" ? t("sync.markFinished") : t("sync.markPlaying");
          return (
            <PanelSectionRow key={entry.id}>
              <div
                style={{
                  background: alvaTheme.surface,
                  borderRadius: 8,
                  padding: "8px 10px",
                  border: `1px solid ${alvaTheme.border}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 700, color: alvaTheme.text }}>
                  {entry.game_title || entry.game_id}
                </div>
                <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>
                  {entry.status}
                  {playtime ? ` · ${playtime}` : ""}
                </div>
                <ButtonItem
                  layout="below"
                  disabled={busyGameId === entry.game_id}
                  onClick={() => void handleQuickStatus(entry, nextStatus)}
                >
                  {actionLabel}
                </ButtonItem>
              </div>
            </PanelSectionRow>
          );
        })}
      </PanelSection>
    </>
  );
}
