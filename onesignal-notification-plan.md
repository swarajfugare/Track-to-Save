# Track2Save OneSignal Notification Plan

This file documents the notification matrix implemented in the app notification layer and OneSignal event hooks.

## Critical transactional notifications

| Key | Trigger | Target | Channels | Priority | CTA |
| --- | --- | --- | --- | --- | --- |
| `patient_dispatch_confirmed` | Ambulance request dispatched | Patient | Push, In-app | Critical | `live-tracking.html` |
| `driver_assignment_received` | Driver auto-assigned | Driver | Push, In-app | Critical | `driver-dashboard.html` |
| `hospital_incoming_emergency` | Hospital selected for incoming patient | Hospital | Push, In-app | Critical | `hospital-dashboard.html` |
| `admin_new_emergency` | New emergency enters system | Admin | Push, In-app | High | `admin-rides.html` |
| `family_tracking_ready` | Tracking ID/share link generated | Family tracker | SMS, WhatsApp, In-app | High | `live-tracking.html` |
| `patient_driver_arrived` | Driver reaches pickup zone | Patient, family, hospital, admin | Push, SMS, WhatsApp, In-app | Critical | `live-tracking.html` |
| `pickup_verification_confirmed` | OTP verification succeeds | Patient, family, hospital, admin | Push, In-app | High | `live-tracking.html` |

## Operational reminders

| Key | Trigger | Target | Channels | Priority | CTA |
| --- | --- | --- | --- | --- | --- |
| `patient_details_shared` | Patient detail form submitted | Hospital, driver, family | Push, In-app | High | `hospital-dashboard.html` |
| `hospital_bed_timer_warning` | Reserved bed is close to expiry | Hospital, admin | Push, In-app | High | `hospital-dashboard.html` |
| `hospital_bed_prepared` | Hospital confirms bed readiness | Patient, driver, family, admin | Push, In-app | High | `live-tracking.html` |
| `ride_completed` | Ride status moves to completed | Patient, driver, hospital, family, admin | Push, In-app | Normal | `live-tracking.html` |
| `ride_cancelled` | Ride status moves to cancelled | Patient, driver, hospital, family, admin | Push, In-app | High | `admin-rides.html` |

## Analytics and admin alerts

| Key | Trigger | Target | Channels | Priority | CTA |
| --- | --- | --- | --- | --- | --- |
| `admin_hospital_capacity_low` | Hospital available beds drop to low threshold | Admin | Push, In-app | High | `admin-analytics.html` |
| `admin_hotspot_spike` | Multiple emergencies cluster in the same area/time window | Admin | Push, In-app | High | `admin-analytics.html` |
| `admin_custom_broadcast` | Admin sends a custom broadcast from the broadcast center | All users | Push, In-app | High | Custom CTA URL |

## Payload model

Common payload fields used by the notification system:

- `emergencyId`
- `trackingId`
- `patientId`
- `patientName`
- `driverId`
- `driverName`
- `hospitalId`
- `hospitalName`
- `etaMinutes`
- `emergencyType`
- `verificationOtp`
- `bookingMode`
- `priority`
- `cancelReason`
- `condition`
- `bloodGroup`
- `notes`
- `bedReservationExpiresAt`
- `minutesRemaining`
- `availableBeds`
- `incidentCount`
- `hotspotKey`
- `hotspotLabel`

## Implementation notes

- Notification definitions live in `assets/js/core/notification-plan.js`.
- Persistent notification records are stored through the shared store layer.
- The shell notification center reads role-targeted notifications for logged-in users.
- Family-facing notifications are surfaced on the live tracking page by tracking ID.
- OneSignal is used for subscription setup, user identity sync, tags, and event hooks. Secure outbound sending should still be handled through OneSignal Journeys or a backend.
