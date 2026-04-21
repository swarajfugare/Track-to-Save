const ONE_SIGNAL_REST_API_KEY_STORAGE = "track2save:onesignal-rest-api-key";

export const oneSignalConfig = {
  // Replace this if you want to switch to a different OneSignal app later.
  appId: "ab58d680-bce2-4d2c-adef-9e1cfd4aba09",
  safariWebId: "web.onesignal.auto.2b9eaa60-5747-4249-a27c-f48aa9ddca65",
  sdkUrl: "https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js",
  serviceWorkerPath: "OneSignalSDKWorker.js",
  serviceWorkerScope: "/",
  enableLocalhostTesting: true,
  enableNotifyButton: true,
  // Keep this empty in frontend code unless you explicitly accept exposing it.
  restApiKey: "",
};

function canUseStorage() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

export function hasOneSignalAppId() {
  return Boolean(String(oneSignalConfig.appId || "").trim());
}

export function isOneSignalEnabled() {
  return hasOneSignalAppId();
}

export function getOneSignalRestApiKey() {
  if (canUseStorage()) {
    const stored = String(window.localStorage.getItem(ONE_SIGNAL_REST_API_KEY_STORAGE) || "").trim();
    if (stored) {
      return stored;
    }
  }

  return String(oneSignalConfig.restApiKey || "").trim();
}

export function hasOneSignalRestApiKey() {
  return Boolean(getOneSignalRestApiKey());
}

export function setOneSignalRestApiKey(value = "") {
  if (!canUseStorage()) {
    return false;
  }

  const normalized = String(value || "").trim();
  if (!normalized) {
    window.localStorage.removeItem(ONE_SIGNAL_REST_API_KEY_STORAGE);
    return true;
  }

  window.localStorage.setItem(ONE_SIGNAL_REST_API_KEY_STORAGE, normalized);
  return true;
}

export function clearOneSignalRestApiKey() {
  if (!canUseStorage()) {
    return false;
  }

  window.localStorage.removeItem(ONE_SIGNAL_REST_API_KEY_STORAGE);
  return true;
}
