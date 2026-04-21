import { isOneSignalEnabled } from "../onesignal-config.js";
import { sendOneSignalBroadcastPush } from "../core/notifications.js";
import { renderRequestCards, renderStatCards } from "../core/renderers.js";
import { bootstrapPage } from "../core/shell.js";
import {
  sendAdminBroadcast,
  subscribeBroadcasts,
  subscribeNotifications,
  subscribeUsers,
} from "../core/store.js";
import { capitalizeWords, formatDateTime } from "../core/utils.js";
import { showToast } from "../core/ui.js";

document.addEventListener("DOMContentLoaded", async () => {
  const { user } = await bootstrapPage({
    currentPage: "admin-broadcasts",
    requireAuth: true,
    allowedRoles: ["admin"],
  });
  if (!user) {
    return;
  }

  const statsTarget = document.getElementById("admin-broadcast-stats");
  const historyTarget = document.getElementById("admin-broadcast-history");
  const form = document.getElementById("admin-broadcast-form");

  let broadcasts = [];
  let users = [];
  let notifications = [];

  function deliverySummary(broadcastId) {
    const related = notifications.filter(
      (item) => item.payload?.broadcastId === broadcastId
    );

    return {
      sent: related.length,
      delivered: related.filter((item) => item.deliveredAt).length,
      opened: related.filter((item) => item.openedAt).length,
      read: related.filter((item) => item.readAt).length,
    };
  }

  function render() {
    const deliveryTotals = broadcasts.reduce(
      (summary, item) => {
        const delivery = deliverySummary(item.id);
        summary.sent += delivery.sent;
        summary.delivered += delivery.delivered;
        summary.opened += delivery.opened;
        summary.read += delivery.read;
        return summary;
      },
      { sent: 0, delivered: 0, opened: 0, read: 0 }
    );

    renderStatCards(statsTarget, [
      {
        label: "Total broadcasts",
        value: broadcasts.length,
        helper: "Custom admin messages sent from this control room",
      },
      {
        label: "Delivered alerts",
        value: deliveryTotals.delivered,
        helper: `${deliveryTotals.sent} sent • ${deliveryTotals.read} read`,
      },
      {
        label: "Push gateway",
        value: isOneSignalEnabled() ? "Web Setup Ready" : "Not Configured",
        badge: isOneSignalEnabled() ? "OneSignal" : "Missing App ID",
        badgeTone: isOneSignalEnabled() ? "tone-success" : "tone-warning",
        helper: isOneSignalEnabled()
          ? "Browser subscriptions can connect. Sending push to all devices must be done from OneSignal Dashboard or a backend."
          : "Add the correct OneSignal App ID to this project first.",
      },
      {
        label: "Platform users",
        value: users.length,
        helper: "Current accounts that receive in-app broadcasts",
      },
    ]);

    renderRequestCards(
      historyTarget,
      broadcasts.map((item) => {
        const delivery = deliverySummary(item.id);
        return {
          title: item.title || "Broadcast",
          subtitle: `Sent ${formatDateTime(item.createdAt)} • ${item.recipientCount || 0} recipients`,
          badge: capitalizeWords(item.pushStatus || "not_requested"),
          badgeTone:
            item.pushStatus === "sent"
              ? "tone-success"
              : item.pushRequested
                ? "tone-warning"
                : "tone-info",
          body: `
            <p>${item.message || ""}</p>
            <div class="key-value-grid">
              <div class="key-value">
                <strong>Priority</strong>
                <span>${capitalizeWords(item.priority || "high")}</span>
              </div>
              <div class="key-value">
                <strong>Audience</strong>
                <span>All users</span>
              </div>
              <div class="key-value">
                <strong>Push</strong>
                <span>${capitalizeWords(item.pushStatus || "not_requested")}</span>
              </div>
              <div class="key-value">
                <strong>Delivered</strong>
                <span>${delivery.delivered}/${delivery.sent || item.recipientCount || 0}</span>
              </div>
              <div class="key-value">
                <strong>Opened</strong>
                <span>${delivery.opened}</span>
              </div>
              <div class="key-value">
                <strong>Read</strong>
                <span>${delivery.read}</span>
              </div>
              <div class="key-value">
                <strong>CTA</strong>
                <span>${item.ctaUrl || "No link"}</span>
              </div>
            </div>
          `,
        };
      }),
      "No broadcasts have been sent yet."
    );
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(form);
    const title = String(formData.get("title") || "").trim();
    const message = String(formData.get("message") || "").trim();
    const priority = String(formData.get("priority") || "high");
    const ctaUrl = String(formData.get("ctaUrl") || "").trim();
    const sendPush = formData.get("sendPush") === "on";

    try {
      const pushResult = sendPush
        ? await sendOneSignalBroadcastPush({
            title,
            message,
            url: ctaUrl,
          })
        : { sent: false, reason: "not_requested" };

      const broadcast = await sendAdminBroadcast({
        title,
        message,
        priority,
        ctaUrl,
        sendPush,
        createdBy: user.uid,
        pushResult,
      });

      form.reset();
      document.getElementById("broadcast-priority").value = "high";
      document.getElementById("broadcast-send-push").checked = true;

      if (pushResult.sent) {
        showToast(`Broadcast sent to ${broadcast.recipientCount} users and OneSignal push delivered.`, "success");
      } else if (sendPush) {
        showToast(
          `Broadcast sent in-app to ${broadcast.recipientCount} users. Push send skipped: ${pushResult.reason}`,
          "success"
        );
      } else {
        showToast(`Broadcast sent in-app to ${broadcast.recipientCount} users.`, "success");
      }
    } catch (error) {
      showToast(error.message || "Unable to send broadcast right now.", "error");
    }
  });

  await subscribeUsers((nextUsers) => {
    users = nextUsers;
    render();
  });

  await subscribeNotifications((nextNotifications) => {
    notifications = nextNotifications;
    render();
  });

  await subscribeBroadcasts((nextBroadcasts) => {
    broadcasts = nextBroadcasts;
    render();
  });
});
