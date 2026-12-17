// Pure timing logic of /screen/v2: no DOM, no network, no audio.
// app.js feeds it the clock and the class schedule; tests/screen-v2.test.mjs checks it.

export const SEC = 1000;
export const MIN = 60 * SEC;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
export const CLASS_END = 55 * MIN;
export const LAST_STRETCH = 45 * MIN; // «Quedan 10 minutos»: the number turns #04afdd and the voice says it
export const TZ = "America/Argentina/Buenos_Aires";

// Voice cues, relative to the start of the class they belong to. Each plays a recorded file.
// «start», «minute45» and «end» open with a 0.4 s electronic chime and the voice comes in at 0.8 s;
// «start» fires 0.3 s early so the chime lands just before :00 and the voice about 0.5 s after it.
export const START_LEAD_MS = 300;
export const CUES = [
  { id: "count5", line: "count5", offset: -5 * SEC },
  { id: "count4", line: "count4", offset: -4 * SEC },
  { id: "count3", line: "count3", offset: -3 * SEC },
  { id: "count2", line: "count2", offset: -2 * SEC },
  { id: "count1", line: "count1", offset: -1 * SEC },
  { id: "start", line: "start", offset: -START_LEAD_MS },
  { id: "minute45", line: "minute45", offset: LAST_STRETCH },
  { id: "end", line: "end", offset: CLASS_END },
];

// ===== Argentina wall clock =====
const tzFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});
let tzCache = { minute: Number.NaN, offset: 0 };

export function tzOffset(epoch) {
  const minute = Math.floor(epoch / MIN);
  if (minute === tzCache.minute) return tzCache.offset;
  const parts = {};
  for (const part of tzFormat.formatToParts(new Date(epoch))) parts[part.type] = part.value;
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  tzCache = { minute, offset: Math.round((asUtc - epoch) / MIN) * MIN };
  return tzCache.offset;
}

export function wallTime(epoch) {
  const date = new Date(epoch + tzOffset(epoch));
  return { h: date.getUTCHours(), m: date.getUTCMinutes(), s: date.getUTCSeconds() };
}

export function hourStartOf(epoch) {
  const offset = tzOffset(epoch);
  return Math.floor((epoch + offset) / HOUR) * HOUR - offset;
}

export function hourStartOfIso(value) {
  const epoch = Date.parse(value);
  return Number.isFinite(epoch) ? hourStartOf(epoch) : Number.NaN;
}

// Epoch of a wall-clock time (ms since local midnight) on the same Argentina day as `reference`.
export function sameDayAt(reference, msIntoDay) {
  const offset = tzOffset(reference);
  return Math.floor((reference + offset) / DAY) * DAY + msIntoDay - offset;
}

