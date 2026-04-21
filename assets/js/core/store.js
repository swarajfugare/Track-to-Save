import { useFirebase } from "../firebase-config.js";
import { ACTIVE_EMERGENCY_STATUSES, DEFAULT_CENTER } from "./config.js";
import { getFirebaseServices, getSecondaryAuthContext } from "./firebase.js";
import { buildNotificationFromPlan } from "./notification-plan.js";
import { trackOneSignalEvent } from "./notifications.js";
import { getSmartRoute } from "./routing.js";
import {
  deepClone,
  generateTrackingId,
  getFullName,
  haversineDistanceKm,
  isActiveEmergency,
  normalizeEmail,
  normalizePhoneContact,
  nowIso,
  parseLocationInput,
  parsePhoneContactList,
  safeJsonParse,
  sortByDateDesc,
  uid,
} from "./utils.js";

const STORAGE_KEY = "track2save:demo-db";
const SESSION_KEY = "track2save:demo-session";
const DATA_EVENT = "track2save:data-changed";
const BED_RESERVATION_WINDOW_MINUTES = 15;
const OTP_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const OTP_LENGTH = 8;
const OTP_MAX_ATTEMPTS = 5;
const OTP_LOCK_MINUTES = 5;
const PICKUP_GEOFENCE_KM = 0.18;
const HOSPITAL_GEOFENCE_KM = 0.22;
const BACKUP_DISPATCH_STALE_MS = 1000 * 90;
const BACKUP_DISPATCH_COOLDOWN_MS = 1000 * 90;

function normalizeSpecialties(value) {
  const rawValues = Array.isArray(value)
    ? value
    : String(value || "")
        .split(/[,/\n|]+/g)
        .map((item) => item.trim());

  const seen = new Set();
  return rawValues
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .filter((item) => {
      const key = normalizeEmail(item);
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
}

function specialtyAliases(type) {
  const key = normalizeEmail(type || "");
  const aliasMap = {
    trauma: ["trauma", "accident", "injury", "orthopedic", "bleeding", "surgery"],
    cardiac: ["cardiac", "cardiology", "heart", "chest pain"],
    stroke: ["stroke", "neurology", "neuro", "brain"],
    pediatric: ["pediatric", "child", "kids", "baby"],
    respiratory: ["respiratory", "pulmonary", "breathing", "asthma", "oxygen"],
    maternity: ["maternity", "pregnancy", "obstetric", "delivery"],
    general: ["general", "emergency", "multi specialty", "multispecialty"],
  };

  return aliasMap[key] || [key];
}

function emergencyNeedsIcuSupport(type) {
  return ["trauma", "cardiac", "stroke", "respiratory", "critical"].includes(
    normalizeEmail(type || "")
  );
}

function generateVerificationOtp() {
  const bytes = new Uint32Array(OTP_LENGTH);

  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < OTP_LENGTH; index += 1) {
      bytes[index] = Math.floor(Math.random() * OTP_ALPHABET.length);
    }
  }

  return Array.from(bytes, (value) => OTP_ALPHABET[value % OTP_ALPHABET.length]).join("");
}

function normalizeVerificationOtp(value = "") {
  return String(value || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function normalizeFamilyContacts(value, fallback = "") {
  return parsePhoneContactList(value, fallback);
}

function diffMinutes(start, end) {
  const startAt = new Date(start || 0).getTime();
  const endAt = new Date(end || 0).getTime();
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) {
    return 0;
  }

  return Math.max(0, Math.round((endAt - startAt) / 60000));
}

function deriveEmergencyResponseMetrics(record = {}) {
  return {
    dispatchToPickupMinutes: diffMinutes(record.createdAt, record.pickupArrivedAt || record.arrivedAt),
    pickupToHospitalMinutes: diffMinutes(
      record.pickupVerifiedAt || record.verificationVerifiedAt,
      record.hospitalArrivalAt || record.completedAt
    ),
    totalResolutionMinutes: diffMinutes(record.createdAt, record.completedAt),
  };
}

function deriveNotificationDeliveryStatus(record = {}) {
  if (record.readAt) {
    return "read";
  }

  if (record.openedAt) {
    return "opened";
  }

  if (record.deliveredAt) {
    return "delivered";
  }

  if (record.sentAt) {
    return "sent";
  }

  return "queued";
}

let initialized = false;
let initializingPromise = null;
let firebaseServices = null;
let currentUser = null;
let authReadyPromise = null;
let authResolved = false;
const authListeners = new Set();

function seedDemoDatabase() {
  const seededAt = nowIso();

  const users = [
    {
      uid: "admin-demo-1",
      role: "admin",
      name: "Track2Save Command Center",
      email: "admin@track2save.demo",
      password: "Admin@123",
      phone: "+91 90000 00001",
      location: DEFAULT_CENTER,
      createdAt: seededAt,
      updatedAt: seededAt,
    },
    {
      uid: "patient-demo-1",
      role: "patient",
      name: "Ananya Patel",
      email: "patient@track2save.demo",
      password: "Patient@123",
      phone: "+91 98765 43210",
      age: "29",
      bloodGroup: "B+",
      allergies: "Penicillin",
      emergencyContact: "+91 99887 76655",
      familyContacts: ["+91 99887 76655", "+91 98765 40000"],
      createdAt: seededAt,
      updatedAt: seededAt,
    },
    {
      uid: "driver-demo-1",
      role: "driver",
      name: "Rohit Nair",
      email: "driver@track2save.demo",
      password: "Driver@123",
      phone: "+91 98111 22334",
      ambulanceNumber: "MH 01 AB 2044",
      licenseNumber: "DL-AMB-8841",
      location: { lat: 17.6818, lng: 75.3226 },
      hospitalId: "hospital-demo-1",
      hospitalAffiliation: "Pandharpur Lifeline Hospital",
      status: "available",
      lastLocationUpdate: seededAt,
      createdAt: seededAt,
      updatedAt: seededAt,
    },
    {
      uid: "driver-demo-2",
      role: "driver",
      name: "Maya Fernandes",
      email: "maya.driver@track2save.demo",
      password: "Driver@123",
      phone: "+91 98222 33445",
      ambulanceNumber: "MH 02 CD 1180",
      licenseNumber: "DL-AMB-7713",
      location: { lat: 17.6694, lng: 75.3361 },
      hospitalId: "hospital-demo-2",
      hospitalAffiliation: "Vitthal Emergency Center",
      status: "available",
      lastLocationUpdate: seededAt,
      createdAt: seededAt,
      updatedAt: seededAt,
    },
    {
      uid: "hospital-demo-1",
      role: "hospital",
      name: "Pandharpur Lifeline Hospital",
      email: "hospital@track2save.demo",
      password: "Hospital@123",
      phone: "+91 99880 40001",
      address: "Station Road, Pandharpur",
      emergencyContactNumber: "+91 99880 40001",
      ambulanceCount: 6,
      availableBeds: 12,
      icuBeds: 4,
      specialties: ["Cardiac", "Stroke", "Emergency"],
      location: { lat: 17.6775, lng: 75.3268 },
      createdAt: seededAt,
      updatedAt: seededAt,
    },
    {
      uid: "hospital-demo-2",
      role: "hospital",
      name: "Vitthal Emergency Center",
      email: "metro.hospital@track2save.demo",
      password: "Hospital@123",
      phone: "+91 99880 40002",
      address: "College Road, Pandharpur",
      emergencyContactNumber: "+91 99880 40002",
      ambulanceCount: 8,
      availableBeds: 9,
      icuBeds: 3,
      specialties: ["Trauma", "Respiratory", "Emergency"],
      location: { lat: 17.6668, lng: 75.3342 },
      createdAt: seededAt,
      updatedAt: seededAt,
    },
  ];

  const previousRoute = {
    routePath: [
      { lat: 17.6818, lng: 75.3226 },
      { lat: 17.6794, lng: 75.3251 },
      { lat: 17.6761, lng: 75.3279 },
    ],
    trafficLevel: "moderate",
    distanceKm: 0.82,
    etaMinutes: 4,
  };

  const emergencies = [
    {
      id: "emergency-demo-completed",
      trackingId: "41207",
      patientId: "patient-demo-1",
      patientName: "Ananya Patel",
      patientPhone: "+91 98765 43210",
      patientLocation: { lat: 17.6761, lng: 75.3279 },
      driverId: "driver-demo-1",
      driverName: "Rohit Nair",
      driverPhone: "+91 98111 22334",
      ambulanceNumber: "MH 01 AB 2044",
      hospitalId: "hospital-demo-1",
      hospitalName: "Pandharpur Lifeline Hospital",
      hospitalMatchedSpecialty: "Cardiac",
      hospitalSelectionReason: "Matched specialty Cardiac for this emergency.",
      status: "completed",
      emergencyType: "cardiac",
      familyContact: "+91 99887 76655",
      familyContacts: ["+91 99887 76655", "+91 98765 40000"],
      familyAlerts: {
        smsCount: 1,
        whatsappCount: 1,
        lastChannel: "whatsapp",
        lastSentAt: new Date(Date.now() - 1000 * 60 * 230).toISOString(),
      },
      verificationOtp: "A7K9D3Q2",
      verificationQrPayload: "TRACK2SAVE|emergency-demo-completed|A7K9D3Q2|patient-demo-1",
      verificationStatus: "verified",
      verificationVerifiedAt: new Date(Date.now() - 1000 * 60 * 220).toISOString(),
      patientDetails: {
        age: "29",
        bloodGroup: "B+",
        condition: "Chest pain",
        notes: "Stable during transfer",
      },
      routePath: previousRoute.routePath,
      trafficLevel: previousRoute.trafficLevel,
      distanceKm: previousRoute.distanceKm,
      etaMinutes: previousRoute.etaMinutes,
      bedPrepared: true,
      bedReserved: false,
      bedReservationStatus: "occupied",
      autoAssigned: true,
      createdAt: new Date(Date.now() - 1000 * 60 * 240).toISOString(),
      updatedAt: new Date(Date.now() - 1000 * 60 * 200).toISOString(),
      completedAt: new Date(Date.now() - 1000 * 60 * 180).toISOString(),
    },
  ];

  return {
    version: 1,
    createdAt: seededAt,
    users,
    emergencies,
    notifications: [],
    broadcasts: [],
  };
}

function sanitizeUser(user) {
  if (!user) {
    return null;
  }

  const clone = deepClone(user);
  delete clone.password;
  return clone;
}

function emitAuthChange(user) {
  currentUser = user ? sanitizeUser(user) : null;
  authListeners.forEach((listener) => listener(currentUser));
}

function ensureDemoDatabase() {
  const existing = safeJsonParse(localStorage.getItem(STORAGE_KEY), null);
  if (existing?.users && existing?.emergencies) {
    if (!Array.isArray(existing.notifications)) {
      existing.notifications = [];
    }
    if (!Array.isArray(existing.broadcasts)) {
      existing.broadcasts = [];
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(existing));
    return existing;
  }

  const seeded = seedDemoDatabase();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded));
  return seeded;
}

