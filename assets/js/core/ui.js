import { APP_NAME, DASHBOARD_PATHS, PUBLIC_LINKS, ROLE_LABELS, ROLE_NAV } from "./config.js";
import { appSettings } from "../firebase-config.js";
import { isOneSignalEnabled } from "../onesignal-config.js";
import { capitalizeWords, escapeHtml, formatDateTime } from "./utils.js";

const BRAND_LOGO_PATH = "assets/img/track2save-logo.svg";

function getDashboardLink(user) {
  if (!user?.role) {
    return "login.html";
  }

  return DASHBOARD_PATHS[user.role] || "index.html";
}

function renderLinks(currentPage, user) {
  const links = user?.role ? ROLE_NAV[user.role] || [] : PUBLIC_LINKS;

  return links
    .map((link) => {
      const isActive = link.key === currentPage;
      return `<a class="nav-link${isActive ? " active" : ""}" data-nav-link href="${link.href}">${escapeHtml(
        link.label
      )}</a>`;
    })
    .join("");
}

function modeLabel() {
  return "Live System";
}

function toneForPriority(priority = "") {
  if (priority === "critical") {
    return "tone-danger";
  }

  if (priority === "high") {
    return "tone-warning";
  }

  if (priority === "normal") {
    return "tone-success";
  }

  return "tone-info";
}

function renderNotificationMenu(notificationState = {}) {
  const items = notificationState.items || [];
  const unreadCount = Number(notificationState.unreadCount || 0);
  const isOpen = Boolean(notificationState.isOpen);

  return `
    <div class="notification-shell${isOpen ? " is-open" : ""}">
      <button
        class="notification-toggle"
        data-notification-toggle
        type="button"
        aria-expanded="${String(isOpen)}"
        aria-label="Toggle notifications"
      >
        <span class="notification-toggle-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" role="img" focusable="false">
            <path d="M12 3a4 4 0 0 0-4 4v1.2c0 .8-.2 1.6-.6 2.3L6 13.5V16h12v-2.5l-1.4-3c-.4-.7-.6-1.5-.6-2.3V7a4 4 0 0 0-4-4Zm0 18a2.7 2.7 0 0 1-2.4-1.5h4.8A2.7 2.7 0 0 1 12 21Z"></path>
          </svg>
        </span>
        ${unreadCount ? `<span class="notification-count">${escapeHtml(String(Math.min(unreadCount, 99)))}</span>` : ""}
      </button>
      <div class="notification-panel">
        <div class="notification-panel-head">
          <div>
            <strong>Notifications</strong>
            <small>${unreadCount ? `${escapeHtml(String(unreadCount))} unread` : "All caught up"}</small>
          </div>
          <div class="button-row app-note">
            ${
              isOneSignalEnabled()
                ? '<button class="btn btn-secondary btn-sm" data-enable-notifications type="button">Enable Browser Alerts</button>'
                : ""
            }
            ${
              items.length
                ? '<button class="btn btn-ghost btn-sm" data-notification-mark-all type="button">Mark all</button>'
                : ""
            }
          </div>
        </div>
        <div class="notification-list">
          ${
            items.length
              ? items
                  .slice(0, 8)
                  .map(
                    (item) => `
                      <article class="notification-item${item.readAt ? " is-read" : ""}">
                        <div class="notification-item-copy">
                          <span class="status-badge ${toneForPriority(item.priority)}">${escapeHtml(
                            capitalizeWords(item.priority || "info")
                          )}</span>
                          <strong>${escapeHtml(item.title || "Notification")}</strong>
                          <p>${escapeHtml(item.message || "")}</p>
                          <small>${escapeHtml(formatDateTime(item.createdAt))}</small>
                        </div>
                        <div class="button-row app-note">
                          ${
                            item.ctaUrl
                              ? `<a class="btn btn-ghost btn-sm" data-notification-open="${escapeHtml(
                                  item.id
                                )}" data-nav-link href="${escapeHtml(item.ctaUrl)}">Open</a>`
                              : ""
                          }
                          ${
                            !item.readAt
                              ? `<button class="btn btn-ghost btn-sm" data-notification-mark-read="${escapeHtml(
                                  item.id
                                )}" type="button">Read</button>`
                              : ""
                          }
                        </div>
                      </article>
                    `
                  )
                  .join("")
              : `
                <div class="empty-state compact">
                  <h3>No alerts</h3>
                  <p>Critical dispatch and control-room updates will appear here.</p>
                </div>
              `
          }
        </div>
      </div>
    </div>
  `;
}

