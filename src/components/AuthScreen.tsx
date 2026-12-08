import { useCallback, useEffect, useState } from "react";
import { ButtonItem, PanelSection, PanelSectionRow, TextField, ToggleField } from "@decky/ui";
import QRCode from "qrcode";
import { backend, AlvaDeckError } from "../api/rpc";
import { alvaTheme } from "../theme";
import type { DeviceAuthStartResponse } from "../types";

interface AuthScreenProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  expired?: boolean;
  onAuthenticated: () => Promise<void>;
}

export function AuthScreen({ t, expired, onAuthenticated }: AuthScreenProps) {
  const [deviceSession, setDeviceSession] = useState<DeviceAuthStartResponse | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [statusMsg, setStatusMsg] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string>(expired ? t("auth.sessionExpired") : "");
  const [starting, setStarting] = useState<boolean>(false);

  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [manualToken, setManualToken] = useState<string>("");
  const [identifier, setIdentifier] = useState<string>("");
  const [password, setPassword] = useState<string>("");
  const [busyManual, setBusyManual] = useState<boolean>(false);

  const startDeviceFlow = useCallback(async () => {
    setStarting(true);
    setErrorMsg("");
    setStatusMsg(t("auth.generating"));
    try {
      const started = await backend.deviceAuthStart("Steam Deck");
      setDeviceSession(started);
      const dataUrl = await QRCode.toDataURL(started.verification_uri_complete, {
        width: 196,
        margin: 1,
        color: { dark: "#121212", light: "#ffffff" },
      });
      setQrDataUrl(dataUrl);
      setStatusMsg(t("auth.waiting"));
    } catch (err) {
      const msg = err instanceof AlvaDeckError ? err.message : t("common.errorGeneric");
      setErrorMsg(msg);
      setStatusMsg("");
    } finally {
      setStarting(false);
    }
  }, [t]);

  useEffect(() => {
    void startDeviceFlow();
  }, [startDeviceFlow]);

  useEffect(() => {
    if (!deviceSession) return;
    let active = true;
    const intervalMs = Math.max(2000, (deviceSession.interval || 3) * 1000);

    const timer = setInterval(async () => {
      if (!active) return;
      try {
        const res = await backend.deviceAuthPoll(deviceSession.device_code);
        if (!active) return;
        if (res.status === "approved" && res.authenticated) {
          clearInterval(timer);
          setStatusMsg(t("auth.connected"));
          await onAuthenticated();
        }
      } catch (err) {
        if (!active) return;
        if (err instanceof AlvaDeckError && err.status === 404) {
          clearInterval(timer);
          setDeviceSession(null);
          setErrorMsg(t("auth.expired"));
          setStatusMsg("");
        }
      }
    }, intervalMs);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [deviceSession, onAuthenticated, t]);

  const handleManualToken = async () => {
    const cleaned = manualToken.trim();
    if (!cleaned) return;
    setBusyManual(true);
    setErrorMsg("");
    try {
      // 32-char hex string is a desktop-handoff code; longer JWT/opaque strings are session tokens.
      if (/^[0-9a-f]{32}$/i.test(cleaned)) {
        await backend.exchangeHandoffCode(cleaned);
      } else {
        await backend.saveSessionToken(cleaned);
      }
      await onAuthenticated();
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setBusyManual(false);
    }
  };

  const handlePasswordLogin = async () => {
    if (!identifier.trim() || !password) return;
    setBusyManual(true);
    setErrorMsg("");
    try {
      await backend.loginWithPassword(identifier.trim(), password);
      await onAuthenticated();
    } catch (err) {
      setErrorMsg(err instanceof AlvaDeckError ? err.message : t("common.errorGeneric"));
    } finally {
      setBusyManual(false);
    }
  };

  return (
    <>
      <PanelSection title={t("auth.title")}>
        <PanelSectionRow>
          <div style={{ fontSize: 12, color: alvaTheme.textDim, lineHeight: 1.4 }}>
            {t("auth.qrInstructions")}
          </div>
        </PanelSectionRow>

        {qrDataUrl && deviceSession && (
          <PanelSectionRow>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 8,
                padding: "10px 8px",
                background: alvaTheme.surface,
                borderRadius: 10,
                border: `1px solid ${alvaTheme.border}`,
              }}
            >
              <img
                src={qrDataUrl}
                alt={deviceSession.user_code}
                style={{ width: 176, height: 176, borderRadius: 8 }}
              />
              <div
                style={{
                  fontSize: 20,
                  fontWeight: 700,
                  letterSpacing: 3,
                  color: alvaTheme.brandLight,
                }}
              >
                {deviceSession.user_code}
              </div>
              <div style={{ fontSize: 11, color: alvaTheme.textMuted, wordBreak: "break-all" }}>
                {deviceSession.verification_uri}
              </div>
            </div>
          </PanelSectionRow>
        )}

        {statusMsg && (
          <PanelSectionRow>
            <div style={{ fontSize: 12, color: alvaTheme.emerald }}>{statusMsg}</div>
          </PanelSectionRow>
        )}

        {errorMsg && (
          <PanelSectionRow>
            <div style={{ fontSize: 12, color: alvaTheme.danger }}>{errorMsg}</div>
          </PanelSectionRow>
        )}

        <PanelSectionRow>
          <ButtonItem layout="below" disabled={starting} onClick={() => void startDeviceFlow()}>
            {t("auth.newCode")}
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>

      <PanelSection>
        <PanelSectionRow>
          <ToggleField
            label={t("auth.manualToggle")}
            checked={showAdvanced}
            onChange={(val) => setShowAdvanced(val)}
          />
        </PanelSectionRow>

        {showAdvanced && (
          <>
            <PanelSectionRow>
              <TextField
                label={t("auth.handoffLabel")}
                value={manualToken}
                onChange={(e) => setManualToken(e.target.value)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem layout="below" disabled={busyManual} onClick={() => void handleManualToken()}>
                {t("auth.handoffAction")}
              </ButtonItem>
            </PanelSectionRow>

            <PanelSectionRow>
              <div style={{ fontSize: 11, color: alvaTheme.textMuted, marginTop: 6 }}>
                {t("auth.devLoginTitle")}
              </div>
            </PanelSectionRow>
            <PanelSectionRow>
              <TextField
                label={t("auth.identifier")}
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <TextField
                label={t("auth.password")}
                bIsPassword
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem layout="below" disabled={busyManual} onClick={() => void handlePasswordLogin()}>
                {t("auth.signIn")}
              </ButtonItem>
            </PanelSectionRow>
          </>
        )}
      </PanelSection>
    </>
  );
}