function loadDemoDatabase() {
  return ensureDemoDatabase();
}

function saveDemoDatabase(database) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(database));
  window.dispatchEvent(new Event(DATA_EVENT));
}

function mutateDemoDatabase(mutator) {
  const database = loadDemoDatabase();
  const nextDatabase = mutator(deepClone(database)) || database;
  saveDemoDatabase(nextDatabase);
  return nextDatabase;
}

function currentDemoUser() {
  const userId = localStorage.getItem(SESSION_KEY);
  if (!userId) {
    return null;
  }

  const database = loadDemoDatabase();
  return sanitizeUser(database.users.find((user) => user.uid === userId));
}

function subscribeDemo(selector, callback) {
  const emitSelection = () => {
    callback(deepClone(selector(loadDemoDatabase())));
  };

  emitSelection();
  const handler = () => emitSelection();
  window.addEventListener(DATA_EVENT, handler);
  window.addEventListener("storage", handler);

  return () => {
    window.removeEventListener(DATA_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

async function initFirebaseBackend() {
  firebaseServices = await getFirebaseServices();
  authReadyPromise = new Promise((resolve) => {
    firebaseServices.authModule.onAuthStateChanged(firebaseServices.auth, async (authUser) => {
      if (!authUser) {
        emitAuthChange(null);
        if (!authResolved) {
          authResolved = true;
          resolve(null);
        }
        return;
      }

      const documentReference = firebaseServices.firestoreModule.doc(
        firebaseServices.db,
        "users",
        authUser.uid
      );
      const snapshot = await firebaseServices.firestoreModule.getDoc(documentReference);
      const userProfile = snapshot.exists()
        ? normalizeUserRecord(snapshot.data(), snapshot.id)
        : null;
      emitAuthChange(userProfile);

      if (!authResolved) {
        authResolved = true;
        resolve(currentUser);
      }
    });
  });
}

function initDemoBackend() {
  ensureDemoDatabase();
  emitAuthChange(currentDemoUser());

  const syncCurrentUser = () => {
    emitAuthChange(currentDemoUser());
  };

  window.addEventListener(DATA_EVENT, syncCurrentUser);
  window.addEventListener("storage", syncCurrentUser);
  authResolved = true;
  authReadyPromise = Promise.resolve(currentUser);
}

export async function initStore() {
  if (initialized) {
    return;
  }

  if (initializingPromise) {
    return initializingPromise;
  }

  initializingPromise = (async () => {
    if (useFirebase) {
      await initFirebaseBackend();
    } else {
      initDemoBackend();
    }

    initialized = true;
  })().finally(() => {
    initializingPromise = null;
  });

  await initializingPromise;
}

export async function waitForAuth() {
  await initStore();
  return authReadyPromise;
}

export function onAuthChange(listener) {
  authListeners.add(listener);
  listener(currentUser);

  return () => {
    authListeners.delete(listener);
  };
}

export async function getCurrentUser() {
  await waitForAuth();
  return currentUser;
}

function normalizeUserRecord(record, id = record?.uid) {
  if (!record) {
    return null;
  }

  return {
    ...record,
    uid: record.uid || id,
  };
}

function normalizeEmergencyRecord(record, id = record?.id) {
  if (!record) {
    return null;
  }

  const verificationOtp = normalizeVerificationOtp(record.verificationOtp || "");
  const familyContacts = normalizeFamilyContacts(record.familyContacts, record.familyContact);

  return {
    ...record,
    id: record.id || id,
    routePath: record.routePath || record.route?.routePath || [],
    familyContact: normalizePhoneContact(record.familyContact || familyContacts[0] || ""),
    familyContacts,
    verificationOtp,
    verificationAttempts: Number(record.verificationAttempts || 0),
    verificationLockedUntil: record.verificationLockedUntil || "",
    tripPhase:
      record.tripPhase ||
      (record.verificationStatus === "verified" ? "to_hospital" : "pickup"),
    pickupArrivedAt: record.pickupArrivedAt || record.arrivedAt || "",
    pickupVerifiedAt: record.pickupVerifiedAt || record.verificationVerifiedAt || "",
    hospitalArrivalAt: record.hospitalArrivalAt || "",
    autoCompletedByGeofence: Boolean(record.autoCompletedByGeofence),
    backupDispatchCount: Number(record.backupDispatchCount || 0),
    lastBackupDispatchAt: record.lastBackupDispatchAt || "",
    backupDispatchReason: record.backupDispatchReason || "",
    responseMetrics: {
      ...(record.responseMetrics || {}),
      ...deriveEmergencyResponseMetrics(record),
    },
  };
}

function normalizeNotificationRecord(record, id = record?.id) {
  if (!record) {
    return null;
  }

  return {
    ...record,
    id: record.id || id,
    targetUserId: record.targetUserId || "",
    targetTrackingId: record.targetTrackingId || "",
    readAt: record.readAt || "",
    deliveredAt: record.deliveredAt || "",
    inAppDeliveredAt: record.inAppDeliveredAt || "",
    browserDeliveredAt: record.browserDeliveredAt || "",
    openedAt: record.openedAt || "",
    deliveryStatus: record.deliveryStatus || deriveNotificationDeliveryStatus(record),
  };
}

function normalizeBroadcastRecord(record, id = record?.id) {
  if (!record) {
    return null;
  }

  return {
    ...record,
    id: record.id || id,
    createdAt: record.createdAt || nowIso(),
    updatedAt: record.updatedAt || record.createdAt || nowIso(),
  };
}

function notificationRecordId(key = "") {
  const input = String(key || "");
  let hash = 0;

  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 31 + input.charCodeAt(index)) >>> 0;
  }

  return `notification-${hash.toString(36)}`;
}

function buildNotificationPayload(context = {}, fields = []) {
  return fields.reduce((payload, field) => {
    if (context[field] !== undefined && context[field] !== "") {
      payload[field] = context[field];
    }
    return payload;
  }, {});
}

function getAdminTargets(users = []) {
  return users
    .filter((candidate) => candidate.role === "admin")
    .map((candidate) => ({
      role: "admin",
      userId: candidate.uid,
    }));
}

function buildEmergencyNotificationContext(emergency, extra = {}) {
  return {
    emergencyId: emergency?.id || "",
    trackingId: emergency?.trackingId || "",
    patientId: emergency?.patientId || "",
    patientName: emergency?.patientName || "",
    driverId: emergency?.driverId || "",
    driverName: emergency?.driverName || "",
    hospitalId: emergency?.hospitalId || "",
    hospitalName: emergency?.hospitalName || "",
    etaMinutes: Number(emergency?.etaMinutes || 0),
    emergencyType: emergency?.emergencyType || "general",
    verificationOtp: emergency?.verificationOtp || "",
    bookingMode: emergency?.bookingMode || "standard",
    priority: emergency?.priority || "standard",
    cancelReason: emergency?.cancelReason || "",
    condition: emergency?.patientDetails?.condition || "",
    bloodGroup: emergency?.patientDetails?.bloodGroup || "",
    notes: emergency?.patientDetails?.notes || "",
    bedReservationExpiresAt: emergency?.bedReservationExpiresAt || "",
    minutesRemaining: extra.minutesRemaining || "",
    availableBeds: extra.availableBeds ?? "",
    incidentCount: extra.incidentCount ?? "",
    hotspotKey: extra.hotspotKey || "",
    hotspotLabel: extra.hotspotLabel || "",
    shareUrl: extra.shareUrl || "",
    familyContact: emergency?.familyContact || "",
    familyContacts: emergency?.familyContacts || [],
    ...extra,
  };
}

async function createNotificationRecord(record) {
  await initStore();

  const createdAt = nowIso();
  const id = record.id || notificationRecordId(record.dedupeKey || uid("notification"));
  const normalizedRecord = normalizeNotificationRecord({
    status: "queued",
    deliveryStatus: "sent",
    readAt: "",
    deliveredAt: "",
    inAppDeliveredAt: "",
    browserDeliveredAt: "",
    openedAt: "",
    sentAt: createdAt,
    createdAt,
    updatedAt: createdAt,
    ...record,
    id,
  });

  if (!useFirebase) {
    let created = false;
    const database = mutateDemoDatabase((draft) => {
      draft.notifications = draft.notifications || [];
      const existing = draft.notifications.find((item) => item.id === id);
      if (existing) {
        return draft;
      }

      draft.notifications.unshift(normalizedRecord);
      created = true;
      return draft;
    });

    const nextRecord = database.notifications.find((item) => item.id === id);
    return {
      notification: normalizeNotificationRecord(nextRecord),
      created,
    };
  }

  const documentReference = firebaseServices.firestoreModule.doc(
    firebaseServices.db,
    "notifications",
    id
  );
  const snapshot = await firebaseServices.firestoreModule.getDoc(documentReference);
  if (snapshot.exists()) {
    return {
      notification: normalizeNotificationRecord(snapshot.data(), snapshot.id),
      created: false,
    };
  }

  await firebaseServices.firestoreModule.setDoc(documentReference, normalizedRecord);
  return {
    notification: normalizedRecord,
    created: true,
  };
}

async function queueNotifications(templateKey, context, targets = []) {
  const definition = buildNotificationFromPlan(templateKey, context);
  if (!definition || !targets.length) {
    return [];
  }

  const createdNotifications = [];

  for (const target of targets) {
    if (!target?.userId && !target?.trackingId) {
      continue;
    }

    const dedupeKey =
      target.dedupeKey ||
      `${templateKey}:${context.emergencyId || context.trackingId || context.hospitalId || "global"}:${
        target.userId || target.trackingId || target.role || "audience"
      }`;

    const result = await createNotificationRecord({
      eventKey: templateKey,
      notificationName: definition.notificationName,
      targetRole: target.role || definition.targetRole,
      targetUserId: target.userId || "",
      targetTrackingId: target.trackingId || "",
      priority: definition.priority,
      deliveryChannels: definition.deliveryChannels,
      title: definition.title,
      message: definition.message,
      ctaUrl: target.ctaUrl || definition.ctaUrl,
      emergencyId: context.emergencyId || "",
      trackingId: context.trackingId || "",
      dedupeKey,
      payload: buildNotificationPayload(context, definition.dataPayloadFields),
    });

    if (result.created) {
      createdNotifications.push(result.notification);
      void trackOneSignalEvent(templateKey, {
        role: target.role || definition.targetRole,
        priority: definition.priority,
        tracking_id: context.trackingId || "",
        emergency_id: context.emergencyId || "",
      });
    }
  }

  return createdNotifications;
}

export async function getNotifications() {
  await initStore();

  if (!useFirebase) {
    return sortByDateDesc(
      (loadDemoDatabase().notifications || []).map((item) => normalizeNotificationRecord(item)),
      "createdAt"
    );
  }

  const collectionReference = firebaseServices.firestoreModule.collection(
    firebaseServices.db,
    "notifications"
  );
  const snapshot = await firebaseServices.firestoreModule.getDocs(collectionReference);
  return sortByDateDesc(
    snapshot.docs.map((documentSnapshot) =>
      normalizeNotificationRecord(documentSnapshot.data(), documentSnapshot.id)
    ),
    "createdAt"
  );
}

export async function getBroadcasts() {
  await initStore();

  if (!useFirebase) {
    return sortByDateDesc(
      (loadDemoDatabase().broadcasts || []).map((item) => normalizeBroadcastRecord(item)),
      "createdAt"
    );
  }

  const collectionReference = firebaseServices.firestoreModule.collection(
    firebaseServices.db,
    "broadcasts"
  );
  const snapshot = await firebaseServices.firestoreModule.getDocs(collectionReference);
  return sortByDateDesc(
    snapshot.docs.map((documentSnapshot) =>
      normalizeBroadcastRecord(documentSnapshot.data(), documentSnapshot.id)
    ),
    "createdAt"
  );
}

export async function subscribeBroadcasts(callback) {
  await initStore();

  if (!useFirebase) {
    return subscribeDemo(
      (database) =>
        sortByDateDesc(
          (database.broadcasts || []).map((item) => normalizeBroadcastRecord(item)),
          "createdAt"
        ),
      callback
    );
  }

  const collectionReference = firebaseServices.firestoreModule.collection(
    firebaseServices.db,
    "broadcasts"
  );
  return firebaseServices.firestoreModule.onSnapshot(collectionReference, (snapshot) => {
    callback(
      sortByDateDesc(
        snapshot.docs.map((documentSnapshot) =>
          normalizeBroadcastRecord(documentSnapshot.data(), documentSnapshot.id)
        ),
        "createdAt"
      )
    );
  });
}

export async function subscribeUserNotifications(userId, callback) {
  await initStore();

  if (!userId) {
    callback([]);
    return () => {};
  }

  if (!useFirebase) {
    return subscribeDemo(
      (database) =>
        sortByDateDesc(
          (database.notifications || [])
            .map((item) => normalizeNotificationRecord(item))
            .filter((item) => item.targetUserId === userId),
          "createdAt"
        ),
      callback
    );
  }

  const collectionReference = firebaseServices.firestoreModule.collection(
    firebaseServices.db,
    "notifications"
  );
  const queryReference = firebaseServices.firestoreModule.query(
    collectionReference,
    firebaseServices.firestoreModule.where("targetUserId", "==", userId)
  );
  return firebaseServices.firestoreModule.onSnapshot(queryReference, (snapshot) => {
    callback(
      sortByDateDesc(
        snapshot.docs.map((documentSnapshot) =>
          normalizeNotificationRecord(documentSnapshot.data(), documentSnapshot.id)
        ),
        "createdAt"
      )
    );
  });
}

export async function subscribeTrackingNotifications(trackingId, callback) {
  await initStore();

  if (!trackingId) {
    callback([]);
    return () => {};
  }

  if (!useFirebase) {
    return subscribeDemo(
      (database) =>
        sortByDateDesc(
          (database.notifications || [])
            .map((item) => normalizeNotificationRecord(item))
            .filter((item) => item.targetTrackingId === trackingId),
          "createdAt"
        ),
      callback
    );
  }

  const collectionReference = firebaseServices.firestoreModule.collection(
    firebaseServices.db,
    "notifications"
  );
  const queryReference = firebaseServices.firestoreModule.query(
    collectionReference,
    firebaseServices.firestoreModule.where("targetTrackingId", "==", trackingId)
  );
  return firebaseServices.firestoreModule.onSnapshot(queryReference, (snapshot) => {
    callback(
      sortByDateDesc(
        snapshot.docs.map((documentSnapshot) =>
          normalizeNotificationRecord(documentSnapshot.data(), documentSnapshot.id)
        ),
        "createdAt"
      )
    );
  });
}

export async function subscribeNotifications(callback) {
  await initStore();

  if (!useFirebase) {
    return subscribeDemo(
      (database) =>
        sortByDateDesc(
          (database.notifications || []).map((item) => normalizeNotificationRecord(item)),
          "createdAt"
        ),
      callback
    );
  }

  const collectionReference = firebaseServices.firestoreModule.collection(
    firebaseServices.db,
    "notifications"
  );
  return firebaseServices.firestoreModule.onSnapshot(collectionReference, (snapshot) => {
    callback(
      sortByDateDesc(
        snapshot.docs.map((documentSnapshot) =>
          normalizeNotificationRecord(documentSnapshot.data(), documentSnapshot.id)
        ),
        "createdAt"
      )
    );
  });
}

export async function getNotificationById(notificationId) {
  if (!notificationId) {
    return null;
  }

  const notifications = await getNotifications();
  return notifications.find((item) => item.id === notificationId) || null;
}

async function updateNotificationRecord(notificationId, patch) {
  await initStore();
  if (!notificationId) {
    return null;
  }

  const current = await getNotificationById(notificationId);
  if (!current) {
    return null;
  }

  const nextPatch = typeof patch === "function" ? patch(current) : patch;
  const updatedAt = nowIso();

  if (!useFirebase) {
    const database = mutateDemoDatabase((draft) => {
      const notification = (draft.notifications || []).find((item) => item.id === notificationId);
      if (notification) {
        Object.assign(notification, nextPatch, { updatedAt });
      }
      return draft;
    });

    return normalizeNotificationRecord(database.notifications.find((item) => item.id === notificationId));
  }

  const documentReference = firebaseServices.firestoreModule.doc(
    firebaseServices.db,
    "notifications",
    notificationId
  );
  await firebaseServices.firestoreModule.updateDoc(documentReference, {
    ...nextPatch,
    updatedAt,
  });
  return getNotificationById(notificationId);
}

export async function markNotificationDelivered(notificationId, channel = "in_app") {
  return updateNotificationRecord(notificationId, (current) => {
    const timestamp = nowIso();
    const patch = {
      deliveredAt: current.deliveredAt || timestamp,
      deliveryStatus: current.readAt
        ? "read"
        : current.openedAt
          ? "opened"
          : "delivered",
    };

    if (channel === "browser" && !current.browserDeliveredAt) {
      patch.browserDeliveredAt = timestamp;
    }

    if (channel === "in_app" && !current.inAppDeliveredAt) {
      patch.inAppDeliveredAt = timestamp;
    }

    return patch;
  });
}

export async function markNotificationOpened(notificationId) {
  return updateNotificationRecord(notificationId, (current) => {
    if (current.openedAt) {
      return {
        deliveryStatus: current.readAt ? "read" : "opened",
      };
    }

    return {
      deliveredAt: current.deliveredAt || nowIso(),
      openedAt: nowIso(),
      deliveryStatus: current.readAt ? "read" : "opened",
    };
  });
}

export async function markNotificationRead(notificationId) {
  const updated = await updateNotificationRecord(notificationId, (current) => ({
    deliveredAt: current.deliveredAt || nowIso(),
    openedAt: current.openedAt || nowIso(),
    readAt: current.readAt || nowIso(),
    deliveryStatus: "read",
  }));
  return Boolean(updated);
}

export async function markAllNotificationsRead(userId) {
  const notifications = (await getNotifications()).filter(
    (notification) => notification.targetUserId === userId && !notification.readAt
  );

  for (const notification of notifications) {
    await markNotificationRead(notification.id);
  }

  return notifications.length;
}

export async function sendAdminBroadcast({
  title,
  message,
  priority = "high",
  ctaUrl = "",
  sendPush = true,
  createdBy = "",
  pushResult = null,
} = {}) {
  await initStore();

  if (!String(title || "").trim() || !String(message || "").trim()) {
    throw new Error("Broadcast title and message are required.");
  }

  const users = await getUsers();
  const createdAt = nowIso();
  const broadcastId = uid("broadcast");
  const normalizedTitle = String(title || "").trim();
  const normalizedMessage = String(message || "").trim();
  const normalizedCta = String(ctaUrl || "").trim();

  const userTargets = users.map((user) => ({
    role: user.role,
    userId: user.uid,
  }));

  for (const target of userTargets) {
    await createNotificationRecord({
      eventKey: "admin_custom_broadcast",
      notificationName: "Admin custom broadcast",
      targetRole: target.role,
      targetUserId: target.userId,
      priority,
      deliveryChannels: sendPush ? ["push", "in_app"] : ["in_app"],
      title: normalizedTitle,
      message: normalizedMessage,
      ctaUrl: normalizedCta,
      emergencyId: "",
      trackingId: "",
      payload: {
        broadcastId,
        title: normalizedTitle,
        message: normalizedMessage,
        ctaUrl: normalizedCta,
      },
      dedupeKey: `${broadcastId}:${target.userId}`,
    });
  }

  const broadcastRecord = normalizeBroadcastRecord({
    id: broadcastId,
    title: normalizedTitle,
    message: normalizedMessage,
    priority,
    ctaUrl: normalizedCta,
    audience: "all_users",
    createdBy,
    createdAt,
    updatedAt: createdAt,
    recipientCount: userTargets.length,
    pushRequested: Boolean(sendPush),
    pushStatus: pushResult?.sent
      ? "sent"
      : sendPush
        ? pushResult?.reason || "not_configured"
        : "not_requested",
    pushResponseId: pushResult?.id || "",
  });

  if (!useFirebase) {
    mutateDemoDatabase((draft) => {
      draft.broadcasts = draft.broadcasts || [];
      draft.broadcasts.unshift(broadcastRecord);
      return draft;
    });
  } else {
    const documentReference = firebaseServices.firestoreModule.doc(
      firebaseServices.db,
      "broadcasts",
      broadcastId
    );
    await firebaseServices.firestoreModule.setDoc(documentReference, broadcastRecord);
  }

  void trackOneSignalEvent("admin_custom_broadcast", {
    priority,
    recipient_count: userTargets.length,
    push_status: broadcastRecord.pushStatus,
  });

  return broadcastRecord;
}

export async function getUsers() {
  await initStore();

  if (!useFirebase) {
    return loadDemoDatabase().users.map((user) => sanitizeUser(user));
  }

  const collectionReference = firebaseServices.firestoreModule.collection(firebaseServices.db, "users");
  const snapshot = await firebaseServices.firestoreModule.getDocs(collectionReference);
  return snapshot.docs.map((documentSnapshot) =>
    normalizeUserRecord(documentSnapshot.data(), documentSnapshot.id)
  );
}

export async function subscribeUsers(callback) {
  await initStore();

  if (!useFirebase) {
    return subscribeDemo((database) => database.users.map((user) => sanitizeUser(user)), callback);
  }

  const collectionReference = firebaseServices.firestoreModule.collection(firebaseServices.db, "users");
  return firebaseServices.firestoreModule.onSnapshot(collectionReference, (snapshot) => {
    callback(
      snapshot.docs.map((documentSnapshot) =>
        normalizeUserRecord(documentSnapshot.data(), documentSnapshot.id)
      )
    );
  });
}

export async function getUserById(userId) {
  await initStore();
  if (!userId) {
    return null;
  }

  if (!useFirebase) {
    const user = loadDemoDatabase().users.find((item) => item.uid === userId);
    return sanitizeUser(user);
  }

  const documentReference = firebaseServices.firestoreModule.doc(firebaseServices.db, "users", userId);
  const snapshot = await firebaseServices.firestoreModule.getDoc(documentReference);
  return snapshot.exists() ? normalizeUserRecord(snapshot.data(), snapshot.id) : null;
}

export async function updateUser(userId, patch) {
  await initStore();
  const updatedAt = nowIso();
  const normalizedPatch = {
    ...patch,
  };

  if (Object.prototype.hasOwnProperty.call(normalizedPatch, "specialties")) {
    normalizedPatch.specialties = normalizeSpecialties(normalizedPatch.specialties);
  }

  if (Object.prototype.hasOwnProperty.call(normalizedPatch, "familyContacts")) {
    normalizedPatch.familyContacts = normalizeFamilyContacts(
      normalizedPatch.familyContacts,
      normalizedPatch.emergencyContact
    );
  }

  if (Object.prototype.hasOwnProperty.call(normalizedPatch, "emergencyContact")) {
    normalizedPatch.emergencyContact = normalizePhoneContact(normalizedPatch.emergencyContact);
  }

  if (!useFirebase) {
    const database = mutateDemoDatabase((draft) => {
      const user = draft.users.find((item) => item.uid === userId);
      if (user) {
        Object.assign(user, normalizedPatch, { updatedAt });
      }
      return draft;
    });

    const nextUser = database.users.find((item) => item.uid === userId);
    if (currentUser?.uid === userId) {
      emitAuthChange(nextUser);
    }

    return sanitizeUser(nextUser);
  }

  const documentReference = firebaseServices.firestoreModule.doc(firebaseServices.db, "users", userId);
  await firebaseServices.firestoreModule.updateDoc(documentReference, {
    ...normalizedPatch,
    updatedAt,
  });

  const nextUser = await getUserById(userId);
  if (currentUser?.uid === userId) {
    emitAuthChange(nextUser);
  }
  return nextUser;
}

function buildUserRecord(role, formData, userId) {
  const createdAt = nowIso();
  const baseRecord = {
    uid: userId,
    role,
    email: normalizeEmail(formData.email),
    phone: formData.phone || formData.emergencyContactNumber || "",
    locationLabel: formData.locationLabel || "",
    createdAt,
    updatedAt: createdAt,
  };

  if (role === "patient") {
    return {
      ...baseRecord,
      name: formData.name,
      age: formData.age || "",
      bloodGroup: formData.bloodGroup || "",
      allergies: formData.allergies || "",
      emergencyContact: normalizePhoneContact(formData.emergencyContact || ""),
      familyContacts: normalizeFamilyContacts(formData.familyContacts, formData.emergencyContact),
    };
  }

  if (role === "driver") {
    const location = parseLocationInput(formData.currentLocation);
    return {
      ...baseRecord,
      name: formData.driverName || formData.name,
      ambulanceNumber: formData.ambulanceNumber || "",
      licenseNumber: formData.licenseNumber || "",
      location,
      locationAccuracy: Number(formData.locationAccuracy || 0),
      locationSource: formData.locationSource || "",
      hospitalId: formData.hospitalId || "",
      hospitalAffiliation: formData.hospitalAffiliation || formData.hospitalName || "",
      status: formData.status || "available",
      lastLocationUpdate: createdAt,
    };
  }

  if (role === "hospital") {
    return {
      ...baseRecord,
      name: formData.hospitalName || formData.name,
      address: formData.address || "",
      emergencyContactNumber: formData.emergencyContactNumber || "",
      ambulanceCount: Number(formData.ambulanceCount || 0),
      availableBeds: Number(formData.availableBeds || 0),
      icuBeds: Number(formData.icuBeds || 0),
      specialties: normalizeSpecialties(formData.specialties || formData.hospitalSpecialties),
      location: parseLocationInput(formData.currentLocation),
    };
  }

  return {
    ...baseRecord,
    name: formData.name || "Track2Save User",
    location: parseLocationInput(formData.currentLocation),
  };
}

function assertUniqueEmail(users, email) {
  const normalized = normalizeEmail(email);
  if (users.some((user) => normalizeEmail(user.email) === normalized)) {
    throw new Error("An account with this email already exists.");
  }
}

async function createDemoAccount(role, formData, options = {}) {
  const database = loadDemoDatabase();
  assertUniqueEmail(database.users, formData.email);
  const userId = uid("user");
  const userRecord = buildUserRecord(role, formData, userId);
  userRecord.password = formData.password;

  mutateDemoDatabase((draft) => {
    draft.users.push(userRecord);
    return draft;
  });

  if (options.autoLogin !== false) {
    localStorage.setItem(SESSION_KEY, userId);
    emitAuthChange(userRecord);
  }

  return sanitizeUser(userRecord);
}

export async function register(role, formData) {
  await initStore();

  if (role === "admin") {
    throw new Error("Admin accounts are provisioned internally. Sign in with an existing admin account.");
  }

  if (!useFirebase) {
    return createDemoAccount(role, formData);
  }

  const credentials = await firebaseServices.authModule.createUserWithEmailAndPassword(
    firebaseServices.auth,
    formData.email,
    formData.password
  );
  const userRecord = buildUserRecord(role, formData, credentials.user.uid);
  const documentReference = firebaseServices.firestoreModule.doc(
    firebaseServices.db,
    "users",
    credentials.user.uid
  );
  await firebaseServices.firestoreModule.setDoc(documentReference, userRecord);
  emitAuthChange(userRecord);
  return userRecord;
}

export async function createManagedAccount(role, formData) {
  await initStore();

  if (!useFirebase) {
    return createDemoAccount(role, formData, { autoLogin: false });
  }

  const secondaryContext = await getSecondaryAuthContext();
  const credentials = await secondaryContext.authModule.createUserWithEmailAndPassword(
    secondaryContext.auth,
    formData.email,
    formData.password
  );

  const userRecord = buildUserRecord(role, formData, credentials.user.uid);
  const documentReference = firebaseServices.firestoreModule.doc(
    firebaseServices.db,
    "users",
    credentials.user.uid
  );
  await firebaseServices.firestoreModule.setDoc(documentReference, userRecord);
  await secondaryContext.authModule.signOut(secondaryContext.auth);
  await secondaryContext.deleteApp(secondaryContext.app);
  return userRecord;
}

export async function login(email, password) {
  await initStore();

  if (!useFirebase) {
    const database = loadDemoDatabase();
    const user = database.users.find(
      (item) => normalizeEmail(item.email) === normalizeEmail(email) && item.password === password
    );

    if (!user) {
      throw new Error("Invalid email or password.");
    }

    localStorage.setItem(SESSION_KEY, user.uid);
    emitAuthChange(user);
    return sanitizeUser(user);
  }

  const credentials = await firebaseServices.authModule.signInWithEmailAndPassword(
    firebaseServices.auth,
    email,
    password
  );
  const user = await getUserById(credentials.user.uid);
  if (!user) {
    await firebaseServices.authModule.signOut(firebaseServices.auth);
    throw new Error(
      "This account is missing its Firestore user profile. Create the matching users document first."
    );
  }
  emitAuthChange(user);
  return user;
}

export async function logout() {
  await initStore();

  if (!useFirebase) {
    localStorage.removeItem(SESSION_KEY);
    emitAuthChange(null);
    return;
  }

  await firebaseServices.authModule.signOut(firebaseServices.auth);
  emitAuthChange(null);
}

export async function resetPassword(email) {
  await initStore();

  if (!useFirebase) {
    const users = loadDemoDatabase().users;
    const account = users.find((user) => normalizeEmail(user.email) === normalizeEmail(email));
    if (!account) {
      throw new Error("No account found for that email.");
    }

    return { message: "Demo mode simulated a password reset email." };
  }

  await firebaseServices.authModule.sendPasswordResetEmail(firebaseServices.auth, email);
  return { message: "Password reset email sent." };
}

export async function getEmergencies() {
  await initStore();

  if (!useFirebase) {
    return sortByDateDesc(loadDemoDatabase().emergencies.map((item) => normalizeEmergencyRecord(item)));
  }

  const collectionReference = firebaseServices.firestoreModule.collection(
    firebaseServices.db,
    "emergencies"
  );
  const snapshot = await firebaseServices.firestoreModule.getDocs(collectionReference);
  return sortByDateDesc(
    snapshot.docs.map((documentSnapshot) =>
      normalizeEmergencyRecord(documentSnapshot.data(), documentSnapshot.id)
    )
  );
}

export async function subscribeEmergencies(callback) {
  await initStore();

  if (!useFirebase) {
    return subscribeDemo(
      (database) => sortByDateDesc(database.emergencies.map((item) => normalizeEmergencyRecord(item))),
      callback
    );
  }

  const collectionReference = firebaseServices.firestoreModule.collection(
    firebaseServices.db,
    "emergencies"
  );
  return firebaseServices.firestoreModule.onSnapshot(collectionReference, (snapshot) => {
    callback(
      sortByDateDesc(
        snapshot.docs.map((documentSnapshot) =>
          normalizeEmergencyRecord(documentSnapshot.data(), documentSnapshot.id)
        )
      )
    );
  });
}

export async function getEmergencyByTrackingId(trackingId) {
  const emergencies = await getEmergencies();
  return emergencies.find((emergency) => emergency.trackingId === String(trackingId)) || null;
}

export async function getEmergencyById(emergencyId) {
  const emergencies = await getEmergencies();
  return emergencies.find((emergency) => emergency.id === emergencyId) || null;
}

export async function updateEmergency(emergencyId, patch) {
  await initStore();
  const updatedAt = nowIso();

  if (!useFirebase) {
    const database = mutateDemoDatabase((draft) => {
      const emergency = draft.emergencies.find((item) => item.id === emergencyId);
      if (emergency) {
        Object.assign(emergency, patch, { updatedAt });
      }
      return draft;
    });

    return normalizeEmergencyRecord(database.emergencies.find((item) => item.id === emergencyId));
  }

  const documentReference = firebaseServices.firestoreModule.doc(
    firebaseServices.db,
    "emergencies",
    emergencyId
  );
  await firebaseServices.firestoreModule.updateDoc(documentReference, {
    ...patch,
    updatedAt,
  });
  return getEmergencyById(emergencyId);
}

function nearestAvailableDriver(users, patientLocation, excludedDriverIds = []) {
  const drivers = users
    .filter(
      (user) =>
        user.role === "driver" &&
        user.status === "available" &&
        !excludedDriverIds.includes(user.uid)
    )
    .map((driver) => {
      const dispatchLocation = resolveDriverDispatchLocation(users, driver);
      if (!dispatchLocation) {
        return null;
      }

      return {
        driver,
        dispatchLocation,
        distanceKm: haversineDistanceKm(dispatchLocation, patientLocation),
      };
    })
    .filter(Boolean);

  if (!drivers.length) {
    return null;
  }

  const bestMatch = drivers.sort((left, right) => left.distanceKm - right.distanceKm)[0];
  return {
    ...bestMatch.driver,
    dispatchLocation: bestMatch.dispatchLocation,
  };
}

function resolveEmergencyDestination(users, emergency) {
  const hospital = users.find((candidate) => candidate.uid === emergency?.hospitalId);
  const hospitalLocation = parseLocationInput(hospital?.location);

  if (emergency?.verificationStatus === "verified" && hospitalLocation) {
    return {
      phase: "to_hospital",
      location: hospitalLocation,
      hospital,
    };
  }

  return {
    phase: "pickup",
    location: parseLocationInput(emergency?.patientLocation),
    hospital,
  };
}

async function notifyEmergencyReassignment(users, emergencyRecord) {
  const emergencyContext = buildEmergencyNotificationContext(emergencyRecord);
  const patientTargets = emergencyRecord.patientId
    ? [
        {
          role: "patient",
          userId: emergencyRecord.patientId,
          dedupeKey: `patient_dispatch_confirmed:${emergencyRecord.id}:backup:${emergencyRecord.backupDispatchCount}:${emergencyRecord.patientId}`,
        },
      ]
    : [];
  const driverTargets = emergencyRecord.driverId
    ? [
        {
          role: "driver",
          userId: emergencyRecord.driverId,
          dedupeKey: `driver_assignment_received:${emergencyRecord.id}:backup:${emergencyRecord.backupDispatchCount}:${emergencyRecord.driverId}`,
        },
      ]
    : [];
  const hospitalTargets = emergencyRecord.hospitalId
    ? [
        {
          role: "hospital",
          userId: emergencyRecord.hospitalId,
          dedupeKey: `hospital_incoming_emergency:${emergencyRecord.id}:backup:${emergencyRecord.backupDispatchCount}:${emergencyRecord.hospitalId}`,
        },
      ]
    : [];
  const adminTargets = getAdminTargets(users).map((target) => ({
    ...target,
    dedupeKey: `admin_new_emergency:${emergencyRecord.id}:backup:${emergencyRecord.backupDispatchCount}:${target.userId}`,
  }));

  await queueNotifications("patient_dispatch_confirmed", emergencyContext, patientTargets);
  await queueNotifications("driver_assignment_received", emergencyContext, driverTargets);
  await queueNotifications("hospital_incoming_emergency", emergencyContext, hospitalTargets);
  await queueNotifications("admin_new_emergency", emergencyContext, adminTargets);
}

async function reassignEmergencyDriver(emergency, users, reason = "backup dispatch") {
  const nextDriver = nearestAvailableDriver(users, emergency.patientLocation, [emergency.driverId]);
  if (!nextDriver) {
    return null;
  }

  const dispatchOrigin = nextDriver.dispatchLocation || nextDriver.location || DEFAULT_CENTER;
  const route = await getSmartRoute(dispatchOrigin, emergency.patientLocation);
  const timestamp = nowIso();
  const backupDispatchCount = Number(emergency.backupDispatchCount || 0) + 1;

  const updatedEmergency = await updateEmergency(emergency.id, {
    driverId: nextDriver.uid,
    driverName: getFullName(nextDriver),
    driverPhone: nextDriver.phone || "",
    ambulanceNumber: nextDriver.ambulanceNumber || "",
    hospitalId: emergency.hospitalId || "",
    hospitalName: emergency.hospitalName || "Manual Coordination",
    hospitalMatchedSpecialty: emergency.hospitalMatchedSpecialty || "",
    hospitalSelectionReason: emergency.hospitalSelectionReason || "",
    status: "en_route",
    tripPhase: "pickup",
    routePath: route.routePath,
    trafficLevel: route.trafficLevel,
    distanceKm: route.distanceKm,
    etaMinutes: route.etaMinutes,
    routeEngine: route.routeEngine || "simulated",
    backupDispatchCount,
    lastBackupDispatchAt: timestamp,
    backupDispatchReason: reason,
  });

  if (emergency.driverId) {
    await updateUser(emergency.driverId, { status: "available" });
  }

  await updateUser(nextDriver.uid, { status: "on_trip" });

  const freshUsers = await getUsers();
  await notifyEmergencyReassignment(freshUsers, updatedEmergency);
  return updatedEmergency;
}

function resolveDriverDispatchLocation(users, driver) {
  const driverLocation = parseLocationInput(driver?.location);
  if (driverLocation) {
    return driverLocation;
  }

  const affiliatedHospital = resolveAffiliatedHospital(users, driver);
  return parseLocationInput(affiliatedHospital?.location);
}

function resolveAffiliatedHospital(users, driver) {
  if (!driver) {
    return null;
  }

  const hospitals = users.filter(
    (user) => user.role === "hospital" && parseLocationInput(user.location)
  );

  if (driver.hospitalId) {
    const directMatch = hospitals.find((hospital) => hospital.uid === driver.hospitalId);
    if (directMatch) {
      return directMatch;
    }
  }

  const affiliation = normalizeEmail(driver.hospitalAffiliation || "");
  if (!affiliation) {
    return null;
  }

  return (
    hospitals.find((hospital) => {
      const hospitalName = normalizeEmail(hospital.name || "");
      return hospitalName === affiliation || hospitalName.includes(affiliation) || affiliation.includes(hospitalName);
    }) || null
  );
}

function reservationExpiryIso(baseTime = nowIso(), minutes = BED_RESERVATION_WINDOW_MINUTES) {
  const date = new Date(baseTime || Date.now());
  date.setMinutes(date.getMinutes() + minutes);
  return date.toISOString();
}

function shouldAutoReleaseReservation(emergency) {
  if (!emergency?.hospitalId || !emergency?.bedReservationExpiresAt) {
    return false;
  }

  if (!isActiveEmergency(emergency) || emergency.bedPrepared) {
    return false;
  }

  if (["released", "occupied"].includes(emergency.bedReservationStatus)) {
    return false;
  }

  return new Date(emergency.bedReservationExpiresAt).getTime() <= Date.now();
}

async function releaseEmergencyBedReservation(emergency, reason = "Reservation released") {
  if (!emergency?.id || !emergency?.hospitalId) {
    return emergency;
  }

  if (
    !emergency.bedReserved &&
    !emergency.bedPrepared &&
    emergency.bedReservationStatus !== "reserved"
  ) {
    return emergency;
  }

  if (["released", "occupied"].includes(emergency.bedReservationStatus)) {
    return emergency;
  }

  const hospital = await getUserById(emergency.hospitalId);
  if (hospital) {
    await updateUser(emergency.hospitalId, {
      availableBeds: Math.max(0, Number(hospital.availableBeds || 0) + 1),
    });
  }

  await updateEmergency(emergency.id, {
    bedReserved: false,
    bedPrepared: false,
    bedReservationStatus: "released",
    bedReleasedAt: nowIso(),
    bedReleaseReason: reason,
    bedReservationExpiresAt: "",
  });

  return getEmergencyById(emergency.id);
}

async function occupyEmergencyBed(emergency) {
  if (!emergency?.id || (!emergency.bedReserved && !emergency.bedPrepared)) {
    return emergency;
  }

  await updateEmergency(emergency.id, {
    bedReserved: false,
    bedPrepared: true,
    bedPreparedAt: emergency.bedPreparedAt || nowIso(),
    bedReservationStatus: "occupied",
    bedOccupiedAt: nowIso(),
    bedReservationExpiresAt: "",
  });

  return getEmergencyById(emergency.id);
}

function bestHospital(users, patientLocation, assignedDriver, emergencyType = "general") {
  const hospitals = users.filter(
    (user) =>
      user.role === "hospital" &&
      Number(user.availableBeds || 0) > 0 &&
      parseLocationInput(user.location)
  );

  if (!hospitals.length) {
    return null;
  }

  const affiliated = resolveAffiliatedHospital(hospitals, assignedDriver);
  const normalizedEmergencyType = normalizeEmail(emergencyType || "general");
  const aliases = specialtyAliases(normalizedEmergencyType);

  const rankedCandidates = hospitals
    .map((hospital) => {
      const specialties = normalizeSpecialties(hospital.specialties);
      const normalizedSpecialties = specialties.map((item) => normalizeEmail(item));
      const matchedSpecialty =
        specialties.find((item) => aliases.includes(normalizeEmail(item))) ||
        specialties.find((item) =>
          ["general", "emergency", "multi specialty", "multispecialty"].includes(
            normalizeEmail(item)
          )
        ) ||
        "";

      return {
        hospital,
        distanceKm: haversineDistanceKm(hospital.location, patientLocation),
        specialtyScore: matchedSpecialty
          ? aliases.includes(normalizeEmail(matchedSpecialty))
            ? 3
            : 1
          : 0,
        matchedSpecialty,
        hasIcuSupport: Number(hospital.icuBeds || 0) > 0,
        affiliationBoost: affiliated?.uid === hospital.uid ? 1 : 0,
        normalizedSpecialties,
      };
    })
    .sort((left, right) => {
      if (right.specialtyScore !== left.specialtyScore) {
        return right.specialtyScore - left.specialtyScore;
      }

      if (emergencyNeedsIcuSupport(normalizedEmergencyType) && left.hasIcuSupport !== right.hasIcuSupport) {
        return Number(right.hasIcuSupport) - Number(left.hasIcuSupport);
      }

      if (right.affiliationBoost !== left.affiliationBoost) {
        return right.affiliationBoost - left.affiliationBoost;
      }

      if (left.distanceKm !== right.distanceKm) {
        return left.distanceKm - right.distanceKm;
      }

      return Number(right.hospital.availableBeds || 0) - Number(left.hospital.availableBeds || 0);
    });

  const selected = rankedCandidates[0];
  if (!selected) {
    return null;
  }

  let selectionReason = "Nearest available hospital selected.";
  if (selected.specialtyScore >= 3) {
    selectionReason = `Matched specialty ${selected.matchedSpecialty || emergencyType} for this emergency.`;
  } else if (emergencyNeedsIcuSupport(normalizedEmergencyType) && selected.hasIcuSupport) {
    selectionReason = "Selected a nearby hospital with ICU support for this emergency.";
  } else if (selected.affiliationBoost) {
    selectionReason = "Selected the affiliated hospital with available capacity.";
  }

  return {
    ...selected.hospital,
    matchedSpecialty: selected.matchedSpecialty,
    selectionReason,
  };
}

function hotspotCellKey(location) {
  const parsed = parseLocationInput(location);
  if (!parsed) {
    return "";
  }

  return `${Number(parsed.lat).toFixed(2)}:${Number(parsed.lng).toFixed(2)}`;
}

function buildTrackingPageUrl(trackingId = "") {
  return trackingId
    ? `live-tracking.html?trackingId=${encodeURIComponent(String(trackingId))}`
    : "live-tracking.html";
}

function familyTrackingTarget(trackingId) {
  if (!trackingId) {
    return null;
  }

  return {
    role: "family_tracker",
    trackingId,
  };
}

async function maybeNotifyLowCapacity(users, hospital, emergencyContext) {
  const remainingBeds = Number(hospital?.availableBeds ?? emergencyContext.availableBeds ?? 0);
  if (!hospital?.uid || remainingBeds > 2) {
    return;
  }

  await queueNotifications(
    "admin_hospital_capacity_low",
    {
      ...emergencyContext,
      hospitalId: hospital.uid,
      hospitalName: hospital.name || emergencyContext.hospitalName || "",
      availableBeds: remainingBeds,
    },
    getAdminTargets(users).map((target) => ({
      ...target,
      dedupeKey: `admin_hospital_capacity_low:${hospital.uid}:${remainingBeds}`,
    }))
  );
}

async function maybeNotifyHotspotSpike(users, existingEmergencies, emergencyRecord) {
  const hotspotKey = hotspotCellKey(emergencyRecord.patientLocation);
  if (!hotspotKey) {
    return;
  }

  const ninetyMinutesAgo = Date.now() - 1000 * 60 * 90;
  const incidentCount = [...existingEmergencies, emergencyRecord].filter((emergency) => {
    const createdAt = new Date(emergency.createdAt || 0).getTime();
    return createdAt >= ninetyMinutesAgo && hotspotCellKey(emergency.patientLocation) === hotspotKey;
  }).length;

  if (incidentCount < 3) {
    return;
  }

  const hotspotLabel = hotspotKey.replace(":", ", ");
  const hourWindow = new Date().toISOString().slice(0, 13);

  await queueNotifications(
    "admin_hotspot_spike",
    buildEmergencyNotificationContext(emergencyRecord, {
      hotspotKey,
      hotspotLabel,
      incidentCount,
    }),
    getAdminTargets(users).map((target) => ({
      ...target,
      dedupeKey: `admin_hotspot_spike:${hotspotKey}:${hourWindow}:${target.userId}`,
    }))
  );
}

export async function dispatchEmergency({
  patientId,
  patientLocation,
  patientLocationAccuracy = 0,
  patientLocationSource = "",
  notifyPolice = false,
  clearTrafficSignals = false,
  bookingMode = "standard",
  priority = "",
  sourceChannel = "patient-booking",
  emergencyType = "general",
  voiceTranscript = "",
  familyContact = "",
}) {
  const emergencies = await getEmergencies();
  const activeEmergency = emergencies.find(
    (emergency) => emergency.patientId === patientId && isActiveEmergency(emergency)
  );

  if (activeEmergency) {
    return { ...activeEmergency, alreadyActive: true };
  }

  const [users, patient] = await Promise.all([getUsers(), getUserById(patientId)]);
  const assignedDriver = nearestAvailableDriver(users, patientLocation);

  if (!assignedDriver) {
    const availableDrivers = users.filter(
      (user) => user.role === "driver" && user.status === "available"
    );
    if (availableDrivers.length) {
      throw new Error(
        "An available driver exists, but their live/base location is missing. Update the driver GPS or affiliated hospital location from the control room."
      );
    }
    throw new Error("No available driver could be dispatched right now.");
  }

  const assignedHospital = bestHospital(users, patientLocation, assignedDriver, emergencyType);
  const dispatchOrigin = assignedDriver.dispatchLocation || assignedDriver.location || DEFAULT_CENTER;
  const route = await getSmartRoute(dispatchOrigin, patientLocation);
  const emergencyId = uid("emergency");
  const createdAt = nowIso();
  const hasReservedBed = Boolean(assignedHospital?.uid);
  const priorityLabel = priority || (bookingMode === "sos" ? "critical" : "standard");
  const verificationOtp = normalizeVerificationOtp(generateVerificationOtp());
  const verificationQrPayload = `TRACK2SAVE|${emergencyId}|${verificationOtp}|${patientId}`;
  const normalizedFamilyContacts = normalizeFamilyContacts(
    patient?.familyContacts,
    familyContact,
    patient?.emergencyContact
  );
  const normalizedFamilyContact =
    normalizedFamilyContacts[0] ||
    normalizePhoneContact(familyContact || patient?.emergencyContact || patient?.phone || "");

  const emergencyRecord = {
    id: emergencyId,
    trackingId: generateTrackingId(emergencies.map((item) => item.trackingId)),
    patientId,
    patientName: getFullName(patient),
    patientPhone: patient?.phone || "",
    patientLocation,
    patientLocationAccuracy,
    patientLocationSource,
    notifyPolice,
    clearTrafficSignals,
    bookingMode,
    priority: priorityLabel,
    sourceChannel,
    emergencyType: emergencyType || "general",
    voiceTranscript: voiceTranscript || "",
    familyContact: normalizedFamilyContact,
    familyContacts: normalizedFamilyContacts,
    familyAlerts: {
      smsCount: 0,
      whatsappCount: 0,
      lastChannel: "",
      lastSentAt: "",
    },
    driverId: assignedDriver.uid,
    driverName: getFullName(assignedDriver),
    driverPhone: assignedDriver.phone || "",
    ambulanceNumber: assignedDriver.ambulanceNumber || "",
    hospitalId: assignedHospital?.uid || "",
    hospitalName: assignedHospital?.name || "Manual Coordination",
    hospitalMatchedSpecialty: assignedHospital?.matchedSpecialty || "",
    hospitalSelectionReason: assignedHospital?.selectionReason || "",
    status: "en_route",
    patientDetails: {},
    verificationOtp,
    verificationQrPayload,
    verificationStatus: "pending",
    verificationVerifiedAt: "",
    verificationAttempts: 0,
    verificationLockedUntil: "",
    tripPhase: "pickup",
    routePath: route.routePath,
    trafficLevel: route.trafficLevel,
    distanceKm: route.distanceKm,
    etaMinutes: route.etaMinutes,
    routeEngine: route.routeEngine || "simulated",
    bedPrepared: false,
    bedReserved: hasReservedBed,
    bedReservedAt: hasReservedBed ? createdAt : "",
    bedReservationExpiresAt: hasReservedBed ? reservationExpiryIso(createdAt) : "",
    bedReservationStatus: hasReservedBed ? "reserved" : "",
    autoAssigned: true,
    backupDispatchCount: 0,
    lastBackupDispatchAt: "",
    backupDispatchReason: "",
    createdAt,
    updatedAt: createdAt,
  };

  if (!useFirebase) {
    mutateDemoDatabase((draft) => {
      draft.emergencies.unshift(emergencyRecord);
      const driver = draft.users.find((user) => user.uid === assignedDriver.uid);
      const hospital = draft.users.find((user) => user.uid === assignedHospital?.uid);
      if (driver) {
        driver.status = "on_trip";
        if (!driver.location && assignedDriver.dispatchLocation) {
          driver.location = assignedDriver.dispatchLocation;
          driver.locationAccuracy = 0;
          driver.locationSource = "hospital base";
          driver.lastLocationUpdate = createdAt;
        }
        driver.updatedAt = createdAt;
      }
      if (hospital && hasReservedBed) {
        hospital.availableBeds = Math.max(0, Number(hospital.availableBeds || 0) - 1);
        hospital.updatedAt = createdAt;
      }
      return draft;
    });
  } else {
    const emergencyReference = firebaseServices.firestoreModule.doc(
      firebaseServices.db,
      "emergencies",
      emergencyId
    );
    await firebaseServices.firestoreModule.setDoc(emergencyReference, emergencyRecord);
    const driverPatch = { status: "on_trip" };
    if (!assignedDriver.location && assignedDriver.dispatchLocation) {
      Object.assign(driverPatch, {
        location: assignedDriver.dispatchLocation,
        locationAccuracy: 0,
        locationSource: "hospital base",
        lastLocationUpdate: createdAt,
      });
    }
    await updateUser(assignedDriver.uid, driverPatch);
    if (assignedHospital?.uid && hasReservedBed) {
      await updateUser(assignedHospital.uid, {
        availableBeds: Math.max(0, Number(assignedHospital.availableBeds || 0) - 1),
      });
    }
  }

  const emergencyContext = buildEmergencyNotificationContext(emergencyRecord, {
    shareUrl: buildTrackingPageUrl(emergencyRecord.trackingId),
  });
  const familyTarget = familyTrackingTarget(emergencyRecord.trackingId);
  const adminTargets = getAdminTargets(users);
  const patientTargets = emergencyRecord.patientId
    ? [{ role: "patient", userId: emergencyRecord.patientId }]
    : [];
  const driverTargets = emergencyRecord.driverId
    ? [{ role: "driver", userId: emergencyRecord.driverId }]
    : [];
  const hospitalTargets = emergencyRecord.hospitalId
    ? [{ role: "hospital", userId: emergencyRecord.hospitalId }]
    : [];

  await queueNotifications(
    "patient_dispatch_confirmed",
    emergencyContext,
    patientTargets.map((target) => ({
      ...target,
      dedupeKey: `patient_dispatch_confirmed:${emergencyRecord.id}:${target.userId}`,
    }))
  );
  await queueNotifications(
    "driver_assignment_received",
    emergencyContext,
    driverTargets.map((target) => ({
      ...target,
      dedupeKey: `driver_assignment_received:${emergencyRecord.id}:${target.userId}`,
    }))
  );
  await queueNotifications(
    "hospital_incoming_emergency",
    emergencyContext,
    hospitalTargets.map((target) => ({
      ...target,
      dedupeKey: `hospital_incoming_emergency:${emergencyRecord.id}:${target.userId}`,
    }))
  );
  await queueNotifications(
    "admin_new_emergency",
    emergencyContext,
    adminTargets.map((target) => ({
      ...target,
      dedupeKey: `admin_new_emergency:${emergencyRecord.id}:${target.userId}`,
    }))
  );
  if (familyTarget) {
    await queueNotifications("family_tracking_ready", emergencyContext, [
      {
        ...familyTarget,
        dedupeKey: `family_tracking_ready:${emergencyRecord.id}:${emergencyRecord.trackingId}`,
      },
    ]);
  }

  if (assignedHospital?.uid) {
    await maybeNotifyLowCapacity(
      users,
      {
        ...assignedHospital,
        availableBeds: Math.max(0, Number(assignedHospital.availableBeds || 0) - 1),
      },
      emergencyContext
    );
  }
  await maybeNotifyHotspotSpike(users, emergencies, emergencyRecord);

  return emergencyRecord;
}

export async function sweepBackupDispatches() {
  const [users, emergencies] = await Promise.all([getUsers(), getEmergencies()]);
  const now = Date.now();

  for (const emergency of emergencies) {
    if (!isActiveEmergency(emergency) || emergency.verificationStatus === "verified") {
      continue;
    }

    const lastBackupAt = new Date(emergency.lastBackupDispatchAt || 0).getTime();
    if (Number.isFinite(lastBackupAt) && now - lastBackupAt < BACKUP_DISPATCH_COOLDOWN_MS) {
      continue;
    }

    const driver = users.find((candidate) => candidate.uid === emergency.driverId);
    const lastDriverLocationAt = new Date(driver?.lastLocationUpdate || 0).getTime();
    const driverIsOffline = !driver || driver.status === "offline";
    const staleGps =
      !Number.isFinite(lastDriverLocationAt) || now - lastDriverLocationAt > BACKUP_DISPATCH_STALE_MS;

    if (!driverIsOffline && !staleGps) {
      continue;
    }

    await reassignEmergencyDriver(
      emergency,
      users,
      driverIsOffline
        ? "Backup dispatch activated because the assigned driver went offline."
        : "Backup dispatch activated because the assigned driver stopped sending GPS updates."
    );
  }
}

export async function savePatientEmergencyDetails(emergencyId, details) {
  const emergency = await getEmergencyById(emergencyId);
  const updatedEmergency = await updateEmergency(emergencyId, {
    patientDetails: {
      ...(emergency?.patientDetails || {}),
      ...details,
    },
    detailSubmittedAt: nowIso(),
  });

  if (updatedEmergency) {
    const targets = [
      updatedEmergency.hospitalId
        ? { role: "hospital", userId: updatedEmergency.hospitalId }
        : null,
      updatedEmergency.driverId ? { role: "driver", userId: updatedEmergency.driverId } : null,
      familyTrackingTarget(updatedEmergency.trackingId),
    ].filter(Boolean);

    await queueNotifications(
      "patient_details_shared",
      buildEmergencyNotificationContext(updatedEmergency, {
        condition: details.condition || updatedEmergency.patientDetails?.condition || "",
        bloodGroup: details.bloodGroup || updatedEmergency.patientDetails?.bloodGroup || "",
        notes: details.notes || updatedEmergency.patientDetails?.notes || "",
      }),
      targets.map((target) => ({
        ...target,
        dedupeKey: `patient_details_shared:${updatedEmergency.id}:${updatedEmergency.detailSubmittedAt}:${
          target.userId || target.trackingId
        }`,
      }))
    );
  }

  return updatedEmergency;
}

export async function logFamilyAlert(emergencyId, channel) {
  const emergency = await getEmergencyById(emergencyId);
  if (!emergency) {
    throw new Error("Emergency not found.");
  }

  const alertState = emergency.familyAlerts || {
    smsCount: 0,
    whatsappCount: 0,
    lastChannel: "",
    lastSentAt: "",
  };

  const nextState = {
    ...alertState,
    smsCount: channel === "sms" ? Number(alertState.smsCount || 0) + 1 : Number(alertState.smsCount || 0),
    whatsappCount:
      channel === "whatsapp"
        ? Number(alertState.whatsappCount || 0) + 1
        : Number(alertState.whatsappCount || 0),
    lastChannel: channel,
    lastSentAt: nowIso(),
  };

  return updateEmergency(emergencyId, {
    familyAlerts: nextState,
  });
}

export async function verifyEmergencyPickup(emergencyId, otp) {
  const emergency = await getEmergencyById(emergencyId);
  if (!emergency) {
    throw new Error("Emergency not found.");
  }

  const now = nowIso();
  const lockedUntil = new Date(emergency.verificationLockedUntil || 0).getTime();
  if (Number.isFinite(lockedUntil) && lockedUntil > Date.now()) {
    throw new Error(
      `Verification is temporarily locked. Try again after ${new Date(lockedUntil).toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
      })}.`
    );
  }

  const submittedOtp = normalizeVerificationOtp(otp);
  if (submittedOtp !== normalizeVerificationOtp(emergency.verificationOtp || "")) {
    const nextAttempts = Number(emergency.verificationAttempts || 0) + 1;
    const shouldLock = nextAttempts >= OTP_MAX_ATTEMPTS;
    await updateEmergency(emergencyId, {
      verificationAttempts: nextAttempts,
      verificationLastFailedAt: now,
      verificationLockedUntil: shouldLock
        ? new Date(Date.now() + OTP_LOCK_MINUTES * 60000).toISOString()
        : "",
    });

    if (shouldLock) {
      throw new Error(
        `Too many invalid verification attempts. The verification code is locked for ${OTP_LOCK_MINUTES} minutes.`
      );
    }

    throw new Error(
      `Verification code does not match this ambulance assignment. ${
        OTP_MAX_ATTEMPTS - nextAttempts
      } attempts remaining.`
    );
  }

  const users = await getUsers();
  const driver = users.find((candidate) => candidate.uid === emergency.driverId);
  const destination = resolveEmergencyDestination(
    users,
    {
      ...emergency,
      verificationStatus: "verified",
      tripPhase: "to_hospital",
    }
  );
  const route = destination.location
    ? await getSmartRoute(driver?.location || driver?.dispatchLocation || emergency.patientLocation, destination.location)
    : {
        routePath: emergency.routePath || [],
        trafficLevel: emergency.trafficLevel || "moderate",
        distanceKm: Number(emergency.distanceKm || 0),
        etaMinutes: Number(emergency.etaMinutes || 0),
        routeEngine: emergency.routeEngine || "simulated",
      };

  const verifiedEmergency = await updateEmergency(emergencyId, {
    verificationStatus: "verified",
    verificationVerifiedAt: now,
    pickupArrivedAt: emergency.pickupArrivedAt || emergency.arrivedAt || now,
    pickupVerifiedAt: now,
    verificationAttempts: 0,
    verificationLockedUntil: "",
    tripPhase: "to_hospital",
    status: "en_route",
    routePath: route.routePath,
    trafficLevel: route.trafficLevel,
    distanceKm: route.distanceKm,
    etaMinutes: route.etaMinutes,
    routeEngine: route.routeEngine || "simulated",
  });

  if (verifiedEmergency) {
    const targets = [
      verifiedEmergency.patientId ? { role: "patient", userId: verifiedEmergency.patientId } : null,
      verifiedEmergency.hospitalId ? { role: "hospital", userId: verifiedEmergency.hospitalId } : null,
      familyTrackingTarget(verifiedEmergency.trackingId),
      ...getAdminTargets(users),
    ].filter(Boolean);

    await queueNotifications(
      "pickup_verification_confirmed",
      buildEmergencyNotificationContext(verifiedEmergency),
      targets.map((target) => ({
        ...target,
        dedupeKey: `pickup_verification_confirmed:${verifiedEmergency.id}:${
          target.userId || target.trackingId
        }`,
      }))
    );
  }

  return verifiedEmergency;
}

export async function updateDriverStatus(driverId, status) {
  return updateUser(driverId, { status });
}

export async function updateDriverLocation(driverId, location) {
  const normalizedLocation = parseLocationInput(location);
  if (!normalizedLocation) {
    throw new Error("A valid driver location is required.");
  }

  const locationAccuracy = Number(location?.accuracy || 0);
  const locationSource = location?.source || "";

  const updatedDriver = await updateUser(driverId, {
    location: normalizedLocation,
    locationAccuracy,
    locationSource,
    lastLocationUpdate: nowIso(),
  });

  const emergencies = await getEmergencies();
  const activeEmergency = emergencies.find(
    (emergency) => emergency.driverId === driverId && ACTIVE_EMERGENCY_STATUSES.includes(emergency.status)
  );

  if (!activeEmergency) {
    return updatedDriver;
  }

  const users = await getUsers();
  const destination = resolveEmergencyDestination(users, activeEmergency);
  const route = await getSmartRoute(
    normalizedLocation,
    destination.location || activeEmergency.patientLocation
  );

  if (destination.phase === "to_hospital") {
    if (route.distanceKm <= HOSPITAL_GEOFENCE_KM) {
      await updateEmergency(activeEmergency.id, {
        routePath: route.routePath,
        trafficLevel: route.trafficLevel,
        distanceKm: route.distanceKm,
        etaMinutes: 0,
        routeEngine: route.routeEngine || "simulated",
        hospitalArrivalAt: activeEmergency.hospitalArrivalAt || nowIso(),
        autoCompletedByGeofence: true,
      });
      await setEmergencyStatus(activeEmergency.id, "completed", {
        reason: "Ride auto-completed at hospital geofence.",
      });
      return updatedDriver;
    }

    await updateEmergency(activeEmergency.id, {
      routePath: route.routePath,
      trafficLevel: route.trafficLevel,
      distanceKm: route.distanceKm,
      etaMinutes: route.etaMinutes,
      routeEngine: route.routeEngine || "simulated",
      status: "en_route",
      tripPhase: "to_hospital",
    });

    return updatedDriver;
  }

  const nextStatus = route.distanceKm <= PICKUP_GEOFENCE_KM ? "arrived" : "en_route";
  const updatedEmergency = await updateEmergency(activeEmergency.id, {
    routePath: route.routePath,
    trafficLevel: route.trafficLevel,
    distanceKm: route.distanceKm,
    etaMinutes: route.etaMinutes,
    routeEngine: route.routeEngine || "simulated",
    status: nextStatus,
    pickupArrivedAt:
      nextStatus === "arrived"
        ? activeEmergency.pickupArrivedAt || activeEmergency.arrivedAt || nowIso()
        : activeEmergency.pickupArrivedAt || "",
  });

  if (activeEmergency.status !== "arrived" && updatedEmergency?.status === "arrived") {
    const targets = [
      updatedEmergency.patientId ? { role: "patient", userId: updatedEmergency.patientId } : null,
      updatedEmergency.hospitalId ? { role: "hospital", userId: updatedEmergency.hospitalId } : null,
      familyTrackingTarget(updatedEmergency.trackingId),
      ...getAdminTargets(users),
    ].filter(Boolean);

    await queueNotifications(
      "patient_driver_arrived",
      buildEmergencyNotificationContext(updatedEmergency),
      targets.map((target) => ({
        ...target,
        dedupeKey: `patient_driver_arrived:${updatedEmergency.id}:${target.userId || target.trackingId}`,
      }))
    );
  }

  return updatedDriver;
}

export async function completeEmergency(emergencyId) {
  return setEmergencyStatus(emergencyId, "completed");
}

export async function prepareHospitalBed(emergencyId, hospitalId) {
  const emergency = await getEmergencyById(emergencyId);
  const hospital = await getUserById(hospitalId);

  if (!hospital) {
    throw new Error("Hospital account not found.");
  }

  if (emergency?.bedPrepared) {
    return {
      ...(emergency || {}),
      hospitalAvailableBeds: hospital.availableBeds,
    };
  }

  let availableBeds = Number(hospital.availableBeds || 0);
  if (!emergency?.bedReserved) {
    if (availableBeds <= 0) {
      throw new Error("No free bed is available to reserve right now.");
    }

    availableBeds = Math.max(0, availableBeds - 1);
    await updateUser(hospitalId, { availableBeds });
  }

  const preparedEmergency = await updateEmergency(emergencyId, {
    bedReserved: false,
    bedPrepared: true,
    bedPreparedAt: nowIso(),
    bedReservationStatus: "prepared",
    bedReservationExpiresAt: "",
  });

  if (preparedEmergency) {
    const users = await getUsers();
    const targets = [
      preparedEmergency.patientId ? { role: "patient", userId: preparedEmergency.patientId } : null,
      preparedEmergency.driverId ? { role: "driver", userId: preparedEmergency.driverId } : null,
      familyTrackingTarget(preparedEmergency.trackingId),
      ...getAdminTargets(users),
    ].filter(Boolean);

    await queueNotifications(
      "hospital_bed_prepared",
      buildEmergencyNotificationContext(preparedEmergency),
      targets.map((target) => ({
        ...target,
        dedupeKey: `hospital_bed_prepared:${preparedEmergency.id}:${target.userId || target.trackingId}`,
      }))
    );
  }

  return {
    ...(preparedEmergency || emergency || {}),
    bedPrepared: true,
    hospitalAvailableBeds: availableBeds,
  };
}

export async function setEmergencyStatus(emergencyId, status, options = {}) {
  const emergency = await getEmergencyById(emergencyId);
  if (!emergency) {
    throw new Error("Trip not found.");
  }

  const nextStatus = status || emergency.status;
  const timestamp = nowIso();
  const patch = {
    status: nextStatus,
  };

  if (nextStatus === "arrived" && !emergency.arrivedAt) {
    patch.arrivedAt = timestamp;
  }

  if (nextStatus === "completed") {
    patch.completedAt = emergency.completedAt || timestamp;
    patch.hospitalArrivalAt = emergency.hospitalArrivalAt || timestamp;
  }

  if (nextStatus === "cancelled") {
    patch.cancelledAt = timestamp;
    patch.cancelReason = options.reason || "Cancelled from admin controls";
  }

  await updateEmergency(emergencyId, patch);

  if (emergency.driverId) {
    await updateUser(emergency.driverId, {
      status: ["completed", "cancelled"].includes(nextStatus) ? "available" : "on_trip",
    });
  }

  let nextEmergency = await getEmergencyById(emergencyId);

  if (nextStatus === "completed") {
    nextEmergency = await occupyEmergencyBed(nextEmergency);
  }

  if (nextStatus === "cancelled") {
    nextEmergency = await releaseEmergencyBedReservation(
      nextEmergency,
      options.reason || "Ride cancelled from admin controls"
    );
  }

  if (["completed", "cancelled"].includes(nextStatus)) {
    if (nextEmergency) {
      nextEmergency = await updateEmergency(emergencyId, {
        responseMetrics: deriveEmergencyResponseMetrics({
          ...nextEmergency,
          ...patch,
        }),
      });
    }

    const users = await getUsers();
    const templateKey = nextStatus === "completed" ? "ride_completed" : "ride_cancelled";
    const targets = [
      nextEmergency?.patientId ? { role: "patient", userId: nextEmergency.patientId } : null,
      nextEmergency?.driverId ? { role: "driver", userId: nextEmergency.driverId } : null,
      nextEmergency?.hospitalId ? { role: "hospital", userId: nextEmergency.hospitalId } : null,
      familyTrackingTarget(nextEmergency?.trackingId),
      ...getAdminTargets(users),
    ].filter(Boolean);

    await queueNotifications(
      templateKey,
      buildEmergencyNotificationContext(nextEmergency, {
        cancelReason: options.reason || nextEmergency?.cancelReason || "",
      }),
      targets.map((target) => ({
        ...target,
        dedupeKey: `${templateKey}:${nextEmergency?.id}:${target.userId || target.trackingId}`,
      }))
    );
  }

  return nextEmergency;
}

export async function sweepExpiredBedReservations() {
  const emergencies = await getEmergencies();
  const users = await getUsers();
  const warningCandidates = emergencies.filter((emergency) => {
    if (!emergency?.hospitalId || emergency.bedPrepared) {
      return false;
    }

    if (["released", "occupied", "prepared"].includes(emergency.bedReservationStatus)) {
      return false;
    }

    const expiresAt = new Date(emergency.bedReservationExpiresAt || 0).getTime();
    const remainingMs = expiresAt - Date.now();
    return remainingMs > 0 && remainingMs <= 1000 * 60 * 5;
  });

  for (const emergency of warningCandidates) {
    const remainingMs = new Date(emergency.bedReservationExpiresAt || 0).getTime() - Date.now();
    const minutesRemaining = Math.max(1, Math.ceil(remainingMs / 60000));
    const targets = [
      emergency.hospitalId ? { role: "hospital", userId: emergency.hospitalId } : null,
      ...getAdminTargets(users),
    ].filter(Boolean);

    await queueNotifications(
      "hospital_bed_timer_warning",
      buildEmergencyNotificationContext(emergency, { minutesRemaining }),
      targets.map((target) => ({
        ...target,
        dedupeKey: `hospital_bed_timer_warning:${emergency.id}:${target.userId || target.role}`,
      }))
    );
  }

  const expiredEmergencies = emergencies.filter((emergency) =>
    shouldAutoReleaseReservation(emergency)
  );

  for (const emergency of expiredEmergencies) {
    await releaseEmergencyBedReservation(emergency, "Auto-reserve timer expired");
  }

  return expiredEmergencies.length;
}

export async function deleteUserAccount(userId) {
  await initStore();

  const [viewer, users, emergencies] = await Promise.all([
    getCurrentUser(),
    getUsers(),
    getEmergencies(),
  ]);
  const target = users.find((candidate) => candidate.uid === userId);

  if (!target) {
    throw new Error("User account not found.");
  }

  if (viewer?.uid === userId) {
    throw new Error("You cannot remove the account that is currently signed in.");
  }

  const hasActiveEmergency = emergencies.some(
    (emergency) =>
      isActiveEmergency(emergency) &&
      [emergency.patientId, emergency.driverId, emergency.hospitalId].includes(userId)
  );

  if (hasActiveEmergency) {
    throw new Error("Close the active rides linked to this account before removing it.");
  }

  const affiliatedDrivers =
    target.role === "hospital"
      ? users.filter(
          (candidate) =>
            candidate.role === "driver" &&
            (candidate.hospitalId === target.uid ||
              normalizeEmail(candidate.hospitalAffiliation || "") ===
                normalizeEmail(target.name || ""))
        )
      : [];

  if (!useFirebase) {
    mutateDemoDatabase((draft) => {
      draft.users = draft.users.filter((candidate) => candidate.uid !== userId);
      affiliatedDrivers.forEach((driver) => {
        const draftDriver = draft.users.find((candidate) => candidate.uid === driver.uid);
        if (draftDriver) {
          draftDriver.hospitalId = "";
          draftDriver.hospitalAffiliation = "";
          draftDriver.updatedAt = nowIso();
        }
      });
      return draft;
    });

    return true;
  }

  await Promise.all(
    affiliatedDrivers.map((driver) =>
      updateUser(driver.uid, {
        hospitalId: "",
        hospitalAffiliation: "",
      })
    )
  );

  const documentReference = firebaseServices.firestoreModule.doc(
    firebaseServices.db,
    "users",
    userId
  );
  await firebaseServices.firestoreModule.deleteDoc(documentReference);
  return true;
}