function getFooterLinks(user) {
  const sourceLinks = user?.role
    ? [...PUBLIC_LINKS, ...(ROLE_NAV[user.role] || [])]
    : [...PUBLIC_LINKS, { href: "forgot-password.html", label: "Support", key: "support" }];

  const seen = new Set();
  return sourceLinks.filter((link) => {
    if (seen.has(link.href)) {
      return false;
    }
    seen.add(link.href);
    return true;
  });
}

export function renderShell({ currentPage, user, notificationState = {}, shellState = {} }) {
  const headerTarget = document.querySelector("[data-site-header]");
  const footerTarget = document.querySelector("[data-site-footer]");

  if (headerTarget) {
    headerTarget.innerHTML = `
      ${
        shellState.isOffline
          ? `
            <div class="network-banner network-banner-offline">
              <div class="container">
                <strong>Network offline</strong>
                <span>Live updates may pause until the connection returns.</span>
              </div>
            </div>
          `
          : ""
      }
      <div class="container nav-shell">
        <a class="brand" href="index.html">
          <span class="brand-mark">
            <img src="${BRAND_LOGO_PATH}" alt="${APP_NAME} logo" />
          </span>
          <span>
            <strong>${APP_NAME}</strong>
            <small>Smart Ambulance Tracking</small>
          </span>
        </a>
        <button class="nav-toggle" data-nav-toggle type="button" aria-expanded="false" aria-label="Open navigation">
          <span></span>
          <span></span>
          <span></span>
        </button>
        <div class="nav-panel">
          <nav class="nav-links" aria-label="Primary">
            ${renderLinks(currentPage, user)}
          </nav>
          <div class="nav-actions">
            <span class="mode-pill">${modeLabel()}</span>
            ${
              user
                ? `
                  ${renderNotificationMenu(notificationState)}
                  <a class="chip-link" data-nav-link href="${getDashboardLink(user)}">${escapeHtml(
                    ROLE_LABELS[user.role] || "Dashboard"
                  )}</a>
                  <button class="btn btn-ghost btn-sm" data-logout-button type="button">Logout</button>
                `
                : `
                  <a class="btn btn-primary btn-sm" data-nav-link href="login.html">Get Started</a>
                `
            }
          </div>
        </div>
      </div>
    `;
  }

  if (footerTarget) {
    footerTarget.innerHTML = `
      <div class="container footer-shell">
        <div class="footer-brand">
          <div class="brand">
            <span class="brand-mark brand-mark-footer">
              <img src="${BRAND_LOGO_PATH}" alt="${APP_NAME} logo" />
            </span>
            <span>
              <strong>${APP_NAME}</strong>
              <small>Smart Ambulance Tracking</small>
            </span>
          </div>
          <p>Real-time ambulance dispatch, hospital alerts, and family tracking from one connected emergency platform.</p>
          <span class="footer-team">Developed by CODECRAFTER'S</span>
        </div>
        <div class="footer-links">
          <strong>Quick Links</strong>
          ${getFooterLinks(user)
            .map(
              (link) =>
                `<a href="${link.href}" class="footer-link">${escapeHtml(link.label)}</a>`
            )
            .join("")}
        </div>
        <div class="footer-meta">
          <span>Status: ${modeLabel()}</span>
          <span>Driver updates every ${appSettings.driverLocationIntervalMs / 1000}s</span>
          <span>Default response region: Pandharpur</span>
        </div>
      </div>
    `;
  }
}

export function showToast(message, type = "info") {
  let container = document.querySelector("[data-toast-stack]");

  if (!container) {
    container = document.createElement("div");
    container.dataset.toastStack = "true";
    container.className = "toast-stack";
    document.body.appendChild(container);
  }

  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add("visible"));

  setTimeout(() => {
    toast.classList.remove("visible");
    setTimeout(() => toast.remove(), 260);
  }, 3200);
}

