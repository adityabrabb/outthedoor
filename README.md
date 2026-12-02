# OutTheDoor: phone + NFC tag MVP

Tap the NFC sticker by your door and your phone shows what to carry for your next plan. Tap it again when you get home and the list resets for tomorrow. No ESP32 and no other hardware: just a phone and one tag.

## What it does
- **Door tap**: a checklist for the next event (Lab, Class…) plus the essentials (ID, keys, phone, wallet).
- **Late?** Once you're past your leave-by time, only the must-haves show. Optional items fold away.
- **Weather**: rain likely → umbrella; cold → jacket (Open-Meteo, free).
- **Battery**: low → power bank (automatic on Android, a toggle on iPhone).
- **"Leave it"**: deliberately leave an item behind without being nagged.
- **Home tap**: resets the list, reminds you to charge your devices and turn Wi-Fi back on, previews tomorrow, and shows what you forget most.
- **Reminders**: Settings → *Add to my calendar* saves an .ics file. Your phone calendar then alerts you before each plan with the items listed, even when the app is closed.

## Android app
- Download `OutTheDoor.apk` from the site (Settings → The doorway tap), or find it in `www/OutTheDoor.apk`. Install it and allow "install unknown apps".
- **No tag needed**: the first NFC card you tap (metro card, college ID) becomes your door key. Only its ID is read; nothing is written to it.
- Got a blank sticker? Settings → *Write a sticker*. No NFC Tools app needed.
- Reminders: Settings → *Turn on reminders* gives weekly notifications 15 min before you need to leave.
- Rebuild: `npm run apk` (needs JDK 17: `JAVA_HOME=C:\Program Files\Microsoft\jdk-17.0.20.101-hotspot`). Then copy `android/app/build/outputs/apk/debug/app-debug.apk` to `www/OutTheDoor.apk`.

## No tag? Door QR
Print `door-qr.html`, or just show `door-qr.svg`, and scan it with the camera. With the Android app installed, the QR opens the app.

## Set up a tag (iPhone / web)
1. Install **NFC Tools** (free, iPhone + Android).
2. Write → Add a record → URL → `<your-site>/?tap=1` (Settings shows the exact link).
3. Hold the phone on the tag to write it, then stick it by the door.
4. iPhone: open the site → Share → **Add to Home Screen** so it works like an app.

## Screens
Follows the team Figma: **Home** (next departure, weather, battery) → **A quick check** (checklist) → **All packed**. Late taps switch to **Late mode** (must-haves only). **Calendar** (week strip, events, *What to bring* per event), **Bags** (one bag per plan), **Settings** (Google Calendar, essentials, NFC tap, door QR, reminders). Tapping in when you're back opens **Welcome home**.

## Demo tricks
- `?now=2026-10-20T08:35` fakes the clock (try `08:45` to see late mode).
- `?view=check` (or calendar, bags, settings, done, welcome) opens a screen directly.
- Data is stored only on the phone (localStorage).

## Files
`www/`: `index.html` · `styles.css` · `engine.js` (decision rules, pure) · `icons.js` (line icons) · `app.js` (screens + sensors) · `sw.js` (offline + notifications) · `manifest.json` · `door-qr.html`
`android/`: Capacitor 6 app; NFC lives in `NfcDoorPlugin.java`

## Next
Google Calendar sync ("coming soon" card is in the app), camera item recognition, traffic-based leave times.
