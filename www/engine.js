/*
 * engine.js — OutTheDoor decision logic (no DOM, no storage).
 *
 * Kept pure so it can be checked in node (test.js) and reused by app.js.
 * Everything takes "now" as an argument so tests can fake the clock.
 */
(function (root) {
  'use strict';

  /* The default everyday items that are never hidden, even in rushed mode (editable in Settings). */
  const ESSENTIALS = ['Phone', 'Keys', 'Wallet', 'Student ID'];

  /* Rain chance (%) at or above which an umbrella is suggested. */
  const RAIN_LIMIT = 40;
  /* Temperature (°C) below which a jacket is suggested. */
  const COLD_LIMIT = 18;
  /* Battery fraction (0–1) below which a power bank is suggested. */
  const BATTERY_LIMIT = 0.3;
  /* How long after an event starts we still treat it as "the next one". */
  const LATE_GRACE_MIN = 30;

  /* "09:30" -> 570 (minutes since midnight). */
  function toMin(hm) {
    const [h, m] = String(hm).split(':').map(Number);
    return h * 60 + (m || 0);
  }

  /* 570 -> "9:30 AM" for display. */
  function fmtMin(min) {
    const m = ((min % 1440) + 1440) % 1440;
    const h = Math.floor(m / 60);
    const mm = String(m % 60).padStart(2, '0');
    return `${h % 12 || 12}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
  }

  function nowMin(now) {
    return now.getHours() * 60 + now.getMinutes();
  }

  /* Events that happen on the given date's weekday, sorted by start time. */
  /* Local YYYY-MM-DD, used for one-off events that carry a date. */
  function ymd(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function eventsOn(events, date) {
    const dow = date.getDay();
    const day = ymd(date);
    return events
      /* Weekly plans match the weekday; calendar events match their exact date. */
      .filter((e) => (e.date ? e.date === day : (e.days || []).includes(dow)))
      .sort((a, b) => toMin(a.time) - toMin(b.time));
  }

  /*
   * The event you are leaving for: the first one today that has not
   * started more than LATE_GRACE_MIN minutes ago. Null if none left.
   */
  function nextEvent(events, now) {
    const n = nowMin(now);
    return eventsOn(events, now).find((e) => toMin(e.time) > n - LATE_GRACE_MIN) || null;
  }

  /* First event tomorrow (used by the Welcome Home screen). */
  function firstTomorrow(events, now) {
    const t = new Date(now);
    t.setDate(t.getDate() + 1);
    return eventsOn(events, t)[0] || null;
  }

  /* Minutes-since-midnight at which you must walk out for this event. */
  function leaveBy(event) {
    return toMin(event.time) - (Number(event.travel) || 0);
  }

  /* Rushed = you are already past the leave-by time. */
  function isRushed(event, now) {
    return !!event && nowMin(now) >= leaveBy(event);
  }

  /* "Lab" -> "Lab Bag"; names that already end in "bag" stay as they are. */
  function bagName(event) {
    const n = String(event.name || '').trim();
    return /bag$/i.test(n) ? n : `${n} Bag`;
  }

  /*
   * Build the checklist for this departure.
   *   ctx.event      – next event or null
   *   ctx.weather    – { rain: %, temp: °C } or null if unknown
   *   ctx.battery    – { level: 0–1, charging: bool } or null if unknown
   *   ctx.essentials – the user's own everyday list (defaults to ESSENTIALS)
   *   ctx.extras     – items added for today only
   * Returns items: { id, name, critical, group, why }
   * Groups: Essentials, Event, Today, Weather, Device, Bags (shown in that order).
   */
  function buildChecklist(ctx) {
    const items = [];
    const add = (name, critical, group, why) => {
      /* Skip duplicates (e.g. someone typed "Phone" into a plan again). */
      if (items.some((i) => i.name.toLowerCase() === name.toLowerCase())) return;
      items.push({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, critical, group, why: why || '' });
    };

    (ctx.essentials && ctx.essentials.length ? ctx.essentials : ESSENTIALS).forEach((n) => add(n, true, 'Essentials'));

    if (ctx.event) {
      (ctx.event.items || []).forEach((n) => add(n, !!ctx.event.mustHave, 'Event'));
    }

    /* One-off items the user added just for today. */
    (ctx.extras || []).forEach((n) => add(n, false, 'Today'));

    const w = ctx.weather;
    if (w && w.rain >= RAIN_LIMIT) add('Umbrella', false, 'Weather', `${w.rain}% chance of rain`);
    if (w && w.temp < COLD_LIMIT) add('Jacket', false, 'Weather', `${Math.round(w.temp)}° outside`);

    const b = ctx.battery;
    if (b && b.level < BATTERY_LIMIT && !b.charging) {
      add('Power bank', false, 'Device', `Phone at ${Math.round(b.level * 100)}%`);
    }

    /* The bag for this plan; calendar events carry the bag of the plan they matched (or none). */
    const bag = ctx.event && ('bag' in ctx.event ? ctx.event.bag : ctx.event.name && bagName(ctx.event));
    if (bag) add(bag, false, 'Bags');
    return items;
  }

  /* Rushed mode keeps only critical items; the rest are tucked away. */
  function splitForRush(items, rushed) {
    if (!rushed) return { shown: items, hidden: [] };
    return {
      shown: items.filter((i) => i.critical),
      hidden: items.filter((i) => !i.critical),
    };
  }

  /* Group items keeping first-seen group order: Essentials, Event, Weather, Device, Bags. */
  function groupItems(items) {
    const out = [];
    items.forEach((i) => {
      let g = out.find((x) => x.name === i.group);
      if (!g) out.push((g = { name: i.group, items: [] }));
      g.items.push(i);
    });
    return out;
  }

  /*
   * One-tap mode choice for the single NFC tag.
   * If you already left today and haven't come back yet -> 'home'; else 'door'.
   */
  function tapMode(state, now) {
    const today = now.toDateString();
    const leftToday = state.lastLeft && new Date(state.lastLeft).toDateString() === today;
    const backSince = state.lastHome && state.lastHome > (state.lastLeft || 0);
    return leftToday && !backSince ? 'home' : 'door';
  }

  /*
   * Calendar file (.ics) with a weekly repeating event per timetable entry.
   * Each has an alarm 15 min before leave-by that lists what to carry, so
   * the phone's own calendar reminds you even when this app is closed.
   */
  function buildICS(events, now, essentials) {
    const DAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = (d) =>
      `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
    const esc = (s) => String(s).replace(/([,;\\])/g, '\\$1');

    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//OutTheDoor//EN', 'CALSCALE:GREGORIAN'];
    events.forEach((e, idx) => {
      const once = !!e.date;
      if (!once && (!e.days || !e.days.length)) return;
      /* Weekly: start on the next date that matches a weekday. One-off: its own date. */
      const start = once ? new Date(`${e.date}T00:00`) : new Date(now);
      start.setHours(0, 0, 0, 0);
      if (once && start < new Date(now.toDateString())) return;
      if (!once) while (!e.days.includes(start.getDay())) start.setDate(start.getDate() + 1);
      const mins = toMin(e.time);
      start.setHours(Math.floor(mins / 60), mins % 60);
      const end = new Date(start.getTime() + 60 * 60000);
      const carry = (essentials || ESSENTIALS).concat(e.items || []).join(', ');
      const before = (Number(e.travel) || 0) + 15;

      lines.push(
        'BEGIN:VEVENT',
        `UID:otd-${idx}-${esc(e.name).replace(/\W/g, '')}@outthedoor`,
        `DTSTAMP:${stamp(now)}`,
        `DTSTART:${stamp(start)}`,
        `DTEND:${stamp(end)}`,
        ...(once ? [] : [`RRULE:FREQ=WEEKLY;BYDAY=${e.days.map((d) => DAY[d]).join(',')}`]),
        `SUMMARY:${esc(e.name)}`,
        `DESCRIPTION:Carry: ${esc(carry)}`,
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        `DESCRIPTION:Leave soon for ${esc(e.name)}. Carry: ${esc(carry)}`,
        `TRIGGER:-PT${before}M`,
        'END:VALARM',
        'END:VEVENT'
      );
    });
    lines.push('END:VCALENDAR');
    return lines.join('\r\n');
  }

  const api = {
    ESSENTIALS, toMin, fmtMin, ymd, bagName, eventsOn, nextEvent, firstTomorrow, leaveBy,
    isRushed, buildChecklist, splitForRush, groupItems, tapMode, buildICS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.OTD = api;
})(this);
