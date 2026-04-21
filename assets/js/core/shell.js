import { DASHBOARD_PATHS } from "./config.js";
import {
  initOneSignal,
  promptOneSignalPermission,
  showNativeBrowserNotification,
  syncOneSignalUser,
} from "./notifications.js";
import {
  logout,
  markNotificationDelivered,
  markNotificationOpened,
  markAllNotificationsRead,
  markNotificationRead,
  onAuthChange,
  subscribeUserNotifications,
  sweepBackupDispatches,
  waitForAuth,
} from "./store.js";
import { renderShell, showToast } from "./ui.js";

const SHELL_USER_CACHE_KEY = "track2save:shell-user";

export function getDashboardPath(role) {
  return DASHBOARD_PATHS[role] || "index.html";
}

export function redirectToLogin() {
  const next = encodeURIComponent(window.location.pathname.split("/").pop() || "index.html");
  window.location.href = `login.html?next=${next}`;
}

export function redirectToDashboard(user) {
  window.location.href = getDashboardPath(user?.role);
}

export function consumeNextRoute() {
  const params = new URLSearchParams(window.location.search);
  return params.get("next");
}

function readCachedShellUser() {
  try {
    const cached = sessionStorage.getItem(SHELL_USER_CACHE_KEY);
    return cached ? JSON.parse(cached) : null;
  } catch (error) {
    return null;
  }
}

function writeCachedShellUser(user) {
  try {
    if (user) {
      sessionStorage.setItem(SHELL_USER_CACHE_KEY, JSON.stringify(user));
    } else {
      sessionStorage.removeItem(SHELL_USER_CACHE_KEY);
    }
  } catch (error) {
    // Ignore storage unavailability and keep the shell functional.
  }
}

function setMobileNavState(isOpen) {
  const header = document.querySelector("[data-site-header]");
  if (!header) {
    return;
  }

  header.classList.toggle("is-open", Boolean(isOpen));
  const toggle = header.querySelector("[data-nav-toggle]");
  if (toggle) {
    toggle.setAttribute("aria-expanded", String(Boolean(isOpen)));
    toggle.setAttribute("aria-label", isOpen ? "Close navigation" : "Open navigation");
  }
}

function closeMobileNav() {
  setMobileNavState(false);
}

