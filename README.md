# Track2Save

Track2Save is a multi-role ambulance booking and live tracking web application built with HTML, CSS, JavaScript, Firebase Authentication, Firestore, and Leaflet with OpenStreetMap.

## Included screens

- Home page
- Login and registration
- Patient dashboard
- Driver dashboard
- Hospital dashboard
- Admin dashboard
- Book ambulance
- Live tracking
- Emergency tracking ID lookup
- Profile
- Forgot password

## Live Firebase setup

Firebase is already wired in `assets/js/firebase-config.js` with your project:

- Project ID: `track-to-save`
- Auth domain: `track-to-save.firebaseapp.com`

Enable these services in Firebase Console:

- Authentication with Email/Password
- Cloud Firestore

## OneSignal setup

OneSignal scaffolding is ready in the project:

- Config file: `assets/js/onesignal-config.js`
- SDK loader: `assets/js/core/notifications.js`
- Service worker: `OneSignalSDKWorker.js`
- Admin broadcast page: `admin-broadcasts.html`

To finish setup:

1. Create a Web Push app in OneSignal.
2. Set your exact site origin in OneSignal. For your live deploy, use `https://class.matoshreecollection.xyz`.
3. Deploy the worker file so this URL returns `200`:
   - `/OneSignalSDKWorker.js`
4. Paste your OneSignal App ID into `assets/js/onesignal-config.js`.
5. Open the app, click the bell icon after login, and use `Enable Browser Alerts` inside the notification panel to subscribe the current device.
6. For push broadcasts, use OneSignal Dashboard, Journeys, or a secure backend/Cloud Function. Do not send directly from browser frontend code.

Important:

- Test on `localhost` or HTTPS.
- Open the app through a real server URL like `http://localhost:8000`, not `file://`.
- Keep this worker URL available after deploy:
  - `/OneSignalSDKWorker.js`
- The site URL configured in OneSignal must match the URL/origin you are testing.
- Without OneSignal or another push backend, browser notifications in this project are shown while the website or installed web app is open.
- Direct REST sending from frontend is blocked by CORS and also exposes the secret, so it is not supported.
- For production push sending, use OneSignal Dashboard, Journeys, or a secure backend/Cloud Function.
- Android push will only arrive if your Android app is integrated with the same OneSignal app.

Recommended Firestore collections:

- `users`
- `emergencies`
- `notifications`

## Running locally

1. Start a static server from the project folder.
2. Open `index.html`.
3. Register your role-based accounts from the login page or seed Firebase using `firebase-seed-data.txt`.

Examples:

- `python3 -m http.server 8000`
- `npx serve .`
- VS Code Live Server

## Notes

- Authentication, users, and emergency trips are stored in Firebase.
- Role-based notification records are stored in the `notifications` collection.
- Driver position updates aim for high-accuracy GPS and fall back to simulation only if device location is unavailable.
- Booking uses GPS-first pickup capture, and the patient can refine the pickup pin directly on the map.
- Route drawing prefers live road geometry from OSRM and falls back to simulated routing if the route service is unavailable.
- Family members can track trips through `live-tracking.html?trackingId=12345`.
- The notification matrix is documented in `onesignal-notification-plan.md`.
- Native browser notifications can also be triggered directly from app notification events after the user grants browser permission.

## Suggested next step

- Add Firestore security rules for role-based access.
