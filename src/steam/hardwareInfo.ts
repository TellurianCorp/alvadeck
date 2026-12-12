/**
 * Reads Steam Deck serial number and basic hardware identifiers from Valve's
 * Steam Gaming Mode client globals (without requiring root privileges).
 */

export interface SteamDeckHardwareHints {
  serialNumber: string;
  biosVersion: string;
  osName: string;
  hostname: string;
}

interface SteamHardwareGlobals {
  SteamClient?: {
    Settings?: {
      GetRegisteredSteamDeck?: () => Promise<{
        bRegistered?: boolean;
        strSteamID?: string;
        strSerialNumber?: string;
      }>;
    };
    System?: {
      GetSystemInfo?: () => Promise<{
        sOSName?: string;
        sBIOSVersion?: string;
        sHostname?: string;
      }>;
    };
  };
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, ms);
    promise
      .then((value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
  });
}

export async function readSteamDeckHardwareHints(): Promise<SteamDeckHardwareHints> {
  const result: SteamDeckHardwareHints = {
    serialNumber: "",
    biosVersion: "",
    osName: "",
    hostname: "",
  };

  try {
    const globals = window as unknown as SteamHardwareGlobals;
    const getDeck = globals.SteamClient?.Settings?.GetRegisteredSteamDeck;
    const getSysInfo = globals.SteamClient?.System?.GetSystemInfo;

    const [deckInfo, sysInfo] = await Promise.all([
      typeof getDeck === "function" ? withTimeout(getDeck(), 2500) : Promise.resolve(null),
      typeof getSysInfo === "function" ? withTimeout(getSysInfo(), 2500) : Promise.resolve(null),
    ]);

    if (deckInfo && typeof deckInfo.strSerialNumber === "string") {
      result.serialNumber = deckInfo.strSerialNumber.trim();
    }
    if (sysInfo) {
      if (typeof sysInfo.sBIOSVersion === "string") {
        result.biosVersion = sysInfo.sBIOSVersion.trim();
      }
      if (typeof sysInfo.sOSName === "string") {
        result.osName = sysInfo.sOSName.trim();
      }
      if (typeof sysInfo.sHostname === "string") {
        result.hostname = sysInfo.sHostname.trim();
      }
    }
  } catch {
    /* hardware hints are best-effort */
  }

  return result;
}
