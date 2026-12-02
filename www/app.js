/*
 * app.js — OutTheDoor screens, storage and phone sensors.
 *
 * Tabs: Home · Calendar · Bags · Settings (layout follows the team's Figma).
 * Home also hosts the departure checklist, late mode, "All packed" and Welcome Home.
 * All data lives in localStorage on this phone. No server.
 *
 * URL options:
 *   ?tap=1                  opened by the NFC tag or door QR -> app picks Door or Home itself
 *   ?now=2026-12-01T09:50   fake the clock (for demos and screenshots)
 */
(function () {
  'use strict';

  const E = window.OTD;
  const KEY = 'otd-v1';
  const params = new URLSearchParams(location.search);
  const FAKE_NOW = params.get('now') ? new Date(params.get('now')) : null;
  const BLR = { lat: 12.97, lon: 77.59 }; /* Fallback location: Bengaluru */
  /* The link on the tag / QR. Fixed, because inside the app location is https://localhost. */
  const SITE = 'https://outthedoor-seven.vercel.app/?tap=1';
  /* Running inside the Android app (Capacitor) rather than a browser? */
  const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const PL = NATIVE ? window.Capacitor.Plugins : {};
  /* Rain chance (%) from which the umbrella is suggested; matches engine.js. */
  const RAIN_LIMIT = 40;

  /* ---------- Clock ---------- */

  const BOOT = Date.now();
  function now() {
    if (!FAKE_NOW) return new Date();
    /* Fake clock still ticks forward from the given start. */
    return new Date(FAKE_NOW.getTime() + (Date.now() - BOOT));
  }
  const minsOf = (d) => d.getHours() * 60 + d.getMinutes();

  /* ---------- Storage ---------- */

  const SAMPLE_EVENTS = [
    { id: 'lab', name: 'Lab', time: '09:00', travel: 20, days: [1, 2, 3], mustHave: true,
      items: ['Lab coat', 'Safety glasses'] },
    { id: 'college', name: 'College', time: '13:00', travel: 20, days: [1, 2, 3, 4, 5], mustHave: false,
      items: ['Laptop', 'Notebook', 'Charger'] },
    { id: 'gym', name: 'Gym', time: '18:00', travel: 10, days: [2, 4, 6], mustHave: false,
      items: ['Trainers', 'Towel', 'Water bottle'] },
  ];

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && Array.isArray(s.events)) return s;
    } catch (_) { /* corrupt data -> start fresh */ }
    return { events: SAMPLE_EVENTS, sample: true, day: null, forgotten: {}, lastLeft: 0, lastHome: 0,
             batteryLow: false, notified: {}, charge: {} };
  }

  let S = load();
  /* Older versions signed in with Google; that data is no longer used. */
  if (S.google) { delete S.google; S.gcal = []; }
  S.drop = S.drop || {};
  S.match = S.match || {};
  S.extra = S.extra || {};   /* { 'YYYY-MM-DD': ['Library book'] }: items for that day only */
  function save() { localStorage.setItem(KEY, JSON.stringify(S)); }

  /* Today's packed/skipped state; resets itself each new day. */
  function day() {
    const d = now().toDateString();
    if (!S.day || S.day.date !== d) S.day = { date: d, packed: {}, skipped: {} };
    return S.day;
  }

  /* The user's everyday list (Settings → Custom essentials). */
  function essentials() {
    return S.essentials && S.essentials.length ? S.essentials : E.ESSENTIALS;
  }

  /* ---------- Sensors: weather + battery ---------- */

  let weather = null;      /* { rain, temp, place } */
  let battery = null;      /* { level, charging } from the Battery API */

  function fetchWeather(lat, lon, place) {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      '&hourly=precipitation_probability,temperature_2m&forecast_days=2&timezone=auto';
    return fetch(url).then((r) => r.json()).then((j) => {
      /* Look at the next 8 hours: worst rain chance, current temperature. */
      const h = now().getHours();
      const rain = j.hourly.precipitation_probability.slice(h, h + 8);
      weather = { rain: Math.max(...rain), temp: j.hourly.temperature_2m[h], place };
      S.weatherCache = { ...weather, at: Date.now() };
      save();
      softRender();
    }).catch(() => { /* offline: just no weather items */ });
  }

  function initWeather() {
    const c = S.weatherCache;
    if (c && Date.now() - c.at < 30 * 60000) { weather = c; return; }
    const fallback = () => fetchWeather(BLR.lat, BLR.lon, 'Bengaluru');
    if (!navigator.geolocation) return fallback();
    navigator.geolocation.getCurrentPosition(
      (p) => fetchWeather(p.coords.latitude.toFixed(2), p.coords.longitude.toFixed(2), 'Your area'),
      fallback,
      { timeout: 6000, maximumAge: 3600000 }
    );
  }

  function initBattery() {
    if (NATIVE && PL.Device) {
      const poll = () => PL.Device.getBatteryInfo().then((b) => {
        if (typeof b.batteryLevel === 'number') { battery = { level: b.batteryLevel, charging: !!b.isCharging }; softRender(); }
      }).catch(() => {});
      poll();
      setInterval(poll, 60000);
      return;
    }
    if (!navigator.getBattery) return; /* iPhone: manual toggle instead */
    navigator.getBattery().then((b) => {
      const upd = () => { battery = { level: b.level, charging: b.charging }; softRender(); };
      b.addEventListener('levelchange', upd);
      b.addEventListener('chargingchange', upd);
      upd();
    }).catch(() => {});
  }

  /* Battery as the engine sees it: real reading, or the manual toggle. */
  function batteryCtx() {
    if (battery) return battery;
    return S.batteryLow ? { level: 0.15, charging: false } : null;
  }

  /* ---------- Helpers ---------- */

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const I = window.ICON;

  /* 520 -> "8:40" (24-hour, as in the design). */
  function hm(min) {
    const m = ((min % 1440) + 1440) % 1440;
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  }
  /* 75 -> "1 h 15 min". */
  function dur(min) {
    return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
  }
  const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const dayLabel = (d) => `${WD[d.getDay()]}, ${d.getDate()} ${MON[d.getMonth()]}`;
  const list = (a) => a.join(' · ');

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  /* ---------- Screen state ---------- */

  /* view: home | check | done | welcome | calendar | event | bags | bag | settings */
  let view = 'home';
  const TAB_OF = { home: 'home', check: 'home', done: 'home', welcome: 'home', calendar: 'calendar',
                   event: 'calendar', bags: 'bags', bag: 'bags', settings: 'settings', intro: null };
  let warnMissing = null;  /* missing critical items after the first "heading out" press */
  let fullList = false;    /* late, but the user asked for the full checklist */
  let showOthers = false;  /* late mode: optional items unfolded */
  let editList = false;    /* checklist shows "Leave it" buttons */
  let editing = null;      /* bag (plan) being edited, or null */
  let calDate = null;      /* day picked in Calendar */
  let openEv = null;       /* { id, date } shown in the event screen */
  let pref = null;         /* expanded Settings row */
  let nfc = { supported: false, enabled: false }; /* phone NFC status (app only) */
  let nfcMode = null;      /* 'pair' (learn a door card) | 'write' (write a sticker) | null */
  let justTicked = null;   /* box ticked by the last click: only that one animates */

  /* Key for per-day choices about one event (deselected suggestions). */
  const dropKey = (ev, date) => `${ev.id}@${E.ymd(date)}`;

  /* An event with the user's deselected suggestions removed. */
  function trimmed(ev, date) {
    if (!ev) return ev;
    const drop = S.drop[dropKey(ev, date)] || [];
    return drop.length ? { ...ev, items: (ev.items || []).filter((i) => !drop.includes(i)) } : ev;
  }

  function current() {
    const n = now();
    const ev = trimmed(E.nextEvent(allEvents(), n), n);
    const items = E.buildChecklist({ event: ev, weather, battery: batteryCtx(), essentials: essentials(),
                                     extras: S.extra[E.ymd(n)] || [] });
    const rushed = E.isRushed(ev, n);
    return { n, ev, items, rushed };
  }

  /* ---------- Shared pieces ---------- */

  /* Small label at the top right: tells people when they're looking at sample data. */
  function pill(text) {
    const t = text || (FAKE_NOW ? 'Demo time' : S.sample ? 'Sample day' : '');
    return t ? `<span class="pill">${esc(t)}</span>` : '';
  }

  function topbar(back, label, pillText) {
    return `
      <div class="topbar">
        ${back ? `<button class="back" data-act="go" data-id="${back}">${I('left', 16)}<span>${esc(label)}</span></button>`
               : '<span class="brand">OutTheDoor</span>'}
        ${pill(pillText)}
      </div>`;
  }

  function title(h, sub) {
    return `<h1>${h}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}`;
  }

  const box = (on, act, id, label) =>
    `<button class="box ${on ? 'on' : ''} ${on && justTicked === id ? 'tick' : ''}" data-act="${act}" data-id="${esc(id)}" aria-label="${esc(label)}" aria-pressed="${on}">${on ? I('check', 14) : ''}</button>`;

  function sourceOf(ev) { return ev.fromCal ? 'Phone calendar' : ev.date ? 'One-off plan' : 'Weekly plan'; }
  function timeRange(ev) {
    return ev.end ? `${hm(E.toMin(ev.time))}–${hm(E.toMin(ev.end))}` : hm(E.toMin(ev.time));
  }

  /* ---------- Home ---------- */

  function greeting(n) {
    const h = n.getHours();
    return h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : 'Evening';
  }

  function renderHome() {
    const { n, ev, items, rushed } = current();
    const leftToday = S.lastLeft && new Date(S.lastLeft).toDateString() === n.toDateString();
    const out = leftToday && !(S.lastHome > S.lastLeft);

    let card;
    if (ev) {
      const lb = E.leaveBy(ev);
      const spare = lb - minsOf(n);
      const when = spare > 0 ? `leave in ${dur(spare)}` : spare === 0 ? 'leave now' : `${dur(-spare)} late`;
      card = `
        <section class="depart ${rushed ? 'is-late' : ''}" data-act="open-event" data-id="${esc(ev.id)}" data-date="${E.ymd(n)}">
          <div class="depart-top"><span class="kicker">Your next departure</span>${I('upright', 16)}</div>
          <div class="depart-time"><b>${hm(lb)}</b><span>${when}</span></div>
          <div class="drain" title="Time left before you need to leave"><i style="width:${Math.max(0, Math.min(100, Math.round((spare / 60) * 100)))}%"></i></div>
          <div class="depart-ev">
            <span class="tile">${I(window.eventIcon(ev.name), 20)}</span>
            <div><b>${esc(ev.name)}</b><span>${timeRange(ev)}${ev.place ? ` · ${esc(ev.place)}` : ''}</span></div>
          </div>
          <p class="depart-foot">${I('walk', 14)} ${dur(Number(ev.travel) || 0)} to get there · ${sourceOf(ev)}</p>
        </section>`;
    } else {
      card = `
        <section class="depart">
          <div class="depart-top"><span class="kicker">Your next departure</span></div>
          <div class="depart-time"><b>Free</b><span>nothing else today</span></div>
          <p class="depart-foot">Just the everyday basics. Add plans in Bags or connect your calendar.</p>
        </section>`;
    }

    const w = weather
      ? `<div class="stat mint">${I(weather.rain >= RAIN_LIMIT ? 'rain' : 'cloud', 22)}<b>${Math.round(weather.temp)}°</b>
           <span>${weather.rain}% rain · ${weather.rain >= RAIN_LIMIT ? 'Umbrella' : 'No umbrella'}</span></div>`
      : `<div class="stat mint">${I('cloud', 22)}<b>–</b><span>Checking forecast…</span></div>`;
    const b = battery
      ? `<div class="stat">${I('battery', 22)}<b>${Math.round(battery.level * 100)}%</b>
           <span>${battery.charging ? 'Charging' : battery.level < 0.3 ? 'Low · Power bank' : 'Battery fine'}</span></div>`
      : `<button class="stat" data-act="bat">${I('battery', 22)}<b>${S.batteryLow ? 'Low' : '–'}</b>
           <span>${S.batteryLow ? 'Power bank added · Tap to undo' : 'Not monitored · Tap if low'}</span></button>`;

    const bag = ev && items.find((i) => i.group === 'Bags');
    const tapSub = NATIVE
      ? (S.doorCard ? 'Door key set · Tap it to open your list' : nfc.supported ? 'NFC not set up · See Settings' : 'Use the door QR · See Settings')
      : 'Set up a tag or the door QR · See Settings';

    return `
      ${topbar()}
      ${title(`${greeting(n)}.`, `${dayLabel(n)} · A little less to remember.`)}
      ${card}
      <div class="stats">${w}${b}</div>
      <button class="btn primary" data-act="go" data-id="check">I'm heading out ${I('right', 18)}</button>
      <p class="caption">${items.length} items for today${bag ? ` · ${esc(bag.name)} profile` : ''}</p>
      ${out ? `<button class="row-link" data-act="home-reset">${I('home', 20)}<div><b>Back home?</b><span>Reset your list for tomorrow</span></div>${I('chevR', 18)}</button>` : ''}
      <button class="row-link" data-act="go" data-id="settings">${I('nfc', 20)}<div><b>A tap on your way out.</b><span>${tapSub}</span></div>${I('chevR', 18)}</button>`;
  }

  /* ---------- Departure checklist (normal + late mode) ---------- */

  const GROUP_LABEL = { Essentials: 'Essentials', Event: 'Event-specific items', Today: 'Just for today',
                        Weather: 'Weather', Device: 'Battery', Bags: 'Bags' };

  /*
   * "+ Add item" row. Adds to that day's list, or to the bag when "Save to bag" is ticked.
   * date: the day the item is for; plan: the bag it can be saved to (or null).
   */
  function addItemRow(date, plan) {
    return `
      <form class="add-item" data-date="${E.ymd(date)}" data-plan="${plan ? esc(plan.id) : ''}">
        <div class="add-line">
          <span class="add-ic">${I('plus', 16)}</span>
          <input name="item" placeholder="Add an item…" autocomplete="off" enterkeyhint="done" aria-label="Add an item" maxlength="40">
          <button class="add-btn" type="submit">Add</button>
        </div>
        ${plan ? `<label class="keep"><input type="checkbox" name="keep"><span>Also save to ${esc(E.bagName(plan))}</span></label>` : ''}
      </form>`;
  }

  function itemRow(i, d) {
    const packed = !!d.packed[i.id];
    const skipped = !!d.skipped[i.id];
    return `
      <li class="item ${packed ? 'packed' : ''} ${skipped ? 'skipped' : ''}">
        <span class="item-ic">${window.itemIcon(i.name)}</span>
        <div class="item-txt" data-act="pack" data-id="${i.id}">
          <b>${esc(i.name)}</b>${skipped ? '<span>Left on purpose</span>' : i.why ? `<span>${esc(i.why)}</span>` : ''}
        </div>
        ${i.group === 'Today' && editList ? `<button class="leave-it" data-act="extra-del" data-id="${esc(i.name)}">Remove</button>`
          : editList || skipped ? `<button class="leave-it" data-act="skip" data-id="${i.id}">${skipped ? 'Undo' : 'Leave it'}</button>` : ''}
        ${skipped ? '' : box(packed, 'pack', i.id, `Packed ${i.name}`)}
      </li>`;
  }

  function groupMeta(g, ev, d) {
    if (g.name === 'Essentials') return `${g.items.filter((i) => d.packed[i.id] || d.skipped[i.id]).length} of ${g.items.length}`;
    if (g.name === 'Event') return ev ? esc(ev.name) : '';
    if (g.name === 'Today') return 'Added by you';
    if (g.name === 'Weather') return weather ? `${Math.round(weather.temp)}° · ${weather.rain}% rain` : '';
    if (g.name === 'Device') return battery ? `Phone at ${Math.round(battery.level * 100)}%` : 'Marked low';
    if (g.name === 'Bags') return "Today's profile";
    return '';
  }

  function warnBlock() {
    if (!warnMissing) return '';
    return `
      <section class="warn">
        <p>${I('alert', 18)} <span><b>Still missing:</b> ${warnMissing.map(esc).join(', ')}</span></p>
        <div class="two">
          <button class="btn soft" data-act="cancel-leave">Wait, grab them</button>
          <button class="btn danger" data-act="leave-anyway">Go anyway</button>
        </div>
      </section>`;
  }

  function renderCheck() {
    const { n, ev, items, rushed } = current();
    if (rushed && !fullList) return renderLate(n, ev, items);
    const d = day();
    const done = items.filter((i) => d.packed[i.id] || d.skipped[i.id]).length;
    const left = items.length - done;
    const groups = E.groupItems(items).map((g) => `
      <div class="group-head"><b>${GROUP_LABEL[g.name] || esc(g.name)}</b><span>${groupMeta(g, ev, d)}</span></div>
      <ul class="list">${g.items.map((i) => itemRow(i, d)).join('')}</ul>`).join('');

    return `
      ${topbar('home', 'OutTheDoor')}
      ${title('A quick check.', ev ? `${esc(ev.name)} at ${hm(E.toMin(ev.time))} · Leave by ${hm(E.leaveBy(ev))}` : 'Just the everyday basics today.')}
      <div class="progress">
        <div><b>${done} of ${items.length} packed</b><span>${left ? `${left} to go` : 'All set'}</span></div>
        <i class="segs" style="--n:${items.length}">${items.map((_, k) => `<em class="${k < done ? 'on' : ''}"></em>`).join('')}</i>
      </div>
      ${groups}
      ${addItemRow(n, ev && S.events.find((p) => p.id === ev.planId))}
      <button class="text-btn" data-act="edit-list">${I(editList ? 'check' : 'pencil', 14)} ${editList ? 'Done editing' : "Edit today's list"}</button>
      ${warnBlock()}
      <button class="btn primary" data-act="leave">${left ? `Heading out · ${left} to go ${I('right', 18)}` : `All packed ${I('check', 18)}`}</button>
      ${rushed ? '<button class="text-btn" data-act="late-view">Back to late mode</button>' : ''}`;
  }

  function renderLate(n, ev, items) {
    const d = day();
    const { shown, hidden } = E.splitForRush(items, true);
    const ready = (a) => a.filter((i) => d.packed[i.id] || d.skipped[i.id]).length;
    const lateBy = minsOf(n) - E.leaveBy(ev);
    const arrive = minsOf(n) + (Number(ev.travel) || 0);
    const must = ev.mustHave ? (ev.items || []) : [];

    return `
      <section class="late-head">
        <div class="topbar"><span class="late-tag">${I('alarm', 16)} Late mode</span>${pill(FAKE_NOW || S.sample ? 'Sample state' : '')}</div>
        <h1>Time to go.<br>Keep it essential.</h1>
        <p class="late-note">${I('alert', 16)}<span>${lateBy ? `${dur(lateBy)} past` : 'Right at'} your ${hm(E.leaveBy(ev))} departure.<br>Leave now → arrive around ${hm(arrive)}.</span></p>
      </section>
      <div class="group-head late-h"><b class="big">The must-haves</b><span>${ready(shown)} of ${shown.length} ready</span></div>
      <ul class="list">${shown.map((i) => itemRow(i, d)).join('')}</ul>
      ${hidden.length ? `
        <button class="others ${showOthers ? 'open' : ''}" data-act="others">
          ${I('layers', 20)}
          <div><b>Other items · ${ready(hidden)} of ${hidden.length} ready</b><span>${esc(hidden.map((i) => i.name).join(', '))}</span></div>
          ${I('chevD', 18)}
        </button>
        ${showOthers ? `<ul class="list">${hidden.map((i) => itemRow(i, d)).join('')}</ul>` : ''}` : ''}
      <p class="note">${must.length ? `${esc(must.join(', '))} ${must.length > 1 ? 'are' : 'is'} required for ${esc(ev.name)}. ` : ''}Check the essentials before you leave.</p>
      ${warnBlock()}
      <button class="btn late" data-act="leave">Essentials packed — let's go ${I('right', 18)}</button>
      <button class="text-btn" data-act="full-list">Return to full checklist</button>`;
  }

  /* ---------- All packed ---------- */

  function renderDone() {
    const { n, ev, items } = current();
    const d = day();
    const packed = items.filter((i) => d.packed[i.id]).length;
    const missed = items.filter((i) => !d.packed[i.id] && !d.skipped[i.id]);
    const arrive = minsOf(n) + (ev ? Number(ev.travel) || 0 : 0);
    const groups = E.groupItems(items).map((g) => `
      <li>${I('checkCircle', 20)}<div><b>${GROUP_LABEL[g.name] || esc(g.name)}</b><span>${esc(g.items.map((i) => i.name).join(', '))}</span></div></li>`).join('');

    return `
      ${topbar('home', 'OutTheDoor')}
      ${title(missed.length ? 'Out the door.' : 'All packed.', missed.length ? 'Have a good one.' : 'One less thing on your mind.')}
      <div class="done-mark"><span>${I('check', 30)}</span></div>
      <p class="done-count">${packed} of ${items.length}. ${missed.length ? 'Off you go.' : "You're good to go."}</p>
      <section class="arrive">
        <div><span>${ev ? 'Leave now, arrive around' : 'Out the door at'}</span><b>${hm(ev ? arrive : minsOf(n))}</b></div>
        ${ev ? `<p>${esc(ev.name)} · ${hm(E.toMin(ev.time))} · ${dur(Number(ev.travel) || 0)} to get there</p>` : ''}
      </section>
      <ul class="summary">${groups}</ul>
      <p class="note center">${missed.length ? `Left behind: ${esc(missed.map((i) => i.name).join(', '))}.` : 'Take your time. You remembered the important things.'}</p>
      <button class="btn primary" data-act="go" data-id="home">Back to home ${I('home', 18)}</button>
      <p class="caption">Tap your door tag again when you get back.</p>`;
  }

  /* ---------- Welcome home ---------- */

  function renderWelcome() {
    const n = now();
    const tom = E.firstTomorrow(allEvents(), n);
    const charge = ['Phone', 'Power bank', 'Laptop'];
    const top = Object.entries(S.forgotten || {}).sort((a, b) => b[1] - a[1]).slice(0, 3);

    return `
      ${topbar('home', 'OutTheDoor', 'Tap-in complete')}
      ${title('Welcome home.', "Today's list is reset for tomorrow.")}
      <div class="group-head"><b>Plug in tonight</b><span>${charge.filter((c) => S.charge[c]).length} of ${charge.length}</span></div>
      <ul class="list">${charge.map((c) => `
        <li class="item ${S.charge[c] ? 'packed' : ''}">
          <span class="item-ic">${I(c === 'Laptop' ? 'laptop' : c === 'Phone' ? 'phone' : 'zap')}</span>
          <div class="item-txt" data-act="charge" data-id="${c}"><b>${c}</b></div>
          ${box(!!S.charge[c], 'charge', c, `Charging ${c}`)}
        </li>`).join('')}</ul>
      <section class="card soft-card">
        <h3>${I('wifi', 18)} Wi-Fi back on</h3>
        <p>Switch your phone's Wi-Fi back on so backups and updates run on home internet, not mobile data.</p>
      </section>
      <section class="card">
        <h3>${I('calendar', 18)} Tomorrow</h3>
        ${tom ? `<p><b>${esc(tom.name)}</b> at ${hm(E.toMin(tom.time))} · Leave by <b>${hm(E.leaveBy(tom))}</b></p>
                 <p class="muted">Pack tonight: ${(tom.items || []).map(esc).join(', ') || 'just the essentials'}</p>`
              : '<p class="muted">Nothing planned. Lie in.</p>'}
      </section>
      ${top.length ? `<section class="card">
        <h3>${I('alert', 18)} You forget most</h3>
        <ol class="forgot">${top.map(([k, v]) => `<li>${esc(k)} <span>${v}×</span></li>`).join('')}</ol>
      </section>` : ''}
      <button class="btn primary" data-act="go" data-id="home">Back to home ${I('home', 18)}</button>`;
  }

  /* ---------- Calendar ---------- */

  function calCard(compact) {
    /* The website can't see the phone's calendar; only the Android app can. */
    if (!NATIVE) {
      return `
        <section class="card gcal">
          <div class="gcal-top">${I('calendar', 20)}<div><b>Calendar</b><span>In the Android app · Here, add plans in Bags</span></div></div>
          ${compact ? '' : '<p class="muted small">The Android app shows the events from your phone\'s calendar (Google Calendar included) next to your weekly plans.</p>'}
        </section>`;
    }
    if (!S.calOn) {
      return `
        <section class="card gcal">
          <div class="gcal-top">${I('calendar', 20)}<div><b>Phone calendar</b><span>Not connected · Using your weekly plans</span></div></div>
          ${compact ? '' : '<p class="muted small">Your classes, labs and meetings from the calendars on this phone (Google Calendar included) show up here and on the door. Read-only, and nothing leaves the phone.</p>'}
          <button class="btn soft slim" data-act="cal-connect">Use my calendar ${I('upright', 14)}</button>
        </section>`;
    }
    const k = (S.gcal || []).length;
    const ago = S.gcalAt ? Math.max(0, Math.round((Date.now() - S.gcalAt) / 60000)) : null;
    return `
      <section class="card gcal">
        <div class="gcal-top">
          ${I('calendar', 20)}
          <div><b>Phone calendar</b><span>${k} event${k === 1 ? '' : 's'} in 2 days${ago !== null ? ` · synced ${ago ? ago + ' min ago' : 'just now'}` : ''}</span></div>
        </div>
        <div class="two">
          <button class="btn soft slim" data-act="cal-sync">${I('sync', 14)} Sync now</button>
          <button class="btn soft slim" data-act="cal-off">Turn off</button>
        </div>
      </section>`;
  }

  function startOfWeek(d) {
    const s = new Date(d);
    s.setHours(0, 0, 0, 0);
    s.setDate(s.getDate() - ((s.getDay() + 6) % 7)); /* Monday */
    return s;
  }

  function renderCalendar() {
    const n = now();
    if (!calDate) { calDate = new Date(n); calDate.setHours(0, 0, 0, 0); }
    const mon = startOfWeek(calDate);
    const week = [...Array(7)].map((_, i) => { const x = new Date(mon); x.setDate(mon.getDate() + i); return x; });
    const today = n.toDateString();
    const evs = E.eventsOn(allEvents(), calDate);
    const next = E.nextEvent(allEvents(), n);

    const cards = evs.map((ev) => {
      const t = trimmed(ev, calDate);
      const isNext = calDate.toDateString() === today && next && next.id === ev.id;
      return `
        <section class="ev-card ${isNext ? 'hot' : ''}" data-act="open-event" data-id="${esc(ev.id)}" data-date="${E.ymd(calDate)}">
          <div class="ev-top">
            <span class="tile">${I(window.eventIcon(ev.name), 20)}</span>
            <div><b>${esc(ev.name)}</b><span>${timeRange(ev)} · ${sourceOf(ev)}</span></div>
            ${I('chevR', 18)}
          </div>
          <p class="ev-line">${ev.place ? `${esc(ev.place)} · ` : ''}Leave by ${hm(E.leaveBy(ev))}</p>
          ${t.bag ? `<p class="ev-bag">${I('bag', 14)} ${esc(t.bag)} · Suggested</p>` : ''}
          <p class="ev-line">${(t.items || []).length ? esc(list(t.items)) : 'Just the essentials'}</p>
          ${isNext ? `<p class="ev-cta">Review what to carry →</p>` : ''}
        </section>`;
    }).join('');

    return `
      ${topbar()}
      ${title('Your day, ready.', 'A place for plans. A little help packing.')}
      ${calCard(false)}
      <div class="month"><b>${MON[week[3].getMonth()]} ${week[3].getFullYear()}</b>
        <span><button class="icon-btn" data-act="week" data-id="-7" aria-label="Previous week">${I('chevL', 18)}</button><button class="icon-btn" data-act="week" data-id="7" aria-label="Next week">${I('chevR', 18)}</button></span>
      </div>
      <div class="week">${week.map((x) => `
        <button class="day ${x.toDateString() === calDate.toDateString() ? 'on' : ''} ${x.toDateString() === today ? 'today' : ''}" data-act="pick-day" data-id="${E.ymd(x)}">
          <span>${'SMTWTFS'[x.getDay()]}</span><b>${x.getDate()}</b><i class="${E.eventsOn(allEvents(), x).length ? 'has' : ''}"></i>
        </button>`).join('')}
      </div>
      <div class="group-head"><b>${dayLabel(calDate)}</b><span>${evs.length} event${evs.length === 1 ? '' : 's'}</span></div>
      ${cards || `<section class="card empty"><p class="muted">Nothing planned. Lie in.</p><button class="btn soft slim" data-act="new-bag">Add a plan ${I('plus', 14)}</button></section>`}`;
  }

  /* ---------- Event packing details ---------- */

  function findEvent(id, ymd) {
    const d = new Date(`${ymd}T00:00`);
    return { ev: E.eventsOn(allEvents(), d).find((e) => e.id === id), date: d };
  }

  function renderEvent() {
    const { ev, date } = openEv ? findEvent(openEv.id, openEv.date) : {};
    if (!ev) { view = 'calendar'; return renderCalendar(); }
    const drop = S.drop[dropKey(ev, date)] || [];
    const items = ev.items || [];
    const plan = S.events.find((p) => p.id === ev.planId);
    const isToday = date.toDateString() === now().toDateString();
    const rainy = weather && weather.rain >= RAIN_LIMIT && isToday;

    const choose = ev.fromCal ? `
      <label class="change">Change
        <select data-change="match" data-id="${esc(ev.gid)}">
          <option value="">No bag</option>
          ${S.events.map((p) => `<option value="${esc(p.id)}" ${p.id === ev.planId ? 'selected' : ''}>${esc(E.bagName(p))}</option>`).join('')}
        </select>
      </label>` : `<button class="change" data-act="edit-bag" data-id="${esc(ev.id)}">Edit</button>`;

    return `
      ${topbar('calendar', 'Calendar')}
      ${title('What to bring.', `${dayLabel(date)} · Plan before you pack.`)}
      <section class="depart small">
        <div class="depart-ev plain">${I(window.eventIcon(ev.name), 22)}<b>${esc(ev.name)}</b><span class="tag">${sourceOf(ev)}</span></div>
        <p>${timeRange(ev)}${ev.place ? ` · ${esc(ev.place)}` : ''}</p>
        <p>Leave by ${hm(E.leaveBy(ev))} · ${dur(Number(ev.travel) || 0)} to get there</p>
        <div class="depart-foot split">
          <span>Phone calendar · ${S.calOn ? 'Connected' : NATIVE ? 'Not connected' : 'In the Android app'}</span>
          ${NATIVE && !S.calOn ? `<button data-act="cal-connect">Connect ${I('upright', 14)}</button>` : ''}
        </div>
      </section>
      <section class="profile">
        ${I('bag', 22)}
        <div><b>${ev.bag ? `${esc(ev.bag)} · Suggested profile` : 'No bag matched'}</b>
          <span>${plan ? `Matches “${esc(ev.name)}” · ${(plan.items || []).length} saved items` : 'Pick a bag for this event'}</span></div>
        ${choose}
      </section>
      <div class="group-head"><b>Suggested for this event</b><span>${items.length - drop.length} selected</span></div>
      <p class="note">Based on the event title and your bag. Review or deselect — suggestions can miss things.</p>
      ${items.length ? `<ul class="list">${items.map((it) => `
        <li class="item">
          <span class="item-ic">${window.itemIcon(it)}</span>
          <div class="item-txt" data-act="suggest" data-id="${esc(it)}"><b>${esc(it)}</b><span>${ev.mustHave ? `Required for ${esc(ev.name)}` : `From ${esc(ev.bag || 'your plan')}`}</span></div>
          ${box(!drop.includes(it), 'suggest', it, `Bring ${it}`)}
        </li>`).join('')}</ul>` : '<p class="note">No saved items for this bag yet.</p>'}
      ${(S.extra[E.ymd(date)] || []).length ? `
      <div class="group-head"><b>Just for this day</b><span>Added by you</span></div>
      <ul class="list">${S.extra[E.ymd(date)].map((it) => `
        <li class="item">
          <span class="item-ic">${window.itemIcon(it)}</span>
          <div class="item-txt"><b>${esc(it)}</b></div>
          <button class="icon-btn" data-act="extra-del" data-id="${esc(it)}" data-date="${E.ymd(date)}" aria-label="Remove ${esc(it)}">${I('x', 16)}</button>
        </li>`).join('')}</ul>` : ''}
      ${addItemRow(date, plan)}
      ${rainy ? `<p class="hint">${I('umbrella', 18)}<span><b>Umbrella · Suggested for the walk</b><br>${Math.round(weather.temp)}° · ${weather.rain}% rain</span></p>` : ''}
      <p class="note">Your departure list also includes ${esc(essentials().join(', '))}${ev.bag ? ` and ${esc(ev.bag)}` : ''}.</p>
      ${isToday ? `<button class="btn primary" data-act="go" data-id="check">Review departure checklist ${I('right', 18)}</button>
      <p class="caption">Opens today's list for your next departure</p>`
               : `<p class="caption">This list opens on the day, when you tap out.</p>`}`;
  }

  /* ---------- Bags ---------- */

  const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const DAY3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  /* [1,2,3,4,5] -> "Weekdays"; [1,3] -> "Mon, Wed". */
  function daysText(days) {
    const k = days.slice().sort().join('');
    if (k === '0123456') return 'Every day';
    if (k === '12345') return 'Weekdays';
    if (k === '06') return 'Weekends';
    return days.map((d) => DAY3[d]).join(', ');
  }

  const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /* "2026-12-05" -> "Sat 5 Dec". */
  function shortDate(ymd) {
    const d = new Date(`${ymd}T00:00`);
    return `${DAY3[d.getDay()]} ${d.getDate()} ${MON3[d.getMonth()]}`;
  }

  function bagCard(p, using) {
    const when = p.date ? shortDate(p.date) : using ? 'today' : daysText(p.days);
    return `
      <section class="bag-card ${using ? 'using' : ''}">
        <div class="ev-top">
          <span class="tile">${I(window.eventIcon(p.name), 20)}</span>
          <div><b>${esc(E.bagName(p))}</b><span>For ${esc(p.name)} · ${hm(E.toMin(p.time))} ${when}</span></div>
          <button class="icon-btn" data-act="edit-bag" data-id="${esc(p.id)}" aria-label="Edit ${esc(E.bagName(p))}">${I('pencil', 16)}</button>
        </div>
        <p class="bag-items">${(p.items || []).length ? esc(list(p.items)) : 'No items yet'}</p>
        <div class="bag-foot"><span>${(p.items || []).length} items${p.mustHave ? ' · Must-haves' : ''}</span>
          ${using ? `<b>${I('check', 12)} Using today</b>` : `<button data-act="edit-bag" data-id="${esc(p.id)}">Edit items →</button>`}</div>
      </section>`;
  }

  function renderBags() {
    const n = now();
    const today = E.ymd(n);
    const next = E.nextEvent(S.events, n);
    const byTime = (a, b) => E.toMin(a.time) - E.toMin(b.time);
    const weekly = S.events.filter((p) => !p.date).sort(byTime);
    /* Upcoming one-off plans, soonest first; past ones stay saved but hidden. */
    const once = S.events.filter((p) => p.date && p.date >= today)
      .sort((a, b) => (a.date === b.date ? byTime(a, b) : a.date < b.date ? -1 : 1));
    const card = (p) => bagCard(p, next && next.id === p.id);

    return `
      ${topbar()}
      ${title('A bag for every day.', 'Save the little lists. Bring the right things.')}
      ${weekly.map(card).join('') || '<p class="note">No weekly bags yet.</p>'}
      ${once.length ? `<p class="section">One-off plans</p>${once.map(card).join('')}` : ''}
      <button class="btn soft big" data-act="new-bag">Add custom profile ${I('plus', 18)}</button>
      <p class="caption">Your everyday essentials are added to every list.</p>`;
  }

  function newPlan() {
    return { name: '', time: '09:00', travel: 20, days: [1, 2, 3, 4, 5], items: [], mustHave: false,
             repeat: 'weekly', date: E.ymd(now()) };
  }

  /* Copy what's typed in the bag form into `editing`, so a re-render (chips, repeat) keeps it. */
  function syncForm() {
    const form = $('#evform');
    if (!form || !editing) return;
    const fd = new FormData(form);
    const once = String(fd.get('repeat') || 'weekly') === 'once';
    Object.assign(editing, {
      name: String(fd.get('name') || ''),
      time: String(fd.get('time') || '09:00'),
      travel: Number(fd.get('travel')) || 0,
      mustHave: !!fd.get('mustHave'),
      repeat: once ? 'once' : 'weekly',
    });
    /* Only the visible picker is in the form: keep the other one as it was. */
    if (form.querySelector('[name="d0"]')) editing.days = DAYS.map((_, i) => (fd.get('d' + i) ? i : -1)).filter((i) => i >= 0);
    if (fd.get('date')) editing.date = String(fd.get('date'));
  }

  /* Add the typed chip (if any) to the bag being edited. Returns true when something was added. */
  function addChip() {
    const field = $('#evform [name="newitem"]');
    const v = field ? field.value.trim() : '';
    if (!v) return false;
    syncForm();
    if (!editing.items.some((x) => x.toLowerCase() === v.toLowerCase())) editing.items.push(v);
    render();
    $('#evform [name="newitem"]').focus();
    return true;
  }

  function renderBagEdit() {
    if (!editing) editing = newPlan();
    const f = editing;
    const isNew = !S.events.some((e) => e.id === f.id);
    const once = f.repeat === 'once';
    return `
      ${topbar('bags', 'Bags')}
      ${title(isNew ? 'A new bag.' : `${esc(E.bagName(f))}.`, 'When you leave for it, and what goes in it.')}
      <form class="card form" id="evform">
        <label>Plan name <input name="name" required placeholder="Lab, College, Dentist…" value="${esc(f.name)}"></label>
        <span class="lbl">Repeats</span>
        <div class="seg">
          <label><input type="radio" name="repeat" value="weekly" ${once ? '' : 'checked'}><span>${I('sync', 14)} Every week</span></label>
          <label><input type="radio" name="repeat" value="once" ${once ? 'checked' : ''}><span>${I('calendar', 14)} One day</span></label>
        </div>
        ${once ? `<label>Date <input name="date" type="date" required min="${E.ymd(now())}" value="${esc(f.date || E.ymd(now()))}"></label>`
               : `<div class="daypick">${DAYS.map((d, i) => `
          <label><input type="checkbox" name="d${i}" ${f.days.includes(i) ? 'checked' : ''}><span>${d}</span></label>`).join('')}
        </div>`}
        <div class="two">
          <label>Starts at <input name="time" type="time" required value="${esc(f.time)}"></label>
          <label>Travel (min) <input name="travel" type="number" min="0" max="240" value="${Number(f.travel) || 0}"></label>
        </div>
        <span class="lbl">What goes in the bag</span>
        <div class="chips">
          ${f.items.map((it, k) => `<span class="chip">${window.itemIcon(it)}<span>${esc(it)}</span><button type="button" data-act="chip-del" data-id="${k}" aria-label="Remove ${esc(it)}">${I('x', 12)}</button></span>`).join('')}
          <span class="chip-add"><input name="newitem" placeholder="${f.items.length ? 'Add another…' : 'Lab coat, goggles…'}" autocomplete="off" enterkeyhint="done" maxlength="40" aria-label="Add an item to the bag"><button type="button" data-act="chip-add" aria-label="Add item">${I('plus', 14)}</button></span>
        </div>
        <label class="check"><input type="checkbox" name="mustHave" ${f.mustHave ? 'checked' : ''}> Must-haves: still show when I'm late</label>
        <button class="btn primary" type="submit">${isNew ? 'Add bag' : 'Save'}</button>
        ${isNew ? '' : `<button type="button" class="text-btn danger-txt" data-act="del" data-id="${esc(f.id)}">Delete this bag</button>`}
      </form>`;
  }

  /* ---------- First launch ---------- */

  function renderWelcomeFirst() {
    const steps = [
      ['nfc', 'Tap on your way out', 'An NFC tag or the door QR opens a quick checklist.'],
      ['bag', 'A bag for every plan', 'Lab, college, gym: the right things for each.'],
      ['rain', 'Ready for the day', 'Rain, battery and running late are handled for you.'],
    ];
    return `
      <section class="intro">
        <div class="intro-mark"><img src="icon.svg" alt="" width="64" height="64"><i></i></div>
        <span class="brand">OutTheDoor</span>
        <h1>Leave with<br>everything.</h1>
        <p class="sub">A quick check at the door, so the little things don't get left behind.</p>
        <ol class="intro-steps">${steps.map(([ic, h, p], k) => `
          <li style="--d:${k}"><span class="tile">${I(ic, 20)}</span><div><b>${h}</b><span>${p}</span></div></li>`).join('')}
        </ol>
        ${NATIVE ? `
        <button class="btn primary" data-act="cal-connect">${I('calendar', 18)}<span>Use my phone's calendar</span></button>
        <button class="btn soft" data-act="start">Start without it</button>
        <p class="caption">Reads the calendars on this phone (Google Calendar included), read-only. Everything stays on this phone. <a href="privacy.html">Privacy</a> · <a href="about.html">About</a></p>` : `
        <button class="btn primary" data-act="start">Get started ${I('right', 18)}</button>
        <p class="caption">Everything stays on this device. Calendar sync is in the Android app. <a href="privacy.html">Privacy</a> · <a href="about.html">About</a></p>`}
      </section>`;
  }

  /* ---------- Settings ---------- */

  function renderSettings() {
    const wSub = weather ? `${esc(weather.place || 'Forecast')} · ${Math.round(weather.temp)}° · ${weather.rain}% rain` : 'Checking forecast…';
    const bSub = battery ? `${Math.round(battery.level * 100)}%${battery.charging ? ' · Charging' : ''} · Power bank below 30%`
                         : `Remind below 30% · ${S.batteryLow ? 'Marked low' : 'Not monitored'}`;
    const prefs = [
      ['weather', weather && weather.rain >= RAIN_LIMIT ? 'rain' : 'cloud', 'Weather', wSub,
        `<p class="muted small">Umbrella from ${RAIN_LIMIT}% rain, jacket below 18°. Uses your location if you allow it, otherwise Bengaluru.</p>`],
      ['ess', 'list', 'Custom essentials', esc(essentials().join(', ')),
        `<form id="essform" class="inline-form"><input name="ess" value="${esc(essentials().join(', '))}" aria-label="Everyday essentials"><button class="btn primary slim" type="submit">Save</button></form>
         <p class="muted small">Comma separated. These show on every list, even when you're late.</p>`],
      ['bat', 'battery', 'Battery', bSub,
        battery ? '<p class="muted small">Read from your phone automatically.</p>'
                : `<p class="muted small">This browser can't read the battery (iPhone). Mark it yourself when it's low.</p>
                   <button class="btn soft slim" data-act="bat">${S.batteryLow ? 'Battery is fine now' : 'My battery is low'}</button>`],
    ];

    return `
      ${topbar()}
      ${title('Make it yours.', 'Your routines, with a little backup.')}
      ${calCard(true)}
      <p class="section">Departure preferences</p>
      <section class="card rows">${prefs.map(([id, ic, name, sub, body]) => `
        <div class="pref ${pref === id ? 'open' : ''}">
          <button class="pref-row" data-act="pref" data-id="${id}">${I(ic, 20)}<div><b>${name}</b><span>${sub}</span></div>${I(pref === id ? 'chevD' : 'chevR', 18)}</button>
          ${pref === id ? `<div class="pref-body">${body}</div>` : ''}
        </div>`).join('')}
      </section>
      ${renderDoorKey()}
      ${renderQR()}
      ${renderReminders()}
      <p class="caption">Everything stays on this phone. <a href="privacy.html">Privacy</a></p>`;
  }

  /* NFC door tag: pairing and writing in the app, NFC Tools steps on the web. */
  function renderDoorKey() {
    let status;
    let body;
    if (!NATIVE) {
      status = 'Web';
      body = `
        <ol class="steps">
          <li>Install <b>NFC Tools</b> (free, iPhone + Android).</li>
          <li>Write → Add a record → <b>URL</b> → paste the link below.</li>
          <li>Tap your phone on the tag to open your checklist.</li>
        </ol>
        <div class="url"><code>${esc(SITE)}</code><button class="icon-btn" data-act="copy" aria-label="Copy link">${I('copy', 16)}</button></div>
        <a class="btn soft slim" href="OutTheDoor.apk" download>${I('download', 14)} Android app: no tag needed (.apk)</a>`;
    } else if (!nfc.supported) {
      status = 'No NFC';
      body = '<p class="small">This phone has no NFC. Use the door QR below instead.</p>';
    } else if (!nfc.enabled) {
      status = 'NFC off';
      body = `<p class="small">NFC is switched off on this phone.</p><button class="btn soft slim" data-act="nfc-settings">Turn on NFC</button>`;
    } else if (nfcMode) {
      status = 'Waiting';
      body = `<p class="small pulse">Hold ${nfcMode === 'pair' ? 'your card' : 'a blank NFC sticker'} flat on the back of the phone…</p>
              <button class="btn soft slim" data-act="nfc-cancel">Cancel</button>`;
    } else {
      status = S.doorCard ? 'Set up' : 'Not set up';
      body = `
        <ol class="steps">
          <li>Place an NFC tag or any NFC card beside your door.</li>
          <li>Link it below. We only read its ID; nothing is written to a card.</li>
          <li>Tap your phone to open your checklist. Tap again when you're home.</li>
        </ol>
        ${S.doorCard ? `<p class="small">Door key: card <b>…${esc(S.doorCard.slice(-6))}</b></p>` : ''}
        <div class="two">
          <button class="btn primary slim" data-act="nfc-pair">${S.doorCard ? 'Change card' : 'Link a card'}</button>
          <button class="btn soft slim" data-act="nfc-write">Write a sticker</button>
        </div>`;
    }
    return `
      <section class="card tap-card">
        <div class="tap-head">${I('nfc', 20)}<b>The doorway tap</b><span>${status}</span></div>
        ${body}
      </section>`;
  }

  /* Door QR: the no-tag fallback. Same link as the tag, so it opens the same list. */
  function renderQR() {
    return `
      <section class="card qr-card">
        <div class="tap-head">${I('qr', 20)}<b>Door QR</b><span>No tag needed</span></div>
        <p class="small">Stick this by your door. Scan it with the camera on the way out, and again when you're back.</p>
        <div class="qr-frame"><img class="qr" src="door-qr.svg" alt="Door QR code that opens your checklist"></div>
        ${NATIVE ? '' : `<a class="btn soft slim" href="door-qr.html" target="_blank" rel="noopener">${I('printer', 14)} Print door sign</a>`}
      </section>`;
  }

  function renderReminders() {
    return `
      <section class="card">
        <div class="tap-head">${I('bell', 20)}<b>Reminders</b><span>${S.remindersOn ? 'On' : ''}</span></div>
        ${NATIVE ? `
        <p class="small">A notification 15 min before each leave-by time, listing what to carry. Works even when the app is closed.</p>
        <button class="btn soft slim" data-act="native-remind">${S.remindersOn ? 'Reminders on · Refresh' : 'Turn on reminders'}</button>` : `
        <p class="small">Adds every plan to your phone's calendar with an alarm before you need to leave, listing what to carry.</p>
        <div class="two">
          <button class="btn soft slim" data-act="ics">${I('calendar', 14)} Add to my calendar</button>
          <button class="btn soft slim" data-act="notif">${I('bell', 14)} Notify in app</button>
        </div>`}
      </section>`;
  }

  /* ---------- Render ---------- */

  const RENDER = { home: renderHome, check: renderCheck, done: renderDone, welcome: renderWelcome,
                   calendar: renderCalendar, event: renderEvent, bags: renderBags, bag: renderBagEdit, settings: renderSettings,
                   intro: renderWelcomeFirst };

  function render() {
    const tab = TAB_OF[view];
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.body.classList.toggle('late-mode', view === 'check' && current().rushed && !fullList);
    document.body.classList.toggle('no-tabs', view === 'intro');
    $('#view').innerHTML = RENDER[view]();
    justTicked = null;
  }

  /* Background refresh: skip forms so typing is never wiped. */
  function softRender() { if (view !== 'bag' && pref !== 'ess') render(); }

  function go(v) {
    view = v;
    warnMissing = null;
    if (v !== 'check') { editList = false; showOthers = false; }
    render();
    window.scrollTo(0, 0);
  }

  /* ---------- Actions ---------- */

  function leave(force) {
    const { items, rushed } = current();
    const d = day();
    const late = rushed && !fullList;
    const missing = items.filter((i) => i.critical && !d.packed[i.id] && !d.skipped[i.id]).map((i) => i.name);
    if (missing.length && !force) { warnMissing = missing; render(); return; }

    /* Count what was left behind without a deliberate "leave it". */
    const { shown } = E.splitForRush(items, late);
    shown.filter((i) => !d.packed[i.id] && !d.skipped[i.id]).forEach((i) => {
      S.forgotten[i.name] = (S.forgotten[i.name] || 0) + 1;
    });
    S.lastLeft = now().getTime();
    save();
    go('done');
  }

  function welcomeHome() {
    S.lastHome = now().getTime();
    S.day = { date: now().toDateString(), packed: {}, skipped: {} };
    S.charge = {};
    fullList = false;
    save();
  }

  /* The user changed their plans: stop calling them "sample". */
  function plansChanged() {
    S.sample = false;
    if (S.remindersOn) scheduleReminders(false);
  }

  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-act], .tab');
    if (!t || t.tagName === 'SELECT') return;
    if (t.classList.contains('tab')) { go(t.dataset.tab); return; }
    const id = t.dataset.id;
    const d = day();
    switch (t.dataset.act) {
      case 'go': go(id); return;
      case 'pack':
        justTicked = id;
        d.packed[id] = !d.packed[id];
        if (d.packed[id]) delete d.skipped[id];
        if (navigator.vibrate) navigator.vibrate(15);
        warnMissing = null;
        break;
      case 'skip':
        d.skipped[id] = !d.skipped[id];
        if (d.skipped[id]) delete d.packed[id];
        warnMissing = null;
        break;
      case 'edit-list': editList = !editList; break;
      case 'others': showOthers = !showOthers; break;
      case 'full-list': fullList = true; break;
      case 'late-view': fullList = false; break;
      case 'bat': S.batteryLow = !S.batteryLow; break;
      case 'leave': leave(false); return;
      case 'leave-anyway': leave(true); return;
      case 'cancel-leave': warnMissing = null; break;
      case 'home-reset': welcomeHome(); go('welcome'); toast('List reset for tomorrow'); return;
      case 'charge': justTicked = id; S.charge[id] = !S.charge[id]; break;
      case 'open-event': openEv = { id, date: t.dataset.date }; go('event'); return;
      case 'suggest': {
        const { ev: e, date } = findEvent(openEv.id, openEv.date);
        const k = dropKey(e, date);
        const drop = S.drop[k] || [];
        justTicked = id;
        S.drop[k] = drop.includes(id) ? drop.filter((x) => x !== id) : drop.concat(id);
        break;
      }
      case 'week': calDate = new Date(calDate); calDate.setDate(calDate.getDate() + Number(id)); break;
      case 'pick-day': calDate = new Date(`${id}T00:00`); break;
      case 'edit-bag': {
        const e = S.events.find((x) => x.id === id);
        editing = { ...newPlan(), ...e, items: (e.items || []).slice(), days: (e.days || []).slice(), repeat: e.date ? 'once' : 'weekly' };
        if (!e.date) editing.date = E.ymd(now());
        go('bag');
        return;
      }
      case 'new-bag': editing = newPlan(); go('bag'); return;
      case 'chip-add': addChip(); return;
      case 'chip-del': syncForm(); editing.items.splice(Number(id), 1); render(); return;
      case 'extra-del': {
        const k = t.dataset.date || E.ymd(now());
        S.extra[k] = (S.extra[k] || []).filter((x) => x !== id);
        if (!S.extra[k].length) delete S.extra[k];
        break;
      }
      case 'start': S.onboarded = true; save(); go('home'); return;
      case 'del':
        S.events = S.events.filter((e) => e.id !== id);
        editing = null;
        plansChanged();
        save();
        toast('Bag removed');
        go('bags');
        return;
      case 'pref': pref = pref === id ? null : id; break;
      case 'ics': downloadICS(); return;
      case 'native-remind': scheduleReminders(true); return;
      case 'cal-connect': connectCalendar(); return;
      case 'cal-sync': syncCalendar(true); return;
      case 'cal-off':
        S.calOn = false;
        S.gcal = [];
        toast('Calendar turned off');
        break;
      case 'nfc-pair': nfcMode = 'pair'; break;
      case 'nfc-write':
        nfcMode = 'write';
        PL.NfcDoor.startWrite({ url: SITE });
        break;
      case 'nfc-cancel':
        if (nfcMode === 'write') PL.NfcDoor.cancelWrite();
        nfcMode = null;
        break;
      case 'nfc-settings': PL.NfcDoor.openSettings(); return;
      case 'notif': askNotify(); return;
      case 'copy':
        navigator.clipboard.writeText(SITE)
          .then(() => toast('Link copied'), () => toast('Copy failed, long-press the link'));
        return;
      default: return;
    }
    save();
    render();
  });

  /* "Change" bag for a phone calendar event. */
  document.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.name === 'repeat' && t.form && t.form.id === 'evform') { syncForm(); render(); return; }
    if (t.dataset.change !== 'match') return;
    S.match[t.dataset.id] = t.value;
    save();
    render();
  });

  document.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    if (ev.target.id === 'essform') {
      const list2 = String(fd.get('ess')).split(',').map((s) => s.trim()).filter(Boolean);
      S.essentials = list2.length ? list2 : null;
      pref = null;
      save();
      render();
      toast('Essentials saved');
      return;
    }
    if (ev.target.classList.contains('add-item')) { addItem(ev.target, fd); return; }
    if (ev.target.id !== 'evform') return;
    /* Enter in the "add item" box adds a chip instead of saving the whole bag. */
    if (document.activeElement && document.activeElement.name === 'newitem' && addChip()) return;
    syncForm();
    const once = editing.repeat === 'once';
    if (!once && !editing.days.length) { toast('Pick at least one day'); return; }
    const pending = String(fd.get('newitem') || '').trim();
    const e = {
      id: editing.id || 'e' + Date.now(),
      name: editing.name.trim(),
      time: editing.time,
      travel: editing.travel,
      days: once ? [] : editing.days,
      items: pending && !editing.items.includes(pending) ? editing.items.concat(pending) : editing.items,
      mustHave: editing.mustHave,
    };
    if (once) e.date = editing.date;
    const isNew = !S.events.some((x) => x.id === e.id);
    S.events = S.events.filter((x) => x.id !== e.id).concat(e);
    editing = null;
    plansChanged();
    save();
    toast(isNew ? 'Bag added' : 'Saved');
    go('bags');
  });

  /* "+ Add item": for that day only, or saved into the bag too. */
  function addItem(form, fd) {
    const name = String(fd.get('item') || '').trim();
    if (!name) return;
    const date = form.dataset.date;
    const plan = form.dataset.plan && S.events.find((p) => p.id === form.dataset.plan);
    if (plan && fd.get('keep')) {
      if (!plan.items.some((x) => x.toLowerCase() === name.toLowerCase())) plan.items.push(name);
      plansChanged();
      toast(`${name} saved to ${E.bagName(plan)}`);
    } else {
      const day2 = S.extra[date] || [];
      if (!day2.some((x) => x.toLowerCase() === name.toLowerCase())) S.extra[date] = day2.concat(name);
      toast(`${name} added for ${date === E.ymd(now()) ? 'today' : shortDate(date)}`);
    }
    save();
    render();
    /* Keep the cursor in the box so several items can go in quickly. */
    const again = $('.add-item input[name="item"]');
    if (again) again.focus();
  }

  /* ---------- Reminders ---------- */

  function downloadICS() {
    const blob = new Blob([E.buildICS(S.events, now(), essentials())], { type: 'text/calendar' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'outthedoor-reminders.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('Open the file to add it to your calendar');
  }

  function askNotify() {
    if (!('Notification' in window)) {
      toast('iPhone: Share → Add to Home Screen first');
      return;
    }
    Notification.requestPermission().then((p) => toast(p === 'granted' ? 'Notifications on' : 'Notifications blocked'));
  }

  /* While the app is open: nudge 15 min before leave-by, once per event per day. */
  function checkNudge() {
    const n = now();
    const ev = E.nextEvent(allEvents(), n);
    if (!ev) return;
    const left = E.leaveBy(ev) - minsOf(n);
    const key = n.toDateString() + ev.id;
    if (left > 15 || left < 0 || S.notified[key]) return;
    S.notified = { [key]: true }; /* keep only today's */
    save();
    const body = `Leave in ${left} min. Carry: ${essentials().concat(ev.items || []).join(', ')}`;
    toast(`${ev.name}: ${body}`);
    if (window.Notification && Notification.permission === 'granted' && navigator.serviceWorker) {
      navigator.serviceWorker.ready.then((r) => r.showNotification(`Time to pack for ${ev.name}`, { body, tag: key }));
    }
  }

  /* ---------- Door tap (tag, card, QR or ?tap=1) ---------- */

  /* One tap does both jobs: leaving -> checklist, coming back -> Welcome Home. */
  function doTap(quiet) {
    const mode = E.tapMode(S, now());
    if (mode === 'home') welcomeHome();
    view = mode === 'home' ? 'welcome' : 'check';
    warnMissing = null;
    if (quiet) return;
    if (navigator.vibrate) navigator.vibrate([30, 40, 30]);
    go(view);
    toast(mode === 'home' ? 'Welcome home!' : 'Door tap: a quick check');
  }

  /* ---------- Android app extras (Capacitor plugins) ---------- */

  function refreshNfc() {
    if (!PL.NfcDoor) return;
    PL.NfcDoor.status().then((s) => { nfc = s; softRender(); }).catch(() => {});
  }

  /* A card or tag touched the phone. */
  function onCard(t) {
    const uid = t.uid || '';
    const url = t.url || '';
    if (nfcMode === 'write') return; /* the "written" event reports back */
    if (nfcMode === 'pair') {
      S.doorCard = uid;
      nfcMode = null;
      save();
      render();
      toast('Saved! That card is now your door key.');
      return;
    }
    if (url.includes('outthedoor') || (S.doorCard && uid === S.doorCard)) { doTap(); return; }
    if (!S.doorCard && uid) {
      /* First card ever tapped becomes the door key: zero setup. */
      S.doorCard = uid;
      save();
      doTap();
      toast('This card is now your door key');
      return;
    }
    toast("That's not your door card");
  }

  function initNative() {
    if (!NATIVE) return;
    if (PL.NfcDoor) {
      refreshNfc();
      PL.NfcDoor.addListener('tag', onCard);
      PL.NfcDoor.addListener('written', (r) => {
        nfcMode = null;
        render();
        toast(r.ok ? 'Tag written! Stick it by the door.' : 'Could not write: ' + r.error);
      });
    }
    if (PL.App) {
      PL.App.addListener('appUrlOpen', (e) => {
        if (String(e.url).includes('tap=1')) doTap();
      });
      PL.App.getLaunchUrl().then((r) => { if (r && r.url && r.url.includes('tap=1')) doTap(); }).catch(() => {});
      PL.App.addListener('appStateChange', (st) => { if (st.isActive) { refreshNfc(); calStale(5) ? syncCalendar(false) : softRender(); } });
    }
    if (S.remindersOn) scheduleReminders(false);
  }

  /*
   * Weekly phone notifications 15 min before each leave-by time.
   * Rebuilt from scratch every time the plans change.
   */
  async function scheduleReminders(ask) {
    const LN = PL.LocalNotifications;
    if (!LN) return;
    try {
      let p = await LN.checkPermissions();
      if (p.display !== 'granted' && ask) p = await LN.requestPermissions();
      if (p.display !== 'granted') { if (ask) toast('Notifications are blocked in phone settings'); return; }

      const pending = await LN.getPending();
      if (pending.notifications.length) {
        await LN.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
      }
      const out = [];
      S.events.forEach((e, ei) => {
        if (!e.date) return;
        const at = new Date(`${e.date}T00:00`);
        at.setMinutes(E.leaveBy(e) - 15);
        if (at > new Date()) {
          out.push({ id: (ei + 1) * 10 + 9, title: `Leave in 15 min for ${e.name}`,
                     body: 'Carry: ' + essentials().concat(e.items || []).join(', '), schedule: { at, allowWhileIdle: true } });
        }
      });
      S.events.forEach((e, ei) => (e.days || []).forEach((d) => {
        let m = E.leaveBy(e) - 15;
        let wd = d;
        if (m < 0) { m += 1440; wd = (d + 6) % 7; } /* crosses midnight -> day before */
        out.push({
          id: (ei + 1) * 10 + d,
          title: `Leave in 15 min for ${e.name}`,
          body: 'Carry: ' + essentials().concat(e.items || []).join(', '),
          schedule: { on: { weekday: wd + 1, hour: Math.floor(m / 60), minute: m % 60 }, allowWhileIdle: true },
        });
      }));
      if (out.length) await LN.schedule({ notifications: out });
      S.remindersOn = true;
      save();
      if (ask) toast(`${out.length} weekly reminders set`);
      softRender();
    } catch (err) {
      toast('Reminders failed: ' + (err.message || err));
    }
  }

  /* ---------- Phone calendar (Android app) ---------- */

  /* Calendar is on and its last sync is older than `min` minutes. */
  const calStale = (min) => !!(S.calOn && (!S.gcalAt || Date.now() - S.gcalAt > min * 60000));

  /*
   * Calendar events for the next two days, dressed as one-off plans.
   * The bag comes from the plan the user picked ("Change"), or the plan whose
   * name appears in the event title (e.g. "Chemistry Lab" -> your "Lab" bag).
   */
  function calendarEvents() {
    return (S.gcal || []).map((g) => {
      const t = g.title.toLowerCase();
      const picked = S.match[g.id];
      const plan = picked !== undefined
        ? S.events.find((p) => p.id === picked)
        : S.events.find((p) => p.name && t.includes(p.name.toLowerCase()));
      return {
        id: 'g' + g.id, gid: g.id, name: g.title, time: g.time, end: g.end, date: g.date, place: g.place,
        fromCal: true, planId: plan ? plan.id : null, bag: plan ? E.bagName(plan) : null,
        travel: plan ? plan.travel : 20,
        items: plan ? plan.items : [],
        mustHave: plan ? plan.mustHave : false,
      };
    });
  }

  /* Weekly plans (each is its own bag) plus calendar events. */
  function allEvents() {
    return S.events.map((e) => ({ ...e, planId: e.id, bag: E.bagName(e) })).concat(calendarEvents());
  }

  /* Ask Android for calendar access (read-only), then pull the next two days. */
  async function connectCalendar() {
    if (!NATIVE || !PL.DeviceCalendar) { toast('Calendar works in the Android app'); return; }
    try {
      const p = await PL.DeviceCalendar.requestPermissions({ permissions: ['calendar'] });
      if (p.calendar !== 'granted') { toast('Calendar access was not allowed. You can allow it in Android settings.'); return; }
    } catch (err) {
      toast('Calendar: ' + (err.message || err));
      return;
    }
    S.calOn = true;
    S.onboarded = true;
    save();
    await syncCalendar(true);
    if (view === 'intro') view = 'home';
    render();
  }

  const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

  /* Events from 12 h ago to 48 h ahead, from every calendar shown on the phone. */
  async function syncCalendar(loud) {
    if (!S.calOn || !NATIVE || !PL.DeviceCalendar) { softRender(); return; }
    const from = new Date(now().getTime() - 12 * 3600000);
    const to = new Date(now().getTime() + 48 * 3600000);
    try {
      const r = await PL.DeviceCalendar.events({ from: from.getTime(), to: to.getTime() });
      S.gcal = (r.events || []).map((e) => {
        const d = new Date(e.begin);
        const end = new Date(e.end);
        return {
          id: e.id, title: e.title || 'Event', date: E.ymd(d), time: hhmm(d),
          end: end.toDateString() === d.toDateString() ? hhmm(end) : '',
          place: e.place ? String(e.place).split(',')[0] : '',
        };
      });
      S.gcalAt = Date.now();
      S.sample = false;
      save();
      if (loud) toast(`${S.gcal.length} calendar event${S.gcal.length === 1 ? '' : 's'} in the next 2 days`);
    } catch (err) {
      /* Permission taken away in Android settings: switch off until connected again. */
      if (/permission/i.test(String(err.message || err))) { S.calOn = false; S.gcal = []; save(); }
      if (loud) toast('Calendar sync failed: ' + (err.message || err));
    }
    softRender();
  }

  /* ---------- Boot ---------- */

  /* Forget deselected suggestions from past days. */
  const todayKey = E.ymd(now());
  Object.keys(S.drop).forEach((k) => { if (k.split('@')[1] < todayKey) delete S.drop[k]; });
  Object.keys(S.extra).forEach((k) => { if (k < todayKey) delete S.extra[k]; });

  if (params.get('tap')) {
    doTap(true);
    /* Drop ?tap so a page refresh does not count as another tap. */
    params.delete('tap');
    history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : ''));
  }
  /* First launch (no data saved yet, not opened by a tag): show the welcome screen. */
  if (!S.onboarded && S.sample && !params.get('tap')) view = 'intro';
  /* Demo/screenshot shortcut: ?view=check etc. */
  if (RENDER[params.get('view')]) view = params.get('view');

  if (!NATIVE && 'serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  if (calStale(15)) syncCalendar(false);

  initWeather();
  initBattery();
  initNative();
  render();
  checkNudge();
  setInterval(() => { softRender(); checkNudge(); }, 30000);
})();
