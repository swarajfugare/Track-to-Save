function buildTrackingUrl(trackingId = "") {
  return trackingId ? `live-tracking.html?trackingId=${encodeURIComponent(trackingId)}` : "live-tracking.html";
}

function buildRideControlUrl(emergencyId = "") {
  return emergencyId ? `admin-rides.html?rideId=${encodeURIComponent(emergencyId)}` : "admin-rides.html";
}

const catalog = {
  patient_dispatch_confirmed: {
    notificationName: "Patient dispatch confirmed",
    triggerEvent: "A patient booking or SOS request is dispatched successfully.",
    targetRole: "patient",
    deliveryChannels: ["push", "in_app"],
    priority: "critical",
    whenToSend: "Immediately after the driver and hospital are assigned.",
    whenNotToSend: "Do not resend while the same emergency stays active.",
    deduplicationRule: "One active notification per emergency and patient.",
    dataPayloadFields: ["emergencyId", "trackingId", "driverId", "hospitalId", "etaMinutes"],
    title: ({ trackingId }) => `Ambulance dispatched • ${trackingId || "Track live"}`,
    message: ({ driverName, hospitalName, etaMinutes }) =>
      `${driverName || "Your driver"} is on the way. ${
        hospitalName ? `Receiving hospital: ${hospitalName}. ` : ""
      }ETA ${etaMinutes || 0} min.`,
    ctaUrl: ({ trackingId }) => buildTrackingUrl(trackingId),
  },
  driver_assignment_received: {
    notificationName: "Driver assignment received",
    triggerEvent: "A driver is auto-assigned to the nearest emergency.",
    targetRole: "driver",
    deliveryChannels: ["push", "in_app"],
    priority: "critical",
    whenToSend: "Immediately after dispatch assigns the ride.",
    whenNotToSend: "Do not resend after the same ride is acknowledged unless the ride changes.",
    deduplicationRule: "One active notification per emergency and driver.",
    dataPayloadFields: ["emergencyId", "trackingId", "patientName", "pickupLocation", "etaMinutes"],
    title: ({ trackingId }) => `New emergency assignment • ${trackingId || "Dispatch"}`,
    message: ({ patientName, emergencyType, etaMinutes }) =>
      `${patientName || "Patient"} needs ${emergencyType || "emergency"} transport. Reach pickup in about ${
        etaMinutes || 0
      } min.`,
    ctaUrl: () => "driver-dashboard.html",
  },
  hospital_incoming_emergency: {
    notificationName: "Hospital incoming emergency",
    triggerEvent: "A hospital is selected as the receiving facility for an emergency.",
    targetRole: "hospital",
    deliveryChannels: ["push", "in_app"],
    priority: "critical",
    whenToSend: "Immediately after hospital matching.",
    whenNotToSend: "Do not resend unless the assigned ride or status changes materially.",
    deduplicationRule: "One active notification per emergency and hospital.",
    dataPayloadFields: ["emergencyId", "trackingId", "patientName", "emergencyType", "etaMinutes"],
    title: ({ trackingId }) => `Incoming ambulance • ${trackingId || "Emergency"}`,
    message: ({ patientName, emergencyType, etaMinutes }) =>
      `${patientName || "Patient"} is inbound for ${emergencyType || "emergency"} care. ETA ${
        etaMinutes || 0
      } min. Prepare a bed.`,
    ctaUrl: () => "hospital-dashboard.html",
  },
  admin_new_emergency: {
    notificationName: "Admin new emergency",
    triggerEvent: "Any new ambulance request enters the system.",
    targetRole: "admin",
    deliveryChannels: ["push", "in_app"],
    priority: "high",
    whenToSend: "Immediately after dispatch is created.",
    whenNotToSend: "Do not resend the same emergency creation event.",
    deduplicationRule: "One notification per emergency and admin account.",
    dataPayloadFields: ["emergencyId", "trackingId", "priority", "bookingMode", "hospitalId"],
    title: ({ trackingId, bookingMode }) =>
      `${bookingMode === "sos" ? "SOS" : "New"} emergency • ${trackingId || "Dispatch"}`,
    message: ({ patientName, driverName, hospitalName }) =>
      `${patientName || "Patient"} assigned to ${driverName || "driver"}${
        hospitalName ? ` and routed to ${hospitalName}` : ""
      }.`,
    ctaUrl: ({ emergencyId }) => buildRideControlUrl(emergencyId),
  },
  family_tracking_ready: {
    notificationName: "Family tracking ready",
    triggerEvent: "A tracking ID becomes available for a dispatched emergency.",
    targetRole: "family_tracker",
    deliveryChannels: ["sms", "whatsapp", "in_app"],
    priority: "high",
    whenToSend: "Right after dispatch confirmation and tracking link generation.",
    whenNotToSend: "Do not resend unless the family explicitly requests another share.",
    deduplicationRule: "One share-ready notification per emergency tracking ID.",
    dataPayloadFields: ["trackingId", "shareUrl", "familyContact"],
    title: ({ trackingId }) => `Family tracking ready • ${trackingId || "Track ambulance"}`,
    message: ({ patientName }) =>
      `Live tracking is ready for ${patientName || "the patient"}. Open the tracking page for ambulance movement updates.`,
    ctaUrl: ({ trackingId }) => buildTrackingUrl(trackingId),
  },
  patient_driver_arrived: {
    notificationName: "Driver arrived at pickup",
    triggerEvent: "The ambulance reaches the patient pickup zone.",
    targetRole: "patient",
    deliveryChannels: ["push", "sms", "whatsapp", "in_app"],
    priority: "critical",
    whenToSend: "When the ride status changes to arrived.",
    whenNotToSend: "Do not resend while status stays arrived.",
    deduplicationRule: "One arrival notification per emergency and audience.",
    dataPayloadFields: ["emergencyId", "trackingId", "driverName", "verificationOtp"],
    title: ({ trackingId }) => `Ambulance has arrived • ${trackingId || "Pickup"}`,
    message: ({ driverName, verificationOtp }) =>
      `${driverName || "Your driver"} is at the pickup point. Verify code ${verificationOtp || "pending"} before boarding.`,
    ctaUrl: ({ trackingId }) => buildTrackingUrl(trackingId),
  },
  pickup_verification_confirmed: {
    notificationName: "Pickup verification confirmed",
    triggerEvent: "Driver verifies the ride code successfully.",
    targetRole: "patient",
    deliveryChannels: ["push", "in_app"],
    priority: "high",
    whenToSend: "Immediately after code verification succeeds.",
    whenNotToSend: "Do not resend after verification is already complete.",
    deduplicationRule: "One verification notification per emergency and audience.",
    dataPayloadFields: ["emergencyId", "trackingId", "verificationStatus"],
    title: ({ trackingId }) => `Ambulance verified • ${trackingId || "Verification complete"}`,
    message: () => "The ambulance pickup has been verified. The trip can continue safely.",
    ctaUrl: ({ trackingId }) => buildTrackingUrl(trackingId),
  },
  patient_details_shared: {
    notificationName: "Patient details shared",
    triggerEvent: "Patient medical details are submitted after dispatch.",
    targetRole: "hospital",
    deliveryChannels: ["push", "in_app"],
    priority: "high",
    whenToSend: "When the patient detail form is submitted.",
    whenNotToSend: "Do not resend unchanged details repeatedly.",
    deduplicationRule: "One notification per detail submission timestamp and emergency.",
    dataPayloadFields: ["emergencyId", "trackingId", "condition", "bloodGroup", "notes"],
    title: ({ trackingId }) => `Patient details updated • ${trackingId || "Medical notes"}`,
    message: ({ condition, bloodGroup }) =>
      `New medical details received${condition ? `: ${condition}` : ""}${
        bloodGroup ? ` • Blood group ${bloodGroup}` : ""
      }.`,
    ctaUrl: () => "hospital-dashboard.html",
  },
  hospital_bed_timer_warning: {
    notificationName: "Bed timer warning",
    triggerEvent: "An auto-reserved bed is close to expiry without preparation confirmation.",
    targetRole: "hospital",
    deliveryChannels: ["push", "in_app"],
    priority: "high",
    whenToSend: "When the bed reserve timer enters the warning window.",
    whenNotToSend: "Do not resend after the bed is prepared or released.",
    deduplicationRule: "One warning per emergency reservation window.",
    dataPayloadFields: ["emergencyId", "trackingId", "bedReservationExpiresAt"],
    title: ({ trackingId }) => `Bed reserve expiring • ${trackingId || "Prepare now"}`,
    message: ({ minutesRemaining }) =>
      `Reserved bed will release soon${minutesRemaining ? ` in about ${minutesRemaining} min` : ""}. Prepare it to keep the assignment.`,
    ctaUrl: () => "hospital-dashboard.html",
  },
  hospital_bed_prepared: {
    notificationName: "Hospital bed prepared",
    triggerEvent: "Hospital confirms the reserved bed is prepared.",
    targetRole: "patient",
    deliveryChannels: ["push", "in_app"],
    priority: "high",
    whenToSend: "Immediately after hospital bed preparation is confirmed.",
    whenNotToSend: "Do not resend after the same bed is already marked prepared.",
    deduplicationRule: "One prepared notification per emergency and audience.",
    dataPayloadFields: ["emergencyId", "trackingId", "hospitalId", "hospitalName"],
    title: ({ trackingId }) => `Hospital ready • ${trackingId || "Bed prepared"}`,
    message: ({ hospitalName }) =>
      `${hospitalName || "Receiving hospital"} confirmed that the emergency bed is prepared.`,
    ctaUrl: ({ trackingId }) => buildTrackingUrl(trackingId),
  },
  ride_completed: {
    notificationName: "Ride completed",
    triggerEvent: "An emergency transfer is completed.",
    targetRole: "all_roles",
    deliveryChannels: ["push", "in_app"],
    priority: "normal",
    whenToSend: "When the ride status changes to completed.",
    whenNotToSend: "Do not resend after completion is already recorded.",
    deduplicationRule: "One completion notification per emergency and audience.",
    dataPayloadFields: ["emergencyId", "trackingId", "completedAt"],
    title: ({ trackingId }) => `Ride completed • ${trackingId || "Transfer closed"}`,
    message: ({ hospitalName }) =>
      `Emergency transfer is complete${hospitalName ? ` at ${hospitalName}` : ""}.`,
    ctaUrl: ({ trackingId }) => buildTrackingUrl(trackingId),
  },
  ride_cancelled: {
    notificationName: "Ride cancelled",
    triggerEvent: "An emergency transfer is cancelled.",
    targetRole: "all_roles",
    deliveryChannels: ["push", "in_app"],
    priority: "high",
    whenToSend: "When a ride is cancelled by control or operational failure.",
    whenNotToSend: "Do not resend after cancellation is already recorded.",
    deduplicationRule: "One cancellation notification per emergency and audience.",
    dataPayloadFields: ["emergencyId", "trackingId", "cancelReason"],
    title: ({ trackingId }) => `Ride cancelled • ${trackingId || "Dispatch update"}`,
    message: ({ cancelReason }) =>
      `This emergency ride has been cancelled${cancelReason ? `: ${cancelReason}` : "."}`,
    ctaUrl: ({ emergencyId }) => buildRideControlUrl(emergencyId),
  },
  admin_hospital_capacity_low: {
    notificationName: "Hospital capacity low",
    triggerEvent: "A hospital drops into a low-bed threshold after dispatch or reservation.",
    targetRole: "admin",
    deliveryChannels: ["push", "in_app"],
    priority: "high",
    whenToSend: "When available beds hit the low-capacity threshold.",
    whenNotToSend: "Do not resend until bed capacity changes and later drops again.",
    deduplicationRule: "One low-capacity notification per hospital per threshold window.",
    dataPayloadFields: ["hospitalId", "hospitalName", "availableBeds"],
    title: ({ hospitalName }) => `Low bed capacity • ${hospitalName || "Hospital"}`,
    message: ({ hospitalName, availableBeds }) =>
      `${hospitalName || "Hospital"} is running low on beds. Remaining available beds: ${
        availableBeds ?? 0
      }.`,
    ctaUrl: () => "admin-analytics.html",
  },
  admin_hotspot_spike: {
    notificationName: "Emergency hotspot spike",
    triggerEvent: "Multiple emergencies cluster in the same area within a short time window.",
    targetRole: "admin",
    deliveryChannels: ["push", "in_app"],
    priority: "high",
    whenToSend: "When hotspot clustering crosses the configured alert threshold.",
    whenNotToSend: "Do not resend repeatedly for the same hotspot window.",
    deduplicationRule: "One hotspot alert per area cell and time window.",
    dataPayloadFields: ["hotspotKey", "incidentCount", "trackingId"],
    title: ({ incidentCount }) => `Hotspot spike detected • ${incidentCount || 0} incidents`,
    message: ({ hotspotLabel }) =>
      `A local emergency cluster is forming${hotspotLabel ? ` near ${hotspotLabel}` : ""}. Review dispatch load and capacity.`,
    ctaUrl: () => "admin-analytics.html",
  },
  admin_custom_broadcast: {
    notificationName: "Admin custom broadcast",
    triggerEvent: "Admin sends a platform-wide custom notification from the broadcast center.",
    targetRole: "all_roles",
    deliveryChannels: ["push", "in_app"],
    priority: "high",
    whenToSend: "When the admin submits a custom broadcast.",
    whenNotToSend: "Do not resend the same broadcast record twice.",
    deduplicationRule: "One notification per broadcast and target user.",
    dataPayloadFields: ["broadcastId", "title", "message", "ctaUrl"],
    title: ({ title }) => title || "Track2Save announcement",
    message: ({ message }) => message || "You have a new Track2Save update.",
    ctaUrl: ({ ctaUrl }) => ctaUrl || "index.html",
  },
};

export const NOTIFICATION_PLAN = Object.freeze(catalog);

export function listNotificationPlan() {
  return Object.entries(NOTIFICATION_PLAN).map(([key, definition]) => ({
    key,
    ...definition,
  }));
}

export function buildNotificationFromPlan(key, context = {}) {
  const definition = NOTIFICATION_PLAN[key];
  if (!definition) {
    return null;
  }

  return {
    key,
    notificationName: definition.notificationName,
    triggerEvent: definition.triggerEvent,
    targetRole: definition.targetRole,
    deliveryChannels: definition.deliveryChannels,
    priority: definition.priority,
    whenToSend: definition.whenToSend,
    whenNotToSend: definition.whenNotToSend,
    deduplicationRule: definition.deduplicationRule,
    dataPayloadFields: definition.dataPayloadFields,
    title: definition.title(context),
    message: definition.message(context),
    ctaUrl: definition.ctaUrl(context),
  };
}