export function showModal({
  title = "Confirm action",
  message = "",
  confirmText = "Confirm",
  cancelText = "Cancel",
  fields = [],
  detailsHtml = "",
}) {
  return new Promise((resolve) => {
    const modal = document.createElement("div");
    const hasFields = Array.isArray(fields) && fields.length > 0;
    const fieldsHtml = hasFields
      ? `
        <form class="modal-form" data-modal-form>
          <div class="modal-field-stack">
            ${fields
              .map((field) => {
                if (field.type === "checkbox") {
                  return `
                    <label class="modal-check">
                      <input
                        type="checkbox"
                        name="${escapeHtml(field.name)}"
                        ${field.checked ? "checked" : ""}
                      />
                      <span>
                        <strong>${escapeHtml(field.label || field.name)}</strong>
                        ${field.description ? `<small>${escapeHtml(field.description)}</small>` : ""}
                      </span>
                    </label>
                  `;
                }

                if (field.type === "select") {
                  return `
                    <label class="form-group modal-form-group">
                      <span class="modal-field-label">${escapeHtml(field.label || field.name)}</span>
                      <select name="${escapeHtml(field.name)}" ${field.required ? "required" : ""}>
                        ${(field.options || [])
                          .map(
                            (option) => `
                              <option value="${escapeHtml(option.value || "")}" ${
                                String(option.value || "") === String(field.value || "") ? "selected" : ""
                              }>
                                ${escapeHtml(option.label || option.value || "")}
                              </option>
                            `
                          )
                          .join("")}
                      </select>
                      ${
                        field.description
                          ? `<small class="modal-field-help">${escapeHtml(field.description)}</small>`
                          : ""
                      }
                    </label>
                  `;
                }

                return `
                  <label class="form-group modal-form-group">
                    <span class="modal-field-label">${escapeHtml(field.label || field.name)}</span>
                    <input
                      type="${escapeHtml(field.type || "text")}"
                      name="${escapeHtml(field.name)}"
                      value="${escapeHtml(field.value || "")}"
                      placeholder="${escapeHtml(field.placeholder || "")}"
                      ${field.required ? "required" : ""}
                    />
                    ${
                      field.description
                        ? `<small class="modal-field-help">${escapeHtml(field.description)}</small>`
                        : ""
                    }
                  </label>
                `;
              })
              .join("")}
          </div>
        </form>
      `
      : "";

    modal.className = "modal-backdrop";
    modal.innerHTML = `
      <div class="modal-card">
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(message)}</p>
        ${detailsHtml ? `<div class="modal-copy">${detailsHtml}</div>` : ""}
        ${fieldsHtml}
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-modal-cancel>${escapeHtml(cancelText)}</button>
          <button type="button" class="btn btn-primary" data-modal-confirm>${escapeHtml(
            confirmText
          )}</button>
        </div>
      </div>
    `;

    const handleEscape = (event) => {
      if (event.key === "Escape") {
        cleanup(hasFields ? { confirmed: false, values: collectValues() || {} } : false);
      }
    };

    const cleanup = (result) => {
      document.removeEventListener("keydown", handleEscape);
      modal.remove();
      resolve(result);
    };

    const form = modal.querySelector("[data-modal-form]");
    const collectValues = () => {
      if (!hasFields || !form) {
        return null;
      }

      return fields.reduce((values, field) => {
        const control = form.elements.namedItem(field.name);
        if (field.type === "checkbox") {
          values[field.name] = Boolean(control?.checked);
        } else {
          values[field.name] = control?.value ?? "";
        }
        return values;
      }, {});
    };

    modal.addEventListener("click", (event) => {
      if (event.target === modal) {
        cleanup(hasFields ? { confirmed: false, values: collectValues() || {} } : false);
      }
    });

    modal
      .querySelector("[data-modal-cancel]")
      .addEventListener("click", () =>
        cleanup(hasFields ? { confirmed: false, values: collectValues() || {} } : false)
      );
    modal.querySelector("[data-modal-confirm]").addEventListener("click", () =>
      cleanup(hasFields ? { confirmed: true, values: collectValues() || {} } : true)
    );

    document.addEventListener("keydown", handleEscape);

    document.body.appendChild(modal);
  });
}

export function renderEmptyState(container, title, description, actionHtml = "") {
  if (!container) {
    return;
  }

  container.innerHTML = `
    <div class="empty-state">
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(description)}</p>
      ${actionHtml}
    </div>
  `;
}
