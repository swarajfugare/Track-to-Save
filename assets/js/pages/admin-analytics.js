import { clearDynamicLayers, createMap, fitToPoints, upsertCircle, upsertMarker } from "../core/maps.js";
import { renderStatCards } from "../core/renderers.js";
import { bootstrapPage } from "../core/shell.js";
import { subscribeEmergencies, subscribeUsers, sweepExpiredBedReservations } from "../core/store.js";
import {
  capitalizeWords,
  escapeHtml,
  formatEta,
  formatTimeRemaining,
} from "../core/utils.js";

document.addEventListener("DOMContentLoaded", async () => {
  const { user } = await bootstrapPage({
    currentPage: "admin-analytics",
    requireAuth: true,
    allowedRoles: ["admin"],
  });
  if (!user) {
    return;
  }

  const statsTarget = document.getElementById("admin-analytics-stats");
  const dispatchMixTarget = document.getElementById("analytics-dispatch-mix");
  const outcomesTarget = document.getElementById("analytics-outcomes");
  const responseTimesTarget = document.getElementById("analytics-response-times");
  const resilienceTarget = document.getElementById("analytics-resilience");
  const fleetTarget = document.getElementById("analytics-fleet");
  const hospitalsTarget = document.getElementById("analytics-hospitals");
  const insightsTarget = document.getElementById("analytics-insights");
  const hotspotsTarget = document.getElementById("analytics-hotspots");
  const map = createMap("analytics-hotspot-map");

  let users = [];
  let emergencies = [];
  let heatLayer = null;

  async function runReservationSweep() {
    try {
      await sweepExpiredBedReservations();
    } catch (error) {
      console.error(error);
    }
  }

  function average(values = []) {
    if (!values.length) {
      return 0;
    }

    return values.reduce((sum, value) => sum + Number(value || 0), 0) / values.length;
  }

  function percent(value, total) {
    if (!total) {
      return 0;
    }

    return Math.round((value / total) * 100);
  }

  function renderBarList(target, items, suffix = "") {
    target.innerHTML = items.length
      ? items
          .map(
            (item) => `
              <div class="analytics-row">
                <div class="analytics-row-head">
                  <strong>${escapeHtml(item.label)}</strong>
                  <span>${escapeHtml(String(item.value))}${suffix}</span>
                </div>
                ${item.meta ? `<p class="muted-text">${escapeHtml(item.meta)}</p>` : ""}
                <div class="analytics-bar">
                  <span style="width: ${Math.max(6, Math.min(100, item.percent || 0))}%"></span>
                </div>
              </div>
            `
          )
          .join("")
      : `
          <div class="empty-state compact">
            <h3>No analytics yet</h3>
            <p>Data will appear after trips, users, and hospitals are active.</p>
          </div>
        `;
  }

  function renderInsights(cards = []) {
    insightsTarget.innerHTML = cards
      .map(
        (card) => `
          <article class="card quick-link-card">
            <span class="status-badge ${card.tone || "tone-info"}">${escapeHtml(card.badge)}</span>
            <h3>${escapeHtml(card.title)}</h3>
            <p class="muted-text">${escapeHtml(card.description)}</p>
          </article>
        `
      )
      .join("");
  }

  function render() {
    const drivers = users.filter((candidate) => candidate.role === "driver");
    const hospitals = users.filter((candidate) => candidate.role === "hospital");
    const completed = emergencies.filter((emergency) => emergency.status === "completed");
    const cancelled = emergencies.filter((emergency) => emergency.status === "cancelled");
    const active = emergencies.filter(
      (emergency) => !["completed", "cancelled"].includes(emergency.status)
    );
    const sosTrips = emergencies.filter((emergency) => emergency.bookingMode === "sos");
    const reservedBeds = emergencies.filter((emergency) => emergency.bedReservationStatus === "reserved");
    const avgEta = Math.round(average(emergencies.map((emergency) => Number(emergency.etaMinutes || 0))));
    const backupDispatchTrips = emergencies.filter(
      (emergency) => Number(emergency.backupDispatchCount || 0) > 0
    );

    const resolutionTimes = completed
      .map((emergency) => {
        const createdAt = new Date(emergency.createdAt || 0).getTime();
        const completedAt = new Date(emergency.completedAt || 0).getTime();
        if (!Number.isFinite(createdAt) || !Number.isFinite(completedAt) || completedAt <= createdAt) {
          return 0;
        }
        return Math.round((completedAt - createdAt) / 60000);
      })
      .filter(Boolean);
    const dispatchToPickupTimes = emergencies
      .map((emergency) => Number(emergency.responseMetrics?.dispatchToPickupMinutes || 0))
      .filter(Boolean);
    const pickupToHospitalTimes = completed
      .map((emergency) => Number(emergency.responseMetrics?.pickupToHospitalMinutes || 0))
      .filter(Boolean);

    const hotspotMap = new Map();
    emergencies.forEach((emergency) => {
      if (!emergency.patientLocation) {
        return;
      }

      const lat = Number(emergency.patientLocation.lat || 0);
      const lng = Number(emergency.patientLocation.lng || 0);
      const key = `${lat.toFixed(2)}:${lng.toFixed(2)}`;
      const existing = hotspotMap.get(key);

      if (existing) {
        existing.count += 1;
        existing.points.push(emergency.patientLocation);
      } else {
        hotspotMap.set(key, {
          key,
          count: 1,
          points: [emergency.patientLocation],
          center: {
            lat,
            lng,
          },
        });
      }
    });

    const hotspots = Array.from(hotspotMap.values())
      .map((spot) => ({
        ...spot,
        percent: percent(spot.count, emergencies.length || 1),
      }))
      .sort((left, right) => right.count - left.count);

    renderStatCards(statsTarget, [
      {
        label: "Total trips",
        value: emergencies.length,
        helper: "All recorded emergency rides",
      },
      {
        label: "SOS trips",
        value: sosTrips.length,
        badge: emergencies.length ? `${percent(sosTrips.length, emergencies.length)}%` : "0%",
        badgeTone: "tone-danger",
        helper: "One-tap critical dispatch share",
      },
      {
        label: "Completion rate",
        value: `${percent(completed.length, emergencies.length || 1)}%`,
        helper: "Trips successfully closed",
      },
      {
        label: "Average ETA",
        value: emergencies.length ? formatEta(avgEta) : "--",
        helper: "Traffic-aware dispatch estimate",
      },
      {
        label: "Avg close time",
        value: resolutionTimes.length ? formatEta(Math.round(average(resolutionTimes))) : "--",
        helper: "Created-to-completed ride duration",
      },
      {
        label: "Backup dispatches",
        value: backupDispatchTrips.length,
        helper: "Rides automatically reassigned after stale/offline dispatch",
      },
      {
        label: "Reserved beds",
        value: reservedBeds.length,
        helper: "Auto-held beds waiting for confirmation",
      },
    ]);

    renderBarList(dispatchMixTarget, [
      {
        label: "Standard bookings",
        value: emergencies.filter((emergency) => emergency.bookingMode !== "sos").length,
        percent: percent(
          emergencies.filter((emergency) => emergency.bookingMode !== "sos").length,
          emergencies.length || 1
        ),
        meta: "Manual booking flow and normal dispatch requests",
      },
      {
        label: "SOS one-tap bookings",
        value: sosTrips.length,
        percent: percent(sosTrips.length, emergencies.length || 1),
        meta: "High-priority one-tap emergencies",
      },
      {
        label: "Police-support requests",
        value: emergencies.filter((emergency) => emergency.notifyPolice).length,
        percent: percent(
          emergencies.filter((emergency) => emergency.notifyPolice).length,
          emergencies.length || 1
        ),
        meta: "Trips that requested police coordination",
      },
      {
        label: "Signal-clear requests",
        value: emergencies.filter((emergency) => emergency.clearTrafficSignals).length,
        percent: percent(
          emergencies.filter((emergency) => emergency.clearTrafficSignals).length,
          emergencies.length || 1
        ),
        meta: "Trips that requested traffic signal clearance",
      },
    ]);

    renderBarList(outcomesTarget, [
      {
        label: "Completed",
        value: completed.length,
        percent: percent(completed.length, emergencies.length || 1),
        meta: "Trips closed successfully",
      },
      {
        label: "Cancelled",
        value: cancelled.length,
        percent: percent(cancelled.length, emergencies.length || 1),
        meta: "Trips stopped from control room",
      },
      {
        label: "Still active",
        value: active.length,
        percent: percent(active.length, emergencies.length || 1),
        meta: "Open rides currently in the field",
      },
      {
        label: "Beds still reserved",
        value: reservedBeds.length,
        percent: percent(reservedBeds.length, emergencies.length || 1),
        meta: "Reservations waiting for hospital preparation",
      },
    ]);

    renderBarList(responseTimesTarget, [
      {
        label: "Dispatch to pickup",
        value: dispatchToPickupTimes.length ? formatEta(Math.round(average(dispatchToPickupTimes))) : "--",
        percent: dispatchToPickupTimes.length ? Math.max(12, 100 - Math.min(90, Math.round(average(dispatchToPickupTimes) * 4))) : 8,
        meta: `${dispatchToPickupTimes.length} rides recorded with pickup arrival timestamps`,
      },
      {
        label: "Pickup to hospital",
        value: pickupToHospitalTimes.length ? formatEta(Math.round(average(pickupToHospitalTimes))) : "--",
        percent: pickupToHospitalTimes.length ? Math.max(12, 100 - Math.min(90, Math.round(average(pickupToHospitalTimes) * 3))) : 8,
        meta: `${pickupToHospitalTimes.length} verified rides recorded with hospital arrival timestamps`,
      },
      {
        label: "Full ride closure",
        value: resolutionTimes.length ? formatEta(Math.round(average(resolutionTimes))) : "--",
        percent: resolutionTimes.length ? Math.max(12, 100 - Math.min(90, Math.round(average(resolutionTimes) * 2))) : 8,
        meta: `${completed.length} completed rides included in this report`,
      },
    ]);

    renderBarList(resilienceTarget, [
      {
        label: "Backup dispatch activations",
        value: backupDispatchTrips.length,
        percent: percent(backupDispatchTrips.length, emergencies.length || 1),
        meta: "Automatic reassignment after offline or stale driver telemetry",
      },
      {
        label: "Driver GPS freshness",
        value: drivers.filter((driver) => {
          const lastUpdate = new Date(driver.lastLocationUpdate || 0).getTime();
          return Number.isFinite(lastUpdate) && Date.now() - lastUpdate <= 1000 * 90;
        }).length,
        percent: percent(
          drivers.filter((driver) => {
            const lastUpdate = new Date(driver.lastLocationUpdate || 0).getTime();
            return Number.isFinite(lastUpdate) && Date.now() - lastUpdate <= 1000 * 90;
          }).length,
          drivers.length || 1
        ),
        meta: "Drivers reporting location within the last 90 seconds",
      },
      {
        label: "Auto-completed by geofence",
        value: completed.filter((emergency) => emergency.autoCompletedByGeofence).length,
        percent: percent(
          completed.filter((emergency) => emergency.autoCompletedByGeofence).length,
          completed.length || 1
        ),
        meta: "Trips closed automatically when the ambulance reached the hospital zone",
      },
    ]);

    const driverTrips = drivers
      .map((driver) => {
        const handledTrips = emergencies.filter((emergency) => emergency.driverId === driver.uid);
        return {
          label: driver.name || "Driver",
          value: handledTrips.length,
          percent: percent(handledTrips.length, emergencies.length || 1),
          meta: `${capitalizeWords(driver.status || "available")} • ${
            completed.filter((emergency) => emergency.driverId === driver.uid).length
          } completed`,
        };
      })
      .sort((left, right) => right.value - left.value)
      .slice(0, 6);

    renderBarList(fleetTarget, driverTrips);

    const hospitalCapacity = hospitals
      .map((hospital) => {
        const incoming = active.filter((emergency) => emergency.hospitalId === hospital.uid).length;
        const totalBeds = Number(hospital.availableBeds || 0) + incoming;
        const occupancy = totalBeds > 0 ? Math.max(0, totalBeds - Number(hospital.availableBeds || 0)) : 0;
        return {
          label: hospital.name || "Hospital",
          value: `${hospital.availableBeds || 0}/${totalBeds || hospital.availableBeds || 0}`,
          percent: totalBeds ? percent(occupancy, totalBeds) : 0,
          meta: `${incoming} incoming • ${hospital.icuBeds || 0} ICU beds • ${
            hospital.ambulanceCount || 0
          } ambulances`,
        };
      })
      .sort((left, right) => right.percent - left.percent)
      .slice(0, 6);

    renderBarList(hospitalsTarget, hospitalCapacity);
    renderBarList(
      hotspotsTarget,
      hotspots.slice(0, 6).map((spot, index) => ({
        label: `Hotspot ${index + 1}`,
        value: `${spot.count} cases`,
        percent: spot.percent,
        meta: `${spot.center.lat.toFixed(3)}, ${spot.center.lng.toFixed(3)}`,
      }))
    );

    const busiestHospital = hospitals
      .map((hospital) => ({
        hospital,
        trips: emergencies.filter((emergency) => emergency.hospitalId === hospital.uid).length,
      }))
      .sort((left, right) => right.trips - left.trips)[0];

    const busiestDriver = drivers
      .map((driver) => ({
        driver,
        trips: emergencies.filter((emergency) => emergency.driverId === driver.uid).length,
      }))
      .sort((left, right) => right.trips - left.trips)[0];

    renderInsights([
      {
        badge: "SOS",
        tone: "tone-danger",
        title: `${sosTrips.filter((emergency) => !["completed", "cancelled"].includes(emergency.status)).length} live SOS rides`,
        description: "Critical one-tap bookings currently demand the fastest dispatch focus.",
      },
      {
        badge: "Driver",
        tone: "tone-info",
        title: busiestDriver?.driver?.name || "No driver data yet",
        description: busiestDriver
          ? `Handled ${busiestDriver.trips} trips so far and currently shows ${capitalizeWords(
              busiestDriver.driver.status || "available"
            )} status.`
          : "Driver workload will appear once rides are active.",
      },
      {
        badge: "Hospital",
        tone: "tone-warning",
        title: busiestHospital?.hospital?.name || "No hospital data yet",
        description: busiestHospital
          ? `This facility has received ${busiestHospital.trips} ride assignments so far.`
          : "Hospital utilization insights will appear after dispatches start.",
      },
      {
        badge: "Backup",
        tone: backupDispatchTrips.length ? "tone-warning" : "tone-success",
        title: backupDispatchTrips.length
          ? `${backupDispatchTrips.length} rides needed backup dispatch`
          : "No backup dispatch handoffs yet",
        description: backupDispatchTrips.length
          ? "The control flow automatically reassigned these rides after stale or offline fleet telemetry."
          : "Assigned driver telemetry has remained stable across the recorded ride set.",
      },
      {
        badge: "Beds",
        tone: reservedBeds.length ? "tone-warning" : "tone-success",
        title: reservedBeds.length
          ? `${reservedBeds.length} beds are on timer hold`
          : "No beds are waiting on timer expiry",
        description: reservedBeds.length
          ? `Next expiry in ${formatTimeRemaining(
              reservedBeds
                .map((emergency) => emergency.bedReservationExpiresAt)
                .sort()[0]
            )}.`
          : "The hospital reservation queue is currently clear.",
      },
    ]);

    if (map) {
      clearDynamicLayers(map);
      if (heatLayer) {
        map.removeLayer(heatLayer);
        heatLayer = null;
      }

      if (typeof window.L?.heatLayer === "function") {
        const heatPoints = emergencies
          .filter((emergency) => emergency.patientLocation)
          .map((emergency) => [
            Number(emergency.patientLocation.lat || 0),
            Number(emergency.patientLocation.lng || 0),
            emergency.bookingMode === "sos" ? 1 : 0.55,
          ]);

        if (heatPoints.length) {
          heatLayer = window.L.heatLayer(heatPoints, {
            radius: 26,
            blur: 22,
            maxZoom: 15,
            gradient: {
              0.2: "#0f6fff",
              0.45: "#38bdf8",
              0.65: "#f59e0b",
              1.0: "#b91c1c",
            },
          }).addTo(map);
        }
      }

      hotspots.slice(0, 10).forEach((spot, index) => {
        const color =
          spot.count >= 5 ? "#b91c1c" : spot.count >= 3 ? "#f59e0b" : "#0f6fff";
        upsertCircle(map, `hotspot-${index}`, spot.center, {
          color,
          fillColor: color,
          fillOpacity: 0.18,
          radius: 220 + spot.count * 160,
          weight: 2,
        });
        upsertMarker(map, `hotspot-marker-${index}`, spot.center, {
          label: String(spot.count),
          color,
          popup: `Hotspot ${index + 1} • ${spot.count} emergencies`,
        });
      });

      if (hotspots.length) {
        fitToPoints(
          map,
          hotspots.map((spot) => spot.center),
          { maxZoom: 14 }
        );
      }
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
