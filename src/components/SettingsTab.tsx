import { useCallback, useEffect, useState } from "react";
import {
  ButtonItem,
  DropdownItem,
  PanelSection,
  PanelSectionRow,
  ToggleField,
} from "@decky/ui";
import { AlvaDeckError, backend } from "../api/rpc";
import { gameCompanionCache } from "../cache/gameCompanionCache";
import { socialCache } from "../cache/socialCache";
import { alvaTheme } from "../theme";
import { readSteamDeckHardwareHints } from "../steam/hardwareInfo";
import { BrandedQR, buildGamerCardUrl } from "./BrandedQR";
import type {
  LanguageSetting,
  PluginSettings,
  ScreenshotTarget,
  UpdateCheckInfo,
  UserIdentity,
  Visibility,
} from "../types";

interface SettingsTabProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  me: UserIdentity | null;
  settings: PluginSettings;
  onSettingsUpdated: (next: PluginSettings) => void;
  onSignedOut: () => Promise<void>;
}

export function SettingsTab({
  t,
  me,
  settings,
  onSettingsUpdated,
  onSignedOut,
}: SettingsTabProps) {
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState<boolean>(false);
  const [syncingConsole, setSyncingConsole] = useState<boolean>(false);
  const [consoleStatusMsg, setConsoleStatusMsg] = useState<string>("");

  const runUpdateCheck = useCallback(async (force = false) => {
    setCheckingUpdate(true);
    try {
      const info = await backend.checkForUpdate(force);
      setUpdateInfo(info);
    } catch {
      /* update check is best-effort */
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  useEffect(() => {
    void runUpdateCheck(false);
  }, [runUpdateCheck]);

  const patchSetting = async (patch: Partial<PluginSettings>) => {
    setSaving(true);
    setErrorMsg("");
    try {
      const updated = await backend.updateSettings(patch);
      onSettingsUpdated(updated);
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setSaving(false);
    }
  };

  const handleSyncConsoleNow = async () => {
    setSyncingConsole(true);
    setConsoleStatusMsg("");
    setErrorMsg("");
    try {
      const hw = await readSteamDeckHardwareHints();
      const res = await backend.registerDeckConsole(
        hw.serialNumber,
        hw.biosVersion,
        hw.osName,
        hw.hostname,
        true,
      );
      const name = res.name || "Steam Deck";
      const serialSuffix = res.serial_masked ? ` (${res.serial_masked})` : "";
      if (res.status === "created") {
        setConsoleStatusMsg(t("settings.consoleSyncCreated", { name: `${name}${serialSuffix}` }));
      } else if (res.status === "updated_serial") {
        setConsoleStatusMsg(t("settings.consoleSyncUpdated", { name: `${name}${serialSuffix}` }));
      } else {
        setConsoleStatusMsg(t("settings.consoleSyncExists", { name: `${name}${serialSuffix}` }));
      }
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setSyncingConsole(false);
    }
  };

  const handleLogout = async () => {
    setSaving(true);
    setErrorMsg("");
    try {
      await backend.logout();
      socialCache.clear();
      gameCompanionCache.invalidate();
      await onSignedOut();
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PanelSection title={t("settings.account")}>
        {me && (
          <PanelSectionRow>
            <div
              style={{
                background: alvaTheme.surface,
                borderRadius: 10,
                padding: "12px 10px",
                border: `1px solid ${alvaTheme.border}`,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 8,
              }}
            >
              <div
                style={{
                  background: "#FFFFFF",
                  padding: 6,
                  borderRadius: 10,
                  boxShadow: "0 2px 10px rgba(0, 0, 0, 0.35)",
                }}
              >
                <BrandedQR
                  value={buildGamerCardUrl(me.username || "", me.user_id || me.alva_id)}
                  size={168}
                  title={t("settings.gamerCardTitle", {
                    username: me.username || me.alva_id || "gamer",
                  })}
                />
              </div>
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: alvaTheme.text }}>
                  @{me.username || me.alva_id}
                </div>
                {me.username && (
                  <div
                    style={{
                      fontSize: 11,
                      color: alvaTheme.brandLight,
                      marginTop: 2,
                      wordBreak: "break-all",
                    }}
                  >
                    alvanista.com/u/{me.username}
                  </div>
                )}
                <div style={{ fontSize: 10, color: alvaTheme.textMuted, marginTop: 4 }}>
                  {t("settings.gamerCardScanHint")}
                </div>
              </div>
            </div>
          </PanelSectionRow>
        )}
        {errorMsg && (
          <PanelSectionRow>
            <div style={{ fontSize: 12, color: alvaTheme.danger }}>{errorMsg}</div>
          </PanelSectionRow>
        )}
        <PanelSectionRow>
          <ButtonItem layout="below" disabled={saving} onClick={() => void handleLogout()}>
            {t("auth.signOut")}
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>

      <PanelSection title={t("settings.automation")}>
        <PanelSectionRow>
          <ToggleField
            label={t("settings.autoPresence")}
            checked={settings.auto_presence}
            onChange={(val) => void patchSetting({ auto_presence: val })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label={t("settings.autoHistory")}
            checked={settings.auto_history_sync}
            onChange={(val) => void patchSetting({ auto_history_sync: val })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label={t("settings.autoCheckIn")}
            description={t("settings.autoCheckInDesc")}
            checked={Boolean(settings.auto_checkin)}
            onChange={(val) => void patchSetting({ auto_checkin: val })}
          />
        </PanelSectionRow>
        {settings.auto_checkin && (
          <PanelSectionRow>
            <DropdownItem
              label={t("settings.autoCheckInDelay")}
              rgOptions={[
                { data: 2, label: t("settings.minutes", { count: 2 }) },
                { data: 5, label: t("settings.minutes", { count: 5 }) },
                { data: 10, label: t("settings.minutes", { count: 10 }) },
                { data: 15, label: t("settings.minutes", { count: 15 }) },
                { data: 30, label: t("settings.minutes", { count: 30 }) },
              ]}
              selectedOption={settings.auto_checkin_delay_min || 5}
              onChange={(opt) =>
                void patchSetting({ auto_checkin_delay_min: Number(opt.data) })
              }
            />
          </PanelSectionRow>
        )}
        <PanelSectionRow>
          <ToggleField
            label={t("settings.autoUploadShots")}
            description={t("settings.autoUploadShotsDesc")}
            checked={Boolean(settings.auto_upload_screenshots)}
            onChange={(val) => void patchSetting({ auto_upload_screenshots: val })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label={t("settings.autoSyncAchievements")}
            checked={settings.auto_sync_achievements !== false}
            onChange={(val) => void patchSetting({ auto_sync_achievements: val })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label={t("settings.autoRegisterConsole")}
            description={t("settings.autoRegisterConsoleDesc")}
            checked={settings.auto_register_console !== false}
            onChange={(val) => void patchSetting({ auto_register_console: val })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={syncingConsole}
            onClick={() => void handleSyncConsoleNow()}
          >
            {syncingConsole ? t("common.loading") : t("settings.syncConsoleNow")}
          </ButtonItem>
        </PanelSectionRow>
        {consoleStatusMsg && (
          <PanelSectionRow>
            <div style={{ fontSize: 11, color: alvaTheme.emerald }}>{consoleStatusMsg}</div>
          </PanelSectionRow>
        )}
        <PanelSectionRow>
          <ToggleField
            label={t("settings.showToasts")}
            checked={settings.show_toasts !== false}
            onChange={(val) => void patchSetting({ show_toasts: val })}
          />
        </PanelSectionRow>
      </PanelSection>

      <PanelSection title={t("settings.defaults")}>
        <PanelSectionRow>
          <DropdownItem
            label={t("settings.defaultTarget")}
            rgOptions={[
              { data: "gamelog", label: t("shots.dest.gamelog") },
              { data: "timeline", label: t("shots.dest.timeline") },
            ]}
            selectedOption={settings.default_screenshot_target}
            onChange={(opt) =>
              void patchSetting({ default_screenshot_target: opt.data as ScreenshotTarget })
            }
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label={t("settings.defaultShare")}
            checked={settings.share_gamelog_by_default}
            onChange={(val) => void patchSetting({ share_gamelog_by_default: val })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <DropdownItem
            label={t("settings.defaultVisibility")}
            rgOptions={[
              { data: "public", label: t("shots.vis.public") },
              { data: "friends", label: t("shots.vis.friends") },
              { data: "private", label: t("shots.vis.private") },
            ]}
            selectedOption={settings.default_visibility}
            onChange={(opt) => void patchSetting({ default_visibility: opt.data as Visibility })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <DropdownItem
            label={t("settings.language")}
            rgOptions={[
              { data: "auto", label: t("settings.lang.auto") },
              { data: "pt", label: "Português" },
              { data: "en", label: "English" },
            ]}
            selectedOption={settings.language}
            onChange={(opt) => void patchSetting({ language: opt.data as LanguageSetting })}
          />
        </PanelSectionRow>
      </PanelSection>

      <PanelSection title={t("settings.updatesTitle")}>
        <PanelSectionRow>
          <div
            style={{
              background: alvaTheme.surface,
              borderRadius: 8,
              padding: "8px 10px",
              border: `1px solid ${
                updateInfo?.update_available ? alvaTheme.accent : alvaTheme.border
              }`,
              display: "flex",
              flexDirection: "column",
              gap: 4,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, color: alvaTheme.text }}>
              {updateInfo?.update_available
                ? t("settings.updateAvailable", {
                    latest: updateInfo.latest_version,
                    current: updateInfo.current_version,
                  })
                : t("settings.upToDate", {
                    version: updateInfo?.current_version ?? "1.2.0",
                  })}
            </div>
            {updateInfo?.update_available && (
              <div style={{ fontSize: 10, color: alvaTheme.textMuted, wordBreak: "break-all" }}>
                {t("settings.updateHowTo")} {updateInfo.download_url}
              </div>
            )}
          </div>
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={checkingUpdate}
            onClick={() => void runUpdateCheck(true)}
          >
            {checkingUpdate ? t("common.loading") : t("settings.checkUpdates")}
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}
