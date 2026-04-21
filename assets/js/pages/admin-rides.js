import {
  clearDynamicLayers,
  createMap,
  fitToPoints,
  upsertCircle,
  upsertMarker,
  upsertPolyline,
} from "../core/maps.js";
import { renderEmergencySummary, renderRequestCards, renderStatCards, renderTableRows } from "../core/renderers.js";
import { bootstrapPage } from "../core/shell.js";
import { setEmergencyStatus, subscribeEmergencies, subscribeUsers, sweepExpiredBedReservations } from "../core/store.js";
import {
  capitalizeWords,
  escapeHtml,
  formatDateTime,
  formatTimeRemaining,
  getQueryParam,
  isActiveEmergency,
} from "../core/utils.js";
import { showModal, showToast } from "../core/ui.js";

document.addEventListener("DOMContentLoaded", async () => {
  const { user } = await bootstrapPage({
    currentPage: "admin-rides",
    requireAuth: true,
    allowedRoles: ["admin"],
  });
  if (!user) {
    return;
  }

  const statsTarget = document.getElementById("admin-ride-stats");
  const activeTarget = document.getElementById("admin-active-rides");
  const detailsTarget = document.getElementById("admin-ride-details");
  const emptyTarget = document.getElementById("admin-ride-empty");
  const form = document.getElementById("admin-ride-form");
  const statusField = document.getElementById("admin-ride-status");
  const noteField = document.getElementById("admin-ride-note");
  const completeButton = document.getElementById("admin-ride-complete");
  const cancelButton = document.getElementById("admin-ride-cancel");
  const historyTable = document.getElementById("admin-ride-history-table");
  const map = createMap("admin-rides-map");

  let users = [];
  let emergencies = [];
  let selectedRideId = getQueryParam("rideId") || "";

  function getSelectedRide() {
    return emergencies.find((emergency) => emergency.id === selectedRideId) || null;
  }

  async function runReservationSweep() {
    try {
      await sweepExpiredBedReservations();
    } catch (error) {
      console.error(error);
    }
  }

  function selectRide(rideId) {
    selectedRideId = rideId || "";
    render();
  }

  function renderSelectedRide(ride) {
    const driver = users.find((candidate) => candidate.uid === ride?.driverId);
    const hospital = users.find((candidate) => candidate.uid === ride?.hospitalId);

    emptyTarget.classList.toggle("hidden", Boolean(ride));
    detailsTarget.classList.toggle("hidden", !ride);
    form.classList.toggle("hidden", !ride);

    if (!ride) {
      detailsTarget.innerHTML = "";
      noteField.value = "";
      if (map) {
        clearDynamicLayers(map);
      }
      return;
    }

    statusField.value = ride.status || "assigned";

    detailsTarget.innerHTML = renderEmergencySummary(ride, {
      title: "Ride command summary",
      footerHtml: `
        <div class="key-value-grid">
          <div class="key-value">
            <strong>Booking mode</strong>
            <span>${escapeHtml(capitalizeWords(ride.bookingMode || "standard"))}</span>
          </div>
          <div class="key-value">
            <strong>Priority</strong>
            <span>${escapeHtml(capitalizeWords(ride.priority || "standard"))}</span>
          </div>
          <div class="key-value">
            <strong>Police alert</strong>
            <span>${ride.notifyPolice ? "Requested" : "No"}</span>
          </div>
          <div class="key-value">
            <strong>Signal clearance</strong>
            <span>${ride.clearTrafficSignals ? "Requested" : "No"}</span>
          </div>
          <div class="key-value">
            <strong>Bed reservation</strong>
            <span>${escapeHtml(capitalizeWords(ride.bedReservationStatus || "none"))}</span>
          </div>
          <div class="key-value">
            <strong>Timer</strong>
            <span>${escapeHtml(formatTimeRemaining(ride.bedReservationExpiresAt))}</span>
          </div>
          <div class="key-value">
            <strong>Hospital match</strong>
            <span>${escapeHtml(ride.hospitalMatchedSpecialty || ride.emergencyType || "general")}</span>
          </div>
          <div class="key-value">
            <strong>Verification</strong>
            <span>${escapeHtml(capitalizeWords(ride.verificationStatus || "pending"))}</span>
          </div>
          <div class="key-value">
            <strong>Backup dispatches</strong>
            <span>${escapeHtml(String(ride.backupDispatchCount || 0))}</span>
          </div>
          <div class="key-value">
            <strong>Pickup response</strong>
            <span>${escapeHtml(
              ride.responseMetrics?.dispatchToPickupMinutes
                ? `${ride.responseMetrics.dispatchToPickupMinutes} min`
                : "Pending"
            )}</span>
          </div>
        </div>
        <div class="info-banner">
          <div class="icon-circle">D</div>
          <div>
            <strong>${escapeHtml(driver?.name || ride.driverName || "Driver pending")}</strong>
            <p>${escapeHtml(hospital?.name || ride.hospitalName || "Hospital pending")} • Updated ${escapeHtml(formatDateTime(ride.updatedAt))}</p>
          </div>
        </div>
        ${
          ride.hospitalSelectionReason
            ? `
              <div class="info-banner">
                <div class="icon-circle">H</div>
                <div>
                  <strong>Hospital selection reason</strong>
                  <p>${escapeHtml(ride.hospitalSelectionReason)}</p>
                </div>
              </div>
            `
            : ""
        }
        <div class="button-row app-note">
          <a class="btn btn-ghost btn-sm" href="live-tracking.html?trackingId=${escapeHtml(ride.trackingId)}">Open Live Tracking</a>
        </div>
      `,
    });

    if (!map) {
      return;
    }

    clearDynamicLayers(map);
    const points = [];

    if (ride.patientLocation) {
      upsertMarker(map, "patient", ride.patientLocation, {
        label: "P",
        color: ride.bookingMode === "sos" ? "#b91c1c" : "#ef4444",
        popup: ride.patientName || "Patient",
      });
      upsertCircle(map, "patient", ride.patientLocation, {
        color: "#ef4444",
        fillColor: "#ef4444",
        radius: Number(ride.patientLocationAccuracy || 80),
      });
      points.push(ride.patientLocation);
    }

    if (driver?.location) {
      upsertMarker(map, "driver", driver.location, {
        label: "A",
        color: "#0f6fff",
        popup: driver.name,
      });
      points.push(driver.location);
    }

    if (hospital?.location) {
      upsertMarker(map, "hospital", hospital.location, {
        label: "H",
        color: "#16a34a",
        popup: hospital.name,
      });
      points.push(hospital.location);
    }

    if (ride.routePath?.length) {
      upsertPolyline(map, "route", ride.routePath, {
        color:
          ride.trafficLevel === "heavy"
            ? "#ef4444"
            : ride.trafficLevel === "moderate"
              ? "#f59e0b"
              : "#16a34a",
      });
    }

    if (points.length) {
      fitToPoints(map, points);
    }
  }

  function render() {
    const activeRides = emergencies.filter((emergency) => isActiveEmergency(emergency));
    const resolvedRides = emergencies.filter((emergency) => !isActiveEmergency(emergency));
    const sosRides = emergencies.filter((emergency) => emergency.bookingMode === "sos");

    if (!selectedRideId && emergencies.length) {
      selectedRideId = activeRides[0]?.id || emergencies[0]?.id || "";
    }

    renderStatCards(statsTarget, [
      {
        label: "Active rides",
        value: activeRides.length,
        badge: activeRides.length ? "Live" : "Clear",
        badgeTone: activeRides.length ? "tone-danger" : "tone-success",
        helper: "Open ambulance transfers",
      },
      {
        label: "Completed rides",
        value: emergencies.filter((emergency) => emergency.status === "completed").length,
        helper: "Closed transfers",
      },
      {
        label: "Cancelled rides",
        value: emergencies.filter((emergency) => emergency.status === "cancelled").length,
        helper: "Trips stopped from control room",
      },
      {
        label: "SOS rides",
        value: sosRides.length,
        helper: "Critical one-tap bookings",
      },
    ]);

    renderRequestCards(
      activeTarget,
      activeRides.map((ride) => ({
        title: `${ride.patientName || "Patient"} • ${ride.trackingId}`,
        subtitle: `Driver ${ride.driverName || "Pending"} • Hospital ${ride.hospitalName || "Pending"}`,
        badge: ride.bookingMode === "sos" ? "SOS" : ride.status,
        badgeTone: ride.bookingMode === "sos" ? "tone-danger" : ride.status === "arrived" ? "tone-warning" : "tone-info",
        body: `
          <div class="key-value-grid">
            <div class="key-value">
              <strong>ETA</strong>
              <span>${escapeHtml(String(ride.etaMinutes || 0))} min</span>
            </div>
            <div class="key-value">
              <strong>Traffic</strong>
              <span>${escapeHtml(capitalizeWords(ride.trafficLevel || "moderate"))}</span>
            </div>
            <div class="key-value">
              <strong>Bed timer</strong>
              <span>${escapeHtml(formatTimeRemaining(ride.bedReservationExpiresAt))}</span>
            </div>
            <div class="key-value">
              <strong>Updated</strong>
              <span>${escapeHtml(formatDateTime(ride.updatedAt))}</span>
            </div>
          </div>
          <div class="button-row app-note">
            <button class="btn btn-primary btn-sm" type="button" data-select-ride="${escapeHtml(ride.id)}">Control Ride</button>
            <a class="btn btn-ghost btn-sm" href="live-tracking.html?trackingId=${escapeHtml(ride.trackingId)}">Open Tracking</a>
          </div>
        `,
      })),
      "No open rides are active right now."
    );

    renderTableRows(
      historyTable,
      resolvedRides
        .map(
          (ride) => `
            <tr ${ride.id === selectedRideId ? 'class="row-selected"' : ""}>
              <td>${escapeHtml(ride.trackingId)}</td>
              <td>${escapeHtml(ride.patientName || "Patient")}</td>
              <td>${escapeHtml(capitalizeWords(ride.status || "completed"))}</td>
              <td>${escapeHtml(formatDateTime(ride.updatedAt))}</td>
              <td>
                <div class="table-actions">
                  <button class="btn btn-ghost btn-sm" type="button" data-select-ride="${escapeHtml(ride.id)}">Review</button>
                </div>
              </td>
            </tr>
          `
        )
        .join("")
    );

    renderSelectedRide(getSelectedRide());
  }

  activeTarget.addEventListener("click", (event) => {
    const selectButton = event.target.closest("[data-select-ride]");
    if (!selectButton) {
      return;
    }

    selectRide(selectButton.dataset.selectRide);
  });

  historyTable.addEventListener("click", (event) => {
    const selectButton = event.target.closest("[data-select-ride]");
    if (!selectButton) {
      return;
    }

    selectRide(selectButton.dataset.selectRide);
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const ride = getSelectedRide();
    if (!ride) {
      showToast("Select a ride before updating status.", "error");
      return;
    }

    try {
      await setEmergencyStatus(ride.id, statusField.value, {
        reason: noteField.value.trim(),
      });
      noteField.value = "";
      showToast("Ride status updated.", "success");
    } catch (error) {
      showToast(error.message || "Unable to update the ride.", "error");
    }
  });

  completeButton.addEventListener("click", async () => {
    const ride = getSelectedRide();
    if (!ride) {
      return;
    }

    try {
      await setEmergencyStatus(ride.id, "completed");
      noteField.value = "";
      showToast("Ride closed successfully.", "success");
    } catch (error) {
      showToast(error.message || "Unable to close the ride.", "error");
    }
  });

  cancelButton.addEventListener("click", async () => {
    const ride = getSelectedRide();
    if (!ride) {
      return;
    }

    const confirmation = await showModal({
      title: "Cancel selected ride",
      message:
        "This will stop the selected trip, release the assigned driver, and free any reserved hospital bed.",
      confirmText: "Cancel Ride",
      cancelText: "Keep Ride",
    });

    if (!confirmation) {
      return;
    }

    try {
      await setEmergencyStatus(ride.id, "cancelled", {
        reason: noteField.value.trim() || "Cancelled from admin ride controls",
      });
      noteField.value = "";
      showToast("Ride cancelled and released back to the system.", "success");
    } catch (error) {
      showToast(error.message || "Unable to cancel the ride.", "error");
    }
  });

  await runReservationSweep();
  window.setInterval(runReservationSweep, 30000);

  await subscribeUsers((nextUsers) => {
    users = nextUsers;
    render();
  });

  await subscribeEmergencies((nextEmergencies) => {
    emergencies = nextEmergencies;
    render();
  });
});
