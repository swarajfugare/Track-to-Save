import { explainAppError } from "../core/errors.js";
import { getBestAvailableLocation, toPlainLocation } from "../core/location.js";
import { clearDynamicLayers, createMap, fitToPoints, upsertCircle, upsertMarker, upsertPolyline } from "../core/maps.js";
import { renderEmergencySummary, renderRequestCards, renderStatCards } from "../core/renderers.js";
import { bootstrapPage } from "../core/shell.js";
import { dispatchEmergency, logFamilyAlert, subscribeEmergencies, subscribeUsers } from "../core/store.js";
import {
  buildShareUrl,
  buildSmsUrl,
  buildVerificationQrUrl,
  buildWhatsAppUrl,
  capitalizeWords,
  copyText,
  detectEmergencyTypeFromTranscript,
  formatDateTime,
  isActiveEmergency,
  normalizePhoneContact,
  parsePhoneContactList,
} from "../core/utils.js";
import { showModal, showToast } from "../core/ui.js";

document.addEventListener("DOMContentLoaded", async () => {
  const { user } = await bootstrapPage({
    currentPage: "patient-dashboard",
    requireAuth: true,
    allowedRoles: ["patient"],
  });
  if (!user) {
    return;
  }

  const statsTarget = document.getElementById("patient-stats");
  const activeTarget = document.getElementById("patient-active-emergency");
  const historyTarget = document.getElementById("patient-trip-history");
  const sosButton = document.getElementById("patient-sos-button");
  const voiceSosButton = document.getElementById("patient-voice-sos-button");
  const map = createMap("patient-dashboard-map");

  let users = [];
  let emergencies = [];
  let sosMapSelectionMode = false;
  let manualSosLocation = null;
  let pendingSosContext = null;

  const getActiveEmergency = () =>
    emergencies.find((emergency) => emergency.patientId === user.uid && isActiveEmergency(emergency));

  async function chooseFamilyContact(emergency) {
    const savedContacts = parsePhoneContactList(
      emergency?.familyContacts,
      emergency?.familyContact,
      user.familyContacts,
      user.emergencyContact
    );
    const selection = await showModal({
      title: "Choose family contact",
      message: "Select a family number or enter one manually before sending the alert.",
      fields: [
        {
          type: "select",
          name: "contactChoice",
          label: "Saved family numbers",
          value: "",
          options: [
            { label: "Select a saved number", value: "" },
            ...savedContacts.map((contact) => ({
              label: contact,
              value: contact,
            })),
          ],
        },
        {
          type: "tel",
          name: "manualContact",
          label: "Or enter family number manually",
          placeholder: "+91 98XXXXXXXX",
        },
      ],
      confirmText: "Continue",
    });

    if (!selection?.confirmed) {
      return "";
    }

    const selectedContact = normalizePhoneContact(
      selection.values?.manualContact || selection.values?.contactChoice || ""
    );
    if (!selectedContact) {
      showToast("Choose or enter a valid family contact number first.", "error");
      return "";
    }

    return selectedContact;
  }

  function armSosMapSelection(context = {}) {
    sosMapSelectionMode = true;
    pendingSosContext = context;
    manualSosLocation = null;
    render();
    if (map?.getContainer) {
      const container = map.getContainer();
      window.setTimeout(() => {
        map.invalidateSize();
        container.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 120);
    }
  }

  function clearSosMapSelection() {
    sosMapSelectionMode = false;
    pendingSosContext = null;
    manualSosLocation = null;
    render();
  }

  async function resolveSosLocation() {
    try {
      return await getBestAvailableLocation({
        timeout: 3000,
        warmupTimeoutMs: 3000,
        fallbackToCached: false,
      });
    } catch (error) {
      const fallbackError = new Error(
        "GPS was not detected within 3 seconds. Tap the map to choose the SOS pickup point."
      );
      fallbackError.code = "SOS_MAP_PICKER_REQUIRED";
      fallbackError.originalError = error;
      throw fallbackError;
    }
  }

  function buildFamilyMessage(emergency) {
    const shareUrl = buildShareUrl(emergency.trackingId);
    return `Emergency alert from Track2Save. Ambulance dispatched for ${
      emergency.patientName || "patient"
    }. Tracking ID ${emergency.trackingId}. Live tracking: ${shareUrl}`;
  }

  async function dispatchCriticalEmergency({ emergencyType = "general", voiceTranscript = "" } = {}) {
    const locationFix = manualSosLocation || (await resolveSosLocation());
    const emergency = await dispatchEmergency({
      patientId: user.uid,
      patientLocation: toPlainLocation(locationFix),
      patientLocationAccuracy: Number(locationFix.accuracy || 0),
      patientLocationSource: locationFix.source || "gps",
      notifyPolice: true,
      clearTrafficSignals: true,
      bookingMode: "sos",
      priority: "critical",
      sourceChannel: voiceTranscript ? "patient-dashboard-voice-sos" : "patient-dashboard-sos",
      emergencyType,
      voiceTranscript,
      familyContact: user.emergencyContact || user.phone || "",
    });

    return emergency;
  }

  const render = () => {
    const patientEmergencies = emergencies.filter((emergency) => emergency.patientId === user.uid);
    const activeEmergency = patientEmergencies.find((emergency) => isActiveEmergency(emergency));
    const driver = users.find((candidate) => candidate.uid === activeEmergency?.driverId);
    const completedTrips = patientEmergencies.filter((emergency) => emergency.status === "completed");

    renderStatCards(statsTarget, [
      {
        label: "Active emergency",
        value: activeEmergency ? "Yes" : "No",
        badge: activeEmergency?.trackingId || "Standby",
        badgeTone: activeEmergency ? "tone-danger" : "tone-success",
        helper: activeEmergency ? "Dispatch already in progress" : "Ready to book",
      },
      {
        label: "Completed trips",
        value: completedTrips.length,
        helper: "Historical ambulance transfers",
      },
      {
        label: "Live ETA",
        value: activeEmergency ? `${activeEmergency.etaMinutes || 0} min` : "--",
        helper: "Traffic-aware simulated estimate",
      },
    ]);

    activeTarget.innerHTML = renderEmergencySummary(activeEmergency, {
      title: activeEmergency
        ? "Ambulance dispatched"
        : sosMapSelectionMode
          ? "Select SOS pickup on the map"
          : "No ambulance in transit",
      emptyMessage: sosMapSelectionMode
        ? "GPS did not respond quickly enough. Tap the map to place the pickup point and dispatch SOS."
        : "Book an ambulance when you need emergency support.",
      footerHtml: activeEmergency
        ? `
          <div class="key-value-grid">
            <div class="key-value">
              <strong>Emergency type</strong>
              <span>${capitalizeWords(activeEmergency.emergencyType || "general")}</span>
            </div>
            <div class="key-value">
              <strong>Verification code</strong>
              <span>${activeEmergency.verificationOtp || "Pending"}</span>
            </div>
          </div>
          <div class="button-row">
            <a class="btn btn-primary btn-sm" href="live-tracking.html?trackingId=${activeEmergency.trackingId}">Open Live Tracking</a>
            <a class="btn btn-secondary btn-sm" href="tracking-id.html">Share Tracking ID</a>
            <button class="btn btn-ghost btn-sm" type="button" data-copy-share-link="${buildShareUrl(activeEmergency.trackingId)}">Copy Share Link</button>
            <button class="btn btn-secondary btn-sm" type="button" data-family-alert-channel="sms" data-family-alert-id="${activeEmergency.id}">SMS Family</button>
            <button class="btn btn-secondary btn-sm" type="button" data-family-alert-channel="whatsapp" data-family-alert-id="${activeEmergency.id}">WhatsApp Family</button>
          </div>
          ${
            activeEmergency.verificationQrPayload
              ? `<div class="qr-card"><img src="${buildVerificationQrUrl(
                  activeEmergency.verificationQrPayload
                )}" alt="Ambulance verification QR" /><p class="field-hint">Scan or compare this QR/code before boarding the ambulance.</p></div>`
              : ""
          }
          ${
            driver
              ? `
                <div class="info-banner">
                  <div class="icon-circle">D</div>
                  <div>
                    <strong>${driver.name}</strong>
                    <p>${
                      activeEmergency.verificationStatus === "verified"
                        ? `${driver.ambulanceNumber || "Ambulance"} is transporting the patient to ${activeEmergency.hospitalName || "the hospital"}. Pickup verified.`
                        : `${driver.ambulanceNumber || "Ambulance"} is moving toward your location. Verify with code/QR on arrival.`
                    }</p>
                  </div>
                </div>
              `
              : ""
          }
        `
        : `
          <div class="button-row">
            ${
              sosMapSelectionMode
                ? '<button class="btn btn-danger" type="button" data-cancel-sos-picker>Cancel SOS Map Mode</button>'
                : '<a class="btn btn-primary" href="book-ambulance.html">Book Ambulance</a>'
            }
          </div>
        `,
    });

    renderRequestCards(
      historyTarget,
      patientEmergencies.map((emergency) => ({
        title: `${emergency.hospitalName || "Emergency request"} • ${emergency.trackingId}`,
        subtitle: `Updated ${formatDateTime(emergency.updatedAt)}`,
        badge: emergency.status,
        badgeTone:
          emergency.status === "completed"
            ? "tone-success"
            : emergency.status === "arrived"
              ? "tone-warning"
              : "tone-info",
        body: `
          <div class="key-value-grid">
            <div class="key-value">
              <strong>Driver</strong>
              <span>${emergency.driverName || "Pending"}</span>
            </div>
            <div class="key-value">
              <strong>ETA</strong>
              <span>${emergency.etaMinutes || 0} min</span>
            </div>
            <div class="key-value">
              <strong>Type</strong>
              <span>${capitalizeWords(emergency.emergencyType || "general")}</span>
            </div>
            <div class="key-value">
              <strong>Verification</strong>
              <span>${capitalizeWords(emergency.verificationStatus || "pending")}</span>
            </div>
          </div>
          <div class="button-row app-note">
            <a class="btn btn-ghost btn-sm" href="live-tracking.html?trackingId=${emergency.trackingId}">View Tracking</a>
          </div>
        `,
      })),
      "Your recent emergencies will appear here."
    );

    if (!map) {
      return;
    }

    clearDynamicLayers(map);
    if (!activeEmergency) {
      if (sosMapSelectionMode) {
        if (manualSosLocation) {
          upsertMarker(map, "manual-sos", manualSosLocation, {
            label: "P",
            color: "#ef4444",
            popup: "Selected SOS pickup point",
          });
          upsertCircle(map, "manual-sos", manualSosLocation, {
            color: "#ef4444",
            fillColor: "#ef4444",
            radius: Number(manualSosLocation.accuracy || 80),
          });
          fitToPoints(map, [manualSosLocation]);
        }
      }
      return;
    }

    upsertMarker(map, "patient", activeEmergency.patientLocation, {
      label: "P",
      color: "#ef4444",
      popup: "Patient pickup point",
    });
    upsertCircle(map, "patient", activeEmergency.patientLocation, {
      color: "#ef4444",
      fillColor: "#ef4444",
      radius: Number(activeEmergency.patientLocationAccuracy || 80),
    });

    if (driver?.location) {
      upsertMarker(map, "driver", driver.location, {
        label: "A",
        color: "#0f6fff",
        popup: `${driver.name} • ${driver.ambulanceNumber || "Ambulance"}`,
      });
      upsertCircle(map, "driver", driver.location, {
        color: "#0f6fff",
        fillColor: "#0f6fff",
        radius: Number(driver.locationAccuracy || 60),
        fillOpacity: 0.08,
      });
    }

    if (activeEmergency.routePath?.length) {
      upsertPolyline(map, "route", activeEmergency.routePath, {
        color: activeEmergency.trafficLevel === "heavy" ? "#ef4444" : activeEmergency.trafficLevel === "moderate" ? "#f59e0b" : "#16a34a",
      });
    }

    fitToPoints(map, [activeEmergency.patientLocation, driver?.location].filter(Boolean));
  };

  await subscribeUsers((nextUsers) => {
    users = nextUsers;
    render();
  });

  await subscribeEmergencies((nextEmergencies) => {
    emergencies = nextEmergencies;
    render();
  });

  if (map) {
    map.on("click", async (event) => {
      if (!sosMapSelectionMode || getActiveEmergency()) {
        return;
      }

      manualSosLocation = {
        lat: event.latlng.lat,
        lng: event.latlng.lng,
        accuracy: 0,
        capturedAt: new Date().toISOString(),
        source: "manual sos map pin",
      };
      render();

      const confirmation = await showModal({
        title: "Dispatch SOS from selected pickup point",
        message: "Track2Save will use this map location as the emergency pickup point.",
        confirmText: "Dispatch SOS",
        cancelText: "Choose Again",
      });

      if (!confirmation) {
        return;
      }

      try {
        const emergency = await dispatchCriticalEmergency(pendingSosContext || {});
        showToast(`SOS dispatched. Tracking ID ${emergency.trackingId}.`, "success");
        clearSosMapSelection();

        if (emergency?.trackingId) {
          window.location.href = `live-tracking.html?trackingId=${emergency.trackingId}`;
        }
      } catch (error) {
        showToast(explainAppError(error), "error");
      }
    });
  }

  sosButton.addEventListener("click", async () => {
    const activeEmergency = getActiveEmergency();
    if (activeEmergency) {
      showToast("You already have an active emergency request.", "error");
      return;
    }

    const confirmation = await showModal({
      title: "Send SOS now",
      message:
        "Track2Save will immediately dispatch the nearest ambulance using your current or saved location.",
      confirmText: "Send SOS",
      cancelText: "Cancel",
    });

    if (!confirmation) {
      return;
    }

    const originalLabel = sosButton.textContent;
    sosButton.disabled = true;
    sosButton.textContent = "Sending SOS...";

    try {
      const emergency = await dispatchCriticalEmergency({
        emergencyType: "general",
      });

      showToast(
        emergency.alreadyActive
          ? "An active emergency already exists for your account."
          : `SOS dispatched. Tracking ID ${emergency.trackingId}.`,
        "success"
      );

      if (emergency?.trackingId) {
        window.location.href = `live-tracking.html?trackingId=${emergency.trackingId}`;
      }
    } catch (error) {
      if (error?.code === "SOS_MAP_PICKER_REQUIRED") {
        armSosMapSelection({
          emergencyType: "general",
        });
        showToast(error.message, "error");
      } else {
        showToast(explainAppError(error), "error");
      }
    } finally {
      sosButton.disabled = false;
      sosButton.textContent = originalLabel;
    }
  });

  voiceSosButton.addEventListener("click", async () => {
    const SpeechRecognitionClass =
      window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognitionClass) {
      showToast("Voice SOS is not supported in this browser.", "error");
      return;
    }

    const activeEmergency = getActiveEmergency();
    if (activeEmergency) {
      showToast("You already have an active emergency request.", "error");
      return;
    }

    const recognition = new SpeechRecognitionClass();
    recognition.lang = "en-IN";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    const originalLabel = voiceSosButton.textContent;
    voiceSosButton.disabled = true;
    voiceSosButton.textContent = "Listening...";

    recognition.onresult = async (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim() || "";
      const emergencyType = detectEmergencyTypeFromTranscript(transcript);
      const confirmation = await showModal({
        title: "Confirm Voice SOS",
        message: "Track2Save captured your emergency report. Do you want to dispatch now?",
        detailsHtml: `<p class="modal-note">Detected type: ${emergencyType}. Transcript: ${transcript || "No voice text captured."}</p>`,
        confirmText: "Dispatch Voice SOS",
        cancelText: "Cancel",
      });

      if (!confirmation) {
        voiceSosButton.disabled = false;
        voiceSosButton.textContent = originalLabel;
        return;
      }

      try {
        const emergency = await dispatchCriticalEmergency({
          emergencyType,
          voiceTranscript: transcript,
        });
        showToast(`Voice SOS dispatched. Tracking ID ${emergency.trackingId}.`, "success");
        window.location.href = `live-tracking.html?trackingId=${emergency.trackingId}`;
      } catch (error) {
        if (error?.code === "SOS_MAP_PICKER_REQUIRED") {
          armSosMapSelection({
            emergencyType,
            voiceTranscript: transcript,
          });
          showToast(error.message, "error");
        } else {
          showToast(explainAppError(error), "error");
        }
      } finally {
        voiceSosButton.disabled = false;
        voiceSosButton.textContent = originalLabel;
      }
    };

    recognition.onerror = (event) => {
      showToast(`Voice SOS failed: ${event.error || "Unable to capture speech."}`, "error");
      voiceSosButton.disabled = false;
      voiceSosButton.textContent = originalLabel;
    };

    recognition.onend = () => {
      if (voiceSosButton.disabled && voiceSosButton.textContent === "Listening...") {
        voiceSosButton.disabled = false;
        voiceSosButton.textContent = originalLabel;
      }
    };

    try {
      recognition.start();
    } catch (error) {
      voiceSosButton.disabled = false;
      voiceSosButton.textContent = originalLabel;
      showToast("Unable to start voice capture right now.", "error");
    }
  });

  activeTarget.addEventListener("click", async (event) => {
    if (event.target.closest("[data-cancel-sos-picker]")) {
      clearSosMapSelection();
      showToast("SOS map selection cancelled.", "success");
      return;
    }

    const copyButton = event.target.closest("[data-copy-share-link]");
    if (copyButton) {
      const copied = await copyText(copyButton.dataset.copyShareLink);
      showToast(copied ? "Share link copied." : "Clipboard is unavailable.", copied ? "success" : "error");
      return;
    }

    const alertLink = event.target.closest("[data-family-alert-channel]");
    if (alertLink?.dataset.familyAlertId && alertLink.dataset.familyAlertChannel) {
      event.preventDefault();
      const activeEmergency = getActiveEmergency();
      if (!activeEmergency) {
        showToast("No active emergency is available for family sharing.", "error");
        return;
      }

      const chosenContact = await chooseFamilyContact(activeEmergency);
      if (!chosenContact) {
        return;
      }

      try {
        await logFamilyAlert(alertLink.dataset.familyAlertId, alertLink.dataset.familyAlertChannel);
      } catch (error) {
        console.error(error);
      }

      const message = buildFamilyMessage(activeEmergency);
      const href =
        alertLink.dataset.familyAlertChannel === "whatsapp"
          ? buildWhatsAppUrl(chosenContact, message)
          : buildSmsUrl(chosenContact, message);
      if (href) {
        if (alertLink.dataset.familyAlertChannel === "whatsapp") {
          window.open(href, "_blank", "noopener");
        } else {
          window.location.href = href;
        }
      }
    }
  });
});
