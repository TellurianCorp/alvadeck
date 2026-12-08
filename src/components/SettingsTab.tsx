import { useState } from "react";
import {
  ButtonItem,
  DropdownItem,
  PanelSection,
  PanelSectionRow,
  TextField,
  ToggleField,
} from "@decky/ui";
import { AlvaDeckError, backend } from "../api/rpc";
import { alvaTheme } from "../theme";
import type {
  LanguageSetting,
  PluginSettings,
  ScreenshotTarget,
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
  const [apiUrl, setApiUrl] = useState<string>(settings.api_base_url);
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");

  const patchSetting = async (patch: Partial<PluginSettings>) => {
    setSaving(true);
    setErrorMsg("");
    try {
      const prevApi = settings.api_base_url;
      const updated = await backend.updateSettings(patch);
      onSettingsUpdated(updated);
      if (updated.api_base_url !== prevApi) {
        await onSignedOut();
      }
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = async () => {
    setSaving(true);
    try {
      await backend.logout();
      await onSignedOut();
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
                borderRadius: 8,
                padding: "8px 10px",
                border: `1px solid ${alvaTheme.border}`,
              }}
            >
              <div style={{ fontSize: 14, fontWeight: 700, color: alvaTheme.text }}>
                @{me.username || me.alva_id}
              </div>
              {me.alva_id && (
                <div style={{ fontSize: 11, color: alvaTheme.textMuted }}>{me.alva_id}</div>
              )}
            </div>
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
              { data: "ja", label: "日本語" },
              { data: "zh", label: "中文" },
            ]}
            selectedOption={settings.language}
            onChange={(opt) => void patchSetting({ language: opt.data as LanguageSetting })}
          />
        </PanelSectionRow>
      </PanelSection>

      <PanelSection title={t("settings.advanced")}>
        {errorMsg && (
          <PanelSectionRow>
            <div style={{ fontSize: 12, color: alvaTheme.danger }}>{errorMsg}</div>
          </PanelSectionRow>
        )}
        <PanelSectionRow>
          <TextField
            label={t("settings.apiUrl")}
            value={apiUrl}
            onChange={(e) => setApiUrl(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={saving}
            onClick={() => void patchSetting({ api_base_url: apiUrl })}
          >
            {t("settings.saveUrl")}
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}