export const pad = (n) => String(n).padStart(2, "0");
export const mmss = (seconds) => `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
export function hhmm(epoch) {
  const t = wallTime(epoch);
  return `${pad(t.h)}:${pad(t.m)}`;
}

// ===== Which hours have a class =====
// The portal reports `current` only until :55, so the screen remembers the
// hours it saw with a class to know at :55-:59 that one just ended.
export function createClassMemory(initial = []) {
  const hours = new Set(initial.filter(Number.isFinite));
  return {
    has: (classStart) => hours.has(classStart),
    list: () => [...hours],
    absorb(data, now) {
      for (const slot of [data.current, data.lobby]) {
        const start = slot ? hourStartOfIso(slot.starts_at) : Number.NaN;
        if (Number.isFinite(start)) hours.add(start);
      }
      // Inside its lobby window the portal is authoritative: a class it no longer lists was cancelled.
      const lobbyStart = data.lobby ? hourStartOfIso(data.lobby.starts_at) : Number.NaN;
      for (const start of [...hours]) {
        if (start < now - 3 * HOUR) hours.delete(start);
        else if (start > now - 9 * MIN && start <= now + 14 * MIN && start !== lobbyStart) hours.delete(start);
      }
    },
  };
}

// ===== What the screen shows =====
// On the wall the number counts sessions done: before scanning, the ones already done (never 0;
// a first session stays 1); the scan adds today's.
function unlitNumber(finalNumber, first) {
  return finalNumber === null || first ? finalNumber : Math.max(1, finalNumber - 1);
}

// The athletes of one class slot (the portal's `lobby` or `current`). With presentOnly, only the
// ones who scanned: the quiet row shown from minute 5 to the end of the class (`compact`).
function rosterFrom(slot, classStart, { presentOnly = false } = {}) {
  if (!slot || !Array.isArray(slot.athletes) || slot.athletes.length === 0) return null;
  const seen = new Set();
  let athletes = slot.athletes.map((athlete, index) => {
    let id = String(athlete.id || `athlete-${index}`);
    if (seen.has(id)) id = `${id}-${index}`;
    seen.add(id);
    const first = athlete.first_session === true;
    const lit = Boolean(athlete.checked_in_at);
    const session =
      Number.isSafeInteger(athlete.session_number) && athlete.session_number >= 1 ? athlete.session_number : null;
    // session_number is today's session. A first session is session 1; without session_number
    // (older bridge) the card shows only the name.
    const finalNumber = first ? 1 : session;
    const scannedAt = lit ? Date.parse(athlete.checked_in_at) : Number.NaN;
    return {
      id,
      name: String(athlete.name || ""),
      lit,
      first,
      // The milestone's #04afdd shows when the scan reaches it, not before.
      milestone: athlete.milestone === true && lit,
      number: lit ? finalNumber : unlitNumber(finalNumber, first),
      finalNumber,
      scannedAt: Number.isFinite(scannedAt) ? scannedAt : null,
      ...(athlete.roll_at ? { rollAt: Date.parse(athlete.roll_at) } : {}),
    };
  });
  if (presentOnly) athletes = athletes.filter((a) => a.lit);
  if (athletes.length === 0) return null;
  return {
    classStart,
    coach: typeof slot.coach === "string" && slot.coach.trim() ? slot.coach.trim() : null,
    lit: athletes.filter((a) => a.lit).length,
    total: athletes.length,
    athletes,
    compact: presentOnly,
  };
}

function namesFor(schedule, classStart, now) {
  return rosterFrom(schedule.lobbyFor(classStart, now), classStart);
}

// Without `current.athletes` (an older portal) there is nothing to show after minute 5.
function presentFor(schedule, classStart, now) {
  const current = typeof schedule.currentFor === "function" ? schedule.currentFor(classStart, now) : null;
  return rosterFrom(current, classStart, { presentOnly: true });
}

// schedule: { hasClassAt(classStart), lobbyFor(classStart, now), currentFor(classStart, now) }
export function computeView(now, schedule, options) {
  const { namesFromMinute, namesUntilMinute, finalCountSeconds } = options;
  const hour = hourStartOf(now);
  const next = hour + HOUR;
  const elapsed = Math.floor((now - hour) / SEC);
  const minute = Math.floor(elapsed / 60);
  const classNow = schedule.hasClassAt(hour);
  const classNext = schedule.hasClassAt(next);
  const clock = hhmm(now);
  const view = {
    mode: "idle",
    stage: null,
    clock,
    num: clock,
    inverted: false,
    last: false,
    final: false,
    fill: null,
    names: null,
    nextClassStart: classNext ? next : null,
  };
  const classSeconds = CLASS_END / SEC;

  if (elapsed < classSeconds) {
    if (classNow) {
      const last = elapsed * SEC >= LAST_STRETCH;
      Object.assign(view, {
        mode: "class",
        stage: last ? "last" : "work",
        num: mmss(classSeconds - elapsed),
        last,
        fill: elapsed / classSeconds,
      });
      // Minutes 0-4: everyone booked, big. From minute 5: the ones present, in a quiet row.
      view.names = minute < namesUntilMinute ? namesFor(schedule, hour, now) : presentFor(schedule, hour, now);
    }
    return view;
  }

  const remaining = 3600 - elapsed;
  // From :57 the screen belongs to the class coming in: its lobby, on white until the :00 cut.
  // With a class going out, that needs names to show; otherwise «Sesión completa» stays.
  const lobbyTime = classNext && minute >= namesFromMinute;
  const incoming = lobbyTime ? namesFor(schedule, next, now) : null;
  if (lobbyTime && (incoming || !classNow)) {
    Object.assign(view, { mode: "lobby", stage: "lobby", num: mmss(remaining), inverted: true, names: incoming });
  } else if (classNow) {
    // The class is over: no exercise bar until the next one starts at :00.
    Object.assign(view, { mode: "done", stage: "done", num: mmss(remaining), inverted: true });
  }
  if (view.mode !== "idle" && classNext && remaining <= finalCountSeconds) {
    view.final = true;
    view.num = String(remaining);
  }
  return view;
}

// ===== Voice =====
// The recorded phrases live in public/screen/v2/voice/<key>.mp3, one per key of voice-lines.js.
export const voiceFileUrl = (key) => `/screen/v2/voice/${key}.mp3`;

// The screen speaks only once every file is decoded: a countdown with a missing number would sound
// broken. `missing` goes to the heartbeat.
export function voiceStatus(keys, loaded) {
  const missing = keys.filter((key) => !loaded.has(key));
  return { ready: missing.length === 0, missing };
}

// Web Audio time at which to start a sample so it leaves the speakers at `epoch`. `stamp` is
// AudioContext.getOutputTimestamp(): contextTime is the sample being heard at performanceTime, so
// output latency is included. Right after the context starts the stamp is all zeros for a moment;
// then this returns null and the cue waits for the next tick instead of being placed on a dead clock.
export function outputTimeFor(epoch, stamp, epochAtPerf, rate = 1) {
  if (!stamp || !(stamp.performanceTime > 0) || !(stamp.contextTime > 0)) return null;
  return stamp.contextTime + (epoch - epochAtPerf(stamp.performanceTime)) / SEC / rate;
}

// Cues that should be handed to Web Audio now (within the lookahead, not too late).
export function dueCues(now, schedule, { hasLine, lookaheadMs, lateMs, rate = 1 }) {
  const hour = hourStartOf(now);
  const due = [];
  for (const classStart of [hour, hour + HOUR]) {
    for (const cue of CUES) {
      const at = classStart + cue.offset;
      const dueInRealMs = (at - now) / rate;
      if (dueInRealMs > lookaheadMs || dueInRealMs < -lateMs) continue;
      if (!hasLine(cue.line) || !schedule.hasClassAt(classStart)) continue;
      due.push({ key: `${cue.id}@${at}`, cue, at, classStart });
    }
  }
  return due;
}

// ===== Scan chime =====
// The athletes whose card lights up from one update of the names to the next: a scan on the
// wall, or a late arrival joining the class row. Nothing when the names have just appeared
// (page load, :57), across the minute-5 change, or when the class changes.
export function newScans(before, after) {
  if (!before || !after || before.compact !== after.compact || before.classStart !== after.classStart) return [];
  const litBefore = new Set(before.athletes.filter((a) => a.lit).map((a) => a.id));
  return after.athletes.filter((a) => a.lit && !litBefore.has(a.id)).map((a) => ({ id: a.id, milestone: a.milestone }));
}

// Whether a chime may sound at `at`: never over the voice. False while a phrase plays or when
// one starts within the next clearMs. lineDurationMs(line) is null for a line that will not play.
export function chimeClear(at, schedule, { lineDurationMs, clearMs }) {
  const hour = hourStartOf(at);
  for (const classStart of [hour - HOUR, hour, hour + HOUR]) {
    if (!schedule.hasClassAt(classStart)) continue;
    for (const cue of CUES) {
      const duration = lineDurationMs(cue.line);
      if (duration === null) continue;
      const start = classStart + cue.offset;
      if (at >= start - clearMs && at < start + duration) return false;
    }
  }
  return true;
}

// One chime per athlete, gapMs apart, at most `max`. A chime the voice is in the way of is
// dropped, not moved.
export function planChimes(scans, now, { enabled, gapMs, max, isClear }) {
  if (!enabled) return [];
  return scans
    .slice(0, max)
    .map((scan, index) => ({ ...scan, at: now + index * gapMs }))
    .filter((chime) => isClear(chime.at));
}

// ===== Early scans: one by one when the lobby appears =====
// Whoever scans before :57 sees nothing (the wall shows «Sesión completa»). So when the screen goes
// into the incoming class's lobby on its own, their cards come in unlit and then light up one by
// one, in scan order, with the gestures of a live scan. Only for a screen that was already on
// before :57 (not a page loaded or reloaded with the lobby on), only in the lobby, once per class.
export function lightsUpOnArrival(names, { mode, onSince, namesFromMinute, done }) {
  if (!names || names.compact || mode !== "lobby" || names.classStart === done) return false;
  return Number.isFinite(onSince) && onSince < names.classStart - HOUR + namesFromMinute * MIN;
}

// The ids of the athletes who scanned, the first to scan first; without a scan time, after the
// others, in wall order.
export function scanOrder(athletes) {
  const at = (a) => (a.scannedAt === null ? Infinity : a.scannedAt);
  return athletes
    .map((athlete, index) => ({ athlete, index }))
    .filter(({ athlete }) => athlete.lit)
    .sort((x, y) => at(x.athlete) - at(y.athlete) || x.index - y.index)
    .map(({ athlete }) => athlete.id);
}

// Time between two cards: gapMs, tighter with many, so the sequence lasts about as long as six.
export function lightUpGapMs(count, { gapMs, spanMs, minGapMs }) {
  if (count <= 1) return gapMs;
  return Math.round(Math.min(gapMs, Math.max(minGapMs, spanMs / (count - 1))));
}

// The names as the wall shows them while some cards wait their turn: a held card looks exactly
// like one that has not scanned (number one lower, no milestone colour).
export function holdBack(names, held) {
  if (!names || !held || held.size === 0) return names;
  let lit = names.lit;
  const athletes = names.athletes.map((athlete) => {
    if (!athlete.lit || !held.has(athlete.id)) return athlete;
    lit -= 1;
    return { ...athlete, lit: false, milestone: false, number: unlitNumber(athlete.finalNumber, athlete.first) };
  });
  return { ...names, lit, athletes };
}

// The cards waiting to light. step(now) hands out at most one card per call, gapMs apart. Someone
// who scans while the sequence runs (or within one gap of its end) joins the end of the queue, so
// two cards never light at once and none is lost. Only the first maxSounds of each group get the
// chime, the same cap as several scans at once.
export function createLightUp({ maxSounds }) {
  let classStart = null;
  let queue = [];
  let seen = new Set();
  let nextAt = 0;
  let gapMs = 0;
  const enqueue = (ids) => {
    ids.forEach((id, index) => {
      seen.add(id);
      queue.push({ id, sound: index < maxSounds });
    });
  };
  const cancel = () => {
    queue = [];
    nextAt = 0;
  };
  return {
    start(names, now, { delayMs, gap }) {
      cancel();
      classStart = names.classStart;
      seen = new Set();
      gapMs = gap;
      nextAt = now + delayMs;
      enqueue(scanOrder(names.athletes));
      return queue.length;
    },
    absorb(names, now) {
      if (!queue.length && !(now < nextAt)) return;
      if (!names || names.compact || names.classStart !== classStart) return cancel();
      const lit = new Set(names.athletes.filter((a) => a.lit).map((a) => a.id));
      queue = queue.filter((entry) => lit.has(entry.id));
      enqueue(scanOrder(names.athletes).filter((id) => !seen.has(id)));
    },
    step(now) {
      if (!queue.length || now < nextAt) return null;
      nextAt = now + gapMs;
      return queue.shift();
    },
    held: () => new Set(queue.map((entry) => entry.id)),
    lastClass: () => classStart,
    cancel,
  };
}

// ===== Studio music =====
// Low from «Sesión completa» until `restoreMinute` of the next class, and around every phrase.
// lineDurationMs(line) returns the phrase length, or null when it will not play.
export function musicShouldBeLow(now, schedule, { lineDurationMs, leadMs, tailMs, restoreMinute }) {
  const hour = hourStartOf(now);
  for (const classStart of [hour - HOUR, hour, hour + HOUR]) {
    if (!schedule.hasClassAt(classStart)) continue;
    const holdFrom = classStart + CLASS_END - leadMs;
    const holdUntil = classStart + HOUR + restoreMinute * MIN;
    if (now >= holdFrom && now < holdUntil) return true;
    for (const cue of CUES) {
      const duration = lineDurationMs(cue.line);
      if (duration === null) continue;
      const at = classStart + cue.offset;
      if (now >= at - leadMs && now < at + duration + tailMs) return true;
    }
  }
  return false;
}

// ===== Demo data (?demo=1, ?athletes=1..10) =====
// scan: seconds from the class start (null = never scans). The first six are the default demo:
// two who scan before :57 (Luna at :56:20, Agustina at :56:45: they light up one by one when the
// lobby appears), a live scan with the milestone at :57:10 (Marta), one absent (Belén) and one who
// arrives late, at minute 10 (Tomás).
export const DEMO_ROSTER = [
  { id: "demo-agustina", name: "Agustina", session: 1, firstSession: true, scan: -195 },
  { id: "demo-marta", name: "Marta", session: 100, milestone: true, scan: -170 },
  { id: "demo-luna", name: "Luna", session: 247, scan: -220 },
  { id: "demo-tomas", name: "Tomás", session: 12, scan: 600 },
  { id: "demo-maximiliano", name: "Maximiliano", session: 88, scan: 40 },
  { id: "demo-belen", name: "Belén", session: 31, scan: null },
  { id: "demo-valentina", name: "Valentina", session: 54, scan: -100 },
  { id: "demo-bruno", name: "Bruno", session: 7, scan: 20 },
  { id: "demo-camila", name: "Camila", session: 19, scan: -40 },
  { id: "demo-federico", name: "Federico", session: 140, scan: 360 },
];
export const DEMO_DEFAULT_COUNT = 6;

// Same order the portal sends: first sessions, then by scan time, then not scanned.
export function sortLikePortal(athletes) {
  const rank = (a, index) => [
    a.first_session ? 0 : 1,
    a.checked_in_at ? 0 : 1,
    a.checked_in_at ? Date.parse(a.checked_in_at) : index,
  ];
  return athletes
    .map((athlete, index) => ({ athlete, key: rank(athlete, index) }))
    .sort((x, y) => x.key[0] - y.key[0] || x.key[1] - y.key[1] || x.key[2] - y.key[2])
    .map(({ athlete }) => athlete);
}

export function demoLobby(classStart, now, count = DEMO_DEFAULT_COUNT) {
  const athletes = DEMO_ROSTER.slice(0, count).map((a) => {
    const scannedAt = a.scan === null ? null : classStart + a.scan * SEC;
    return {
      id: a.id,
      name: a.name,
      first_session: Boolean(a.firstSession),
      session_number: a.session,
      milestone: Boolean(a.milestone),
      checked_in_at: scannedAt !== null && now >= scannedAt ? new Date(scannedAt).toISOString() : null,
      ...(scannedAt !== null && now >= scannedAt && now < classStart && now - scannedAt < 5 * SEC
        ? { roll_at: new Date(scannedAt).toISOString() } : {}),
    };
  });
  return {
    starts_at: new Date(classStart).toISOString(),
    ends_at: new Date(classStart + CLASS_END).toISOString(),
    coach: "Joaquín",
    athletes: sortLikePortal(athletes),
  };
}

// ===== Lobby polling =====
// Only the incoming class needs sub-second updates. The ordinary agenda
// refresh and the final spoken countdown keep their old cadence.
export function watchArrivals(lobby, now) {
  const left = Date.parse(lobby?.starts_at) - now;
  return left > 10 * SEC && left <= 185 * SEC && Boolean(lobby?.athletes?.some(a => !a.checked_in_at));
}

export function arrivalFrame(names, now) {
  const held = new Set();
  let nextAt = Infinity;
  for (const a of names?.athletes ?? []) {
    if (a.lit && a.rollAt > now && a.rollAt <= now + 2 * SEC) {
      held.add(a.id);
      nextAt = Math.min(nextAt, a.rollAt);
    }
  }
  return { names: holdBack(names, held), nextAt };
}

// A refresh, delayed batch or multiple simultaneous milestones never take over the clock.
export function featuredArrival(names, scans, now) {
  if (!names || names.compact || names.classStart - now <= 14 * SEC) return null;
  const special = names.athletes.filter(a => {
    return (a.first || a.milestone) && a.lit && a.number && Number.isFinite(a.rollAt) &&
      now >= a.rollAt && now - a.rollAt < 3000 && scans.some(scan => scan.id === a.id);
  });
  return special.length === 1 ? special[0] : null;
}

// Every fastMs from :50 to :10 (lobby and arrivals); during a class every classMs, so a late
// arrival shows up quickly; otherwise every slowMs. It always asks again by :50.
export function lobbyPollDelayMs(now, classInProgress, { fastMs, classMs, slowMs, rate = 1 }) {
  const intoHour = now - hourStartOf(now);
  if (intoHour >= 50 * MIN || intoHour < 10 * MIN) return fastMs;
  const untilFast = Math.max(1000, (50 * MIN - intoHour) / rate);
  return Math.min(untilFast, classInProgress ? classMs : slowMs);
}