export async function bootstrapPage({ currentPage, requireAuth = false, allowedRoles = [] }) {
  let shellUser = readCachedShellUser();
  let notificationState = {
    items: [],
    unreadCount: 0,
    isOpen: false,
  };
  let shellState = {
    isOffline: navigator.onLine === false,
  };
  let stopNotifications = () => {};
  const surfacedBrowserNotificationIds = new Set();
  const deliveredNotificationIds = new Set();
  let backupDispatchTimer = 0;

  const startBackupDispatchTimer = () => {
    window.clearInterval(backupDispatchTimer);
    backupDispatchTimer = 0;

    if (!shellUser?.uid) {
      return;
    }

    const runBackupSweep = async () => {
      try {
        await sweepBackupDispatches();
      } catch (error) {
        console.error(error);
      }
    };

    void runBackupSweep();
    backupDispatchTimer = window.setInterval(runBackupSweep, 25000);
  };

  const renderCurrentShell = (user = shellUser) => {
    shellUser = user;
    renderShell({ currentPage, user, notificationState, shellState });
  };

  const setNotificationPanelOpen = (isOpen) => {
    if (notificationState.isOpen === Boolean(isOpen)) {
      return;
    }

    notificationState = {
      ...notificationState,
      isOpen: Boolean(isOpen),
    };
    renderCurrentShell(shellUser);
  };

  const attachNotificationStream = async (user) => {
    stopNotifications();
    stopNotifications = () => {};
    notificationState = {
      ...notificationState,
      items: [],
      unreadCount: 0,
      isOpen: false,
    };
    renderCurrentShell(user);

    if (!user?.uid) {
      return;
    }

    stopNotifications = await subscribeUserNotifications(user.uid, (items) => {
      items
        .filter((item) => !item.inAppDeliveredAt)
        .filter((item) => !deliveredNotificationIds.has(item.id))
        .forEach((item) => {
          deliveredNotificationIds.add(item.id);
          void markNotificationDelivered(item.id, "in_app");
        });

      items
        .filter((item) => {
          const createdAt = new Date(item.createdAt || 0).getTime();
          return !item.readAt && createdAt >= Date.now() - 1000 * 60 * 3;
        })
        .filter((item) => !surfacedBrowserNotificationIds.has(item.id))
        .forEach(async (item) => {
          surfacedBrowserNotificationIds.add(item.id);
          const shown = await showNativeBrowserNotification(item);
          if (shown) {
            void markNotificationDelivered(item.id, "browser");
          }
        });

      notificationState = {
        ...notificationState,
        items,
        unreadCount: items.filter((item) => !item.readAt).length,
      };
      renderCurrentShell(shellUser);
    });
  };

  renderCurrentShell(shellUser);
  void initOneSignal();

  const user = await waitForAuth();
  writeCachedShellUser(user);
  renderCurrentShell(user);
  void syncOneSignalUser(user, currentPage);
  await attachNotificationStream(user);
  startBackupDispatchTimer();

  const unsubscribe = onAuthChange((nextUser) => {
    writeCachedShellUser(nextUser);
    renderCurrentShell(nextUser);
    void syncOneSignalUser(nextUser, currentPage);
    void attachNotificationStream(nextUser);
    startBackupDispatchTimer();
  });

  window.addEventListener(
    "beforeunload",
    () => {
      unsubscribe();
      stopNotifications();
      window.clearInterval(backupDispatchTimer);
    },
    { once: true }
  );

  window.addEventListener("resize", () => {
    if (window.innerWidth > 760) {
      closeMobileNav();
    }
  });

  window.addEventListener("online", () => {
    shellState = {
      ...shellState,
      isOffline: false,
    };
    renderCurrentShell(shellUser);
  });

  window.addEventListener("offline", () => {
    shellState = {
      ...shellState,
      isOffline: true,
    };
    renderCurrentShell(shellUser);
  });

  document.addEventListener("click", async (event) => {
    const navToggle = event.target.closest("[data-nav-toggle]");
    if (navToggle) {
      const header = document.querySelector("[data-site-header]");
      const shouldOpen = !header?.classList.contains("is-open");
      setMobileNavState(shouldOpen);
      return;
    }

    const notificationToggle = event.target.closest("[data-notification-toggle]");
    if (notificationToggle) {
      setNotificationPanelOpen(!notificationState.isOpen);
      return;
    }

    const notificationOpen = event.target.closest("[data-notification-open]");
    if (notificationOpen?.dataset.notificationOpen) {
      event.preventDefault();
      await markNotificationOpened(notificationOpen.dataset.notificationOpen);
      await markNotificationRead(notificationOpen.dataset.notificationOpen);
      setNotificationPanelOpen(false);
      window.location.href = notificationOpen.getAttribute("href") || "index.html";
      return;
    }

    const markReadButton = event.target.closest("[data-notification-mark-read]");
    if (markReadButton?.dataset.notificationMarkRead) {
      await markNotificationOpened(markReadButton.dataset.notificationMarkRead);
      await markNotificationRead(markReadButton.dataset.notificationMarkRead);
      return;
    }

    const markAllButton = event.target.closest("[data-notification-mark-all]");
    if (markAllButton && shellUser?.uid) {
      await markAllNotificationsRead(shellUser.uid);
      return;
    }

    if (event.target.closest("[data-nav-link]")) {
      closeMobileNav();
    } else if (!event.target.closest("[data-site-header]")) {
      closeMobileNav();
    }

    if (!event.target.closest(".notification-shell")) {
      setNotificationPanelOpen(false);
    }

    const notificationsButton = event.target.closest("[data-enable-notifications]");
    if (notificationsButton) {
      await promptOneSignalPermission();
      return;
    }

    const logoutButton = event.target.closest("[data-logout-button]");
    if (!logoutButton) {
      return;
    }

    closeMobileNav();
    await logout();
    showToast("You have been signed out.", "success");
    window.location.href = "index.html";
  });

  if (requireAuth && !user) {
    redirectToLogin();
    return { user: null };
  }

  if (allowedRoles.length && user && !allowedRoles.includes(user.role)) {
    redirectToDashboard(user);
    return { user };
  }

  return { user };
}
