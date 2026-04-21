import { clearDynamicLayers, createMap, fitToPoints, upsertMarker, upsertPolyline } from "../core/maps.js";
import { renderRequestCards, renderStatCards } from "../core/renderers.js";
import { bootstrapPage } from "../core/shell.js";
import { subscribeEmergencies, subscribeUsers, sweepExpiredBedReservations } from "../core/store.js";
import { capitalizeWords, escapeHtml, formatDateTime, isActiveEmergency } from "../core/utils.js";

document.addEventListener("DOMContentLoaded", async () => {
  const { user } = await bootstrapPage({
    currentPage: "admin-dashboard",
    requireAuth: true,
    allowedRoles: ["admin"],
  });
  if (!user) {
    return;
  }

  const statsTarget = document.getElementById("admin-overview-stats");
  const emergenciesTarget = document.getElementById("admin-emergencies");
  const map = createMap("admin-dashboard-map");

  let users = [];
  let emergencies = [];

  async function runReservationSweep() {
    try {
      await sweepExpiredBedReservations();
    } catch (error) {
      console.error(error);
    }
  }

  function render() {
    const drivers = users.filter((candidate) => candidate.role === "driver");
    const hospitals = users.filter((candidate) => candidate.role === "hospital");
    const activeEmergencies = emergencies.filter((emergency) => isActiveEmergency(emergency));
    const sosEmergencies = activeEmergencies.filter((emergency) => emergency.bookingMode === "sos");
    const reservedBeds = activeEmergencies.filter(
      (emergency) => emergency.bedReservationStatus === "reserved"
    );

    renderStatCards(statsTarget, [
      {
        label: "Active emergencies",
        value: activeEmergencies.length,
        badge: activeEmergencies.length ? "Live" : "Clear",
        badgeTone: activeEmergencies.length ? "tone-danger" : "tone-success",
        helper: "Open requests across the platform",
      },
      {
        label: "SOS dispatches",
        value: sosEmergencies.length,
        helper: "Critical one-tap emergencies in progress",
      },
      {
        label: "Available drivers",
        value: drivers.filter((driver) => driver.status === "available").length,
        helper: "Ambulances ready for dispatch",
      },
      {
        label: "Reserved beds",
        value: reservedBeds.length,
        helper: "Hospital beds held by the auto-reserve timer",
      },
      {
        label: "Hospitals online",
        value: hospitals.length,
        helper: "Connected care facilities",
      },
      {
        label: "Trips completed",
        value: emergencies.filter((emergency) => emergency.status === "completed").length,
        helper: "Historical finished ambulance transfers",
      },
    ]);

    renderRequestCards(
      emergenciesTarget,
      activeEmergencies.map((emergency) => ({
        title: `${emergency.patientName || "Patient"} • ${emergency.trackingId}`,
        subtitle: `Driver ${emergency.driverName || "Pending"} • Hospital ${emergency.hospitalName || "Pending"}`,
        badge: emergency.bookingMode === "sos" ? "SOS" : emergency.status,
        badgeTone: emergency.bookingMode === "sos" ? "tone-danger" : emergency.status === "arrived" ? "tone-warning" : "tone-info",
        body: `
          <div class="key-value-grid">
            <div class="key-value">
              <strong>Status</strong>
              <span>${escapeHtml(capitalizeWords(emergency.status || "assigned"))}</span>
            </div>
            <div class="key-value">
              <strong>ETA</strong>
              <span>${escapeHtml(String(emergency.etaMinutes || 0))} min</span>
            </div>
            <div class="key-value">
              <strong>Traffic</strong>
              <span>${escapeHtml(capitalizeWords(emergency.trafficLevel || "moderate"))}</span>
            </div>
            <div class="key-value">
              <strong>Updated</strong>
              <span>${escapeHtml(formatDateTime(emergency.updatedAt))}</span>
            </div>
          </div>
          <div class="button-row app-note">
            <a class="btn btn-primary btn-sm" href="admin-rides.html?rideId=${escapeHtml(emergency.id)}">Control Ride</a>
            <a class="btn btn-ghost btn-sm" href="live-tracking.html?trackingId=${escapeHtml(emergency.trackingId)}">Open Tracking</a>
          </div>
        `,
      })),
      "Emergency requests will appear here once patients start booking ambulances."
    );

    if (!map) {
      return;
    }

    clearDynamicLayers(map);
    const points = [];

    hospitals.forEach((hospital) => {
      if (!hospital.location) {
        return;
      }

      upsertMarker(map, hospital.uid, hospital.location, {
        label: "H",
        color: "#0f6fff",
        popup: hospital.name,
      });
      points.push(hospital.location);
    });

    drivers.forEach((driver) => {
      if (!driver.location) {
        return;
      }

      upsertMarker(map, driver.uid, driver.location, {
        label: "A",
        color: driver.status === "available" ? "#16a34a" : "#f59e0b",
        popup: `${driver.name} • ${capitalizeWords(driver.status || "available")}`,
      });
      points.push(driver.location);
    });

    activeEmergencies.forEach((emergency) => {
      if (emergency.patientLocation) {
        upsertMarker(map, emergency.id, emergency.patientLocation, {
          label: "P",
          color: emergency.bookingMode === "sos" ? "#b91c1c" : "#ef4444",
          popup: `${emergency.patientName || "Patient"} • ${emergency.trackingId}`,
        });
        points.push(emergency.patientLocation);
      }

      if (emergency.routePath?.length) {
        upsertPolyline(map, `route-${emergency.id}`, emergency.routePath, {
          color:
            emergency.trafficLevel === "heavy"
              ? "#ef4444"
              : emergency.trafficLevel === "moderate"
                ? "#f59e0b"
                : "#16a34a",
        });
      }
    });

    if (points.length) {
      fitToPoints(map, points);
    }
  }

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
