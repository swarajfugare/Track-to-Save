import {
  getOneSignalRestApiKey,
  hasOneSignalRestApiKey,
  isOneSignalEnabled,
  oneSignalConfig,
} from "../onesignal-config.js";
import { showToast } from "./ui.js";

let oneSignalReadyPromise = null;
let lastSyncedUserId = "";
let lastOneSignalError = "";

function canUseOneSignal() {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

function isSecurePushOrigin() {
  if (!canUseOneSignal()) {
    return false;
  }

  return (
    window.location.protocol === "https:" ||
    ["localhost", "127.0.0.1"].includes(window.location.hostname)
  );
}

export function supportsBrowserNotifications() {
  return canUseOneSignal() && typeof window.Notification !== "undefined";
}

function loadOneSignalSdk() {
  return new Promise((resolve, reject) => {
    if (!canUseOneSignal() || !isOneSignalEnabled()) {
      resolve(null);
      return;
    }

    if (window.OneSignal) {
      resolve(window.OneSignal);
      return;
    }

    const existingScript = document.querySelector('script[data-onesignal-sdk="true"]');
    if (existingScript) {
      if (window.OneSignal) {
        resolve(window.OneSignal);
        return;
      }

      existingScript.addEventListener("load", () => resolve(window.OneSignal || null), { once: true });
      existingScript.addEventListener("error", reject, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = oneSignalConfig.sdkUrl;
    script.defer = true;
    script.dataset.onesignalSdk = "true";
    script.addEventListener("load", () => resolve(window.OneSignal || null), { once: true });
    script.addEventListener("error", reject, { once: true });
    document.head.appendChild(script);
  });
}

function getOneSignalDeferredQueue() {
  if (!canUseOneSignal()) {
    return null;
  }

  window.OneSignalDeferred = window.OneSignalDeferred || [];
  return window.OneSignalDeferred;
}

function runWithDeferredOneSignal(callback) {
  return new Promise((resolve, reject) => {
    if (window.OneSignal?.init) {
      Promise.resolve(callback(window.OneSignal)).then(resolve).catch(reject);
      return;
    }

    const queue = getOneSignalDeferredQueue();
    if (!queue) {
      resolve(null);
      return;
    }

    queue.push(async (OneSignal) => {
      try {
        const result = await callback(OneSignal);
        resolve(result);
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function verifyOneSignalWorker() {
  if (!canUseOneSignal()) {
    return true;
  }

  const normalizedPath = String(oneSignalConfig.serviceWorkerPath || "OneSignalSDKWorker.js")
    .replace(/^\/+/, "");
  const workerUrl = new URL(`/${normalizedPath}`, window.location.origin).toString();
  const response = await fetch(workerUrl, { method: "GET", cache: "no-store" });

  if (!response.ok) {
    throw new Error(`OneSignal service worker file is missing at /${normalizedPath}.`);
  }

  return true;
}

function describeOneSignalError(error) {
  const rawMessage = String(error?.message || error || "").trim();

  if (!rawMessage) {
    return "OneSignal could not initialize. Check HTTPS/localhost, worker file, and OneSignal dashboard site URL.";
  }

  if (rawMessage.includes("Can only be used on:")) {
    const [, allowedOrigin = "the configured OneSignal site URL"] =
      rawMessage.match(/Can only be used on:\s*(.+)$/) || [];
    const currentOrigin = canUseOneSignal() ? window.location.origin : "your current website origin";
    return `This OneSignal app only allows ${allowedOrigin}. Update OneSignal Dashboard > Settings > Push & In-App > Web > Site URL to match ${currentOrigin}, or use a separate OneSignal app for localhost.`;
  }

  if (rawMessage.includes("service worker")) {
    return rawMessage;
  }

  if (rawMessage.toLowerCase().includes("network")) {
    return "OneSignal SDK could not load because the network request failed.";
  }

  return `Push setup failed: ${rawMessage}`;
}

function buildUserTags(user, currentPage = "") {
  if (!user) {
    return {};
  }

  const tags = {
    app_name: "Track2Save",
    role: String(user.role || ""),
    current_page: String(currentPage || ""),
    account_status: String(user.status || "active"),
  };

  if (user.hospitalAffiliation) {
    tags.hospital_affiliation = String(user.hospitalAffiliation);
  }

  if (user.ambulanceNumber) {
    tags.ambulance_number = String(user.ambulanceNumber);
  }

  if (user.name) {
    tags.user_name = String(user.name);
  }

  return Object.fromEntries(
    Object.entries(tags).filter(([, value]) => String(value || "").trim())
  );
}

export async function initOneSignal() {
  if (!canUseOneSignal() || !isOneSignalEnabled()) {
    return null;
  }

  if (oneSignalReadyPromise) {
    return oneSignalReadyPromise;
  }

  oneSignalReadyPromise = new Promise(async (resolve) => {
    try {
      if (!isSecurePushOrigin()) {
        throw new Error("Web push needs HTTPS or localhost.");
      }

      await verifyOneSignalWorker();
      await loadOneSignalSdk();

      const OneSignal = await runWithDeferredOneSignal(async (sdk) => {
        if (!sdk?.init) {
          throw new Error("OneSignal SDK did not load correctly.");
        }

        await sdk.init({
          appId: oneSignalConfig.appId,
          safari_web_id: oneSignalConfig.safariWebId || undefined,
          serviceWorkerPath: oneSignalConfig.serviceWorkerPath,
          serviceWorkerParam: {
            scope: oneSignalConfig.serviceWorkerScope,
          },
          notifyButton: {
            enable: Boolean(oneSignalConfig.enableNotifyButton),
          },
          autoResubscribe: true,
          allowLocalhostAsSecureOrigin:
            oneSignalConfig.enableLocalhostTesting &&
            ["localhost", "127.0.0.1"].includes(window.location.hostname),
        });

        return sdk;
      });

      if (!OneSignal) {
        throw new Error("OneSignal SDK did not load correctly.");
      }

      lastOneSignalError = "";
      resolve(OneSignal);
    } catch (error) {
      console.error("OneSignal SDK load failed", error);
      lastOneSignalError = describeOneSignalError(error);
      resolve(null);
    }
  });

  return oneSignalReadyPromise;
}

export function getLastOneSignalError() {
  return lastOneSignalError;
}

export async function promptBrowserNotificationPermission({
  silent = false,
  requestIfNeeded = true,
} = {}) {
  if (!supportsBrowserNotifications()) {
    if (!silent) {
      showToast("This browser does not support notifications.", "error");
    }
    return false;
  }

  if (!isSecurePushOrigin()) {
    if (!silent) {
      showToast("Browser notifications need HTTPS or localhost.", "error");
    }
    return false;
  }

  if (window.Notification.permission === "granted") {
    return true;
  }

  if (!requestIfNeeded) {
    return false;
  }

  const permission = await window.Notification.requestPermission();
  if (permission === "granted") {
    if (!silent) {
      showToast("Browser notifications are enabled for this device.", "success");
    }
    return true;
  }

  if (!silent) {
    showToast("Browser notification permission was not granted.", "error");
  }
  return false;
}

export async function showNativeBrowserNotification(item) {
  if (!(await promptBrowserNotificationPermission({ silent: true, requestIfNeeded: false }))) {
    return false;
  }

  const title = item?.title || "Track2Save update";
  const body = item?.message || "You have a new notification.";
  const options = {
    body,
    icon: "assets/img/track2save-logo.svg",
    badge: "assets/img/track2save-logo.svg",
    tag: item?.id || "",
    data: {
      url: item?.ctaUrl || "",
    },
  };

  try {
    if (navigator.serviceWorker?.getRegistration) {
      const registration = await navigator.serviceWorker.getRegistration();
      if (registration?.showNotification) {
        await registration.showNotification(title, options);
        return true;
      }
    }

    const notification = new window.Notification(title, options);
    notification.onclick = () => {
      if (window.focus) {
        window.focus();
      }
      if (item?.ctaUrl) {
        window.location.href = item.ctaUrl;
      }
      notification.close();
    };
    return true;
  } catch (error) {
    console.error("Native browser notification failed", error);
    return false;
  }
}

export async function syncOneSignalUser(user, currentPage = "") {
  const OneSignal = await initOneSignal();
  if (!OneSignal) {
    return null;
  }

  try {
    if (!user?.uid) {
      if (lastSyncedUserId) {
        await OneSignal.logout();
        lastSyncedUserId = "";
      }
      return OneSignal;
    }

    if (lastSyncedUserId !== user.uid) {
      await OneSignal.login(user.uid);
      lastSyncedUserId = user.uid;
    }

    const tags = buildUserTags(user, currentPage);
    if (Object.keys(tags).length) {
      await OneSignal.User.addTags(tags);
    }
  } catch (error) {
    console.error("OneSignal user sync failed", error);
  }

  return OneSignal;
}

export async function promptOneSignalPermission() {
  const browserGranted = await promptBrowserNotificationPermission({ silent: true });

  if (!isOneSignalEnabled()) {
    showToast(
      browserGranted
        ? "Browser notifications are enabled for this device."
        : "Browser notification permission was not granted.",
      browserGranted ? "success" : "error"
    );
    return browserGranted;
  }

  const OneSignal = await initOneSignal();
  if (!OneSignal) {
    if (browserGranted) {
      showToast(
        `Browser notifications are enabled. OneSignal web push is still unavailable: ${
          getLastOneSignalError() || "initialization failed"
        }`,
        "success"
      );
      return true;
    }

    showToast(getLastOneSignalError() || "Push notifications could not be initialized.", "error");
    return false;
  }

  if (
    typeof OneSignal.Notifications?.isPushSupported === "function" &&
    !OneSignal.Notifications.isPushSupported()
  ) {
    showToast("This browser does not support web push notifications.", "error");
    return false;
  }

  try {
    const permissionGranted =
      OneSignal.Notifications?.permission === true ||
      OneSignal.Notifications?.permissionNative === "granted";

    if (!permissionGranted) {
      await OneSignal.Notifications.requestPermission();
    }

    const grantedAfterPrompt =
      OneSignal.Notifications?.permission === true ||
      OneSignal.Notifications?.permissionNative === "granted";

    if (
      grantedAfterPrompt &&
      OneSignal.User?.PushSubscription?.optedIn === false &&
      typeof OneSignal.User?.PushSubscription?.optIn === "function"
    ) {
      await OneSignal.User.PushSubscription.optIn();
    }

    if (grantedAfterPrompt) {
      showToast("Notification alerts are enabled for this device.", "success");
      return true;
    }

    showToast(
      "Notification permission was not granted. Also verify your browser notification settings and OneSignal site URL.",
      "error"
    );
    return false;
  } catch (error) {
    console.error("OneSignal permission prompt failed", error);
    showToast(describeOneSignalError(error), "error");
    return false;
  }
}

export async function sendOneSignalBroadcastPush({ title, message, url = "" } = {}) {
  if (!isOneSignalEnabled()) {
    return {
      sent: false,
      reason: "OneSignal is not configured.",
    };
  }

  if (typeof window !== "undefined") {
    return {
      sent: false,
      reason:
        "Direct browser calls to the OneSignal send API are blocked by CORS. Send push from OneSignal Dashboard, Journeys, or a backend/Cloud Function.",
    };
  }

  if (!hasOneSignalRestApiKey()) {
    return {
      sent: false,
      reason: "OneSignal REST API key is not configured in this project.",
    };
  }

  try {
    const restApiKey = getOneSignalRestApiKey();
    const response = await fetch("https://api.onesignal.com/notifications", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Key ${restApiKey}`,
      },
      body: JSON.stringify({
        app_id: oneSignalConfig.appId,
        target_channel: "push",
        included_segments: ["Subscribed Users"],
        headings: {
          en: title || "Track2Save update",
        },
        contents: {
          en: message || "You have a new update from Track2Save.",
        },
        url: url || undefined,
      }),
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        sent: false,
        reason: payload?.errors?.[0] || payload?.message || "OneSignal push send failed.",
        response: payload,
      };
    }

    return {
      sent: true,
      id: payload.id || "",
      response: payload,
    };
  } catch (error) {
    return {
      sent: false,
      reason: error?.message || "Direct browser push send failed.",
      response: null,
    };
  }
}

export async function trackOneSignalEvent(name, properties = {}) {
  const OneSignal = await initOneSignal();
  if (!OneSignal || !name) {
    return false;
  }

  try {
    if (properties && Object.keys(properties).length) {
      await OneSignal.User.trackEvent(name, properties);
    } else {
      await OneSignal.User.trackEvent(name);
    }
    return true;
  } catch (error) {
    console.error("OneSignal event tracking failed", error);
    return false;
  }
}
