import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CHIME } from "../public/screen/v2/chime.js";
import { VOICE_LINES } from "../public/screen/v2/voice-lines.js";
import {
  CUES,
  arrivalFrame,
  featuredArrival,
  watchArrivals,
  chimeClear,
  computeView,
  createClassMemory,
  createLightUp,
  demoLobby,
  dueCues,
  holdBack,
  hourStartOf,
  lightUpGapMs,
  lightsUpOnArrival,
  lobbyPollDelayMs,
  musicShouldBeLow,
  newScans,
  outputTimeFor,
  planChimes,
  sameDayAt,
  scanOrder,
  voiceFileUrl,
  voiceStatus,
} from "../public/screen/v2/timeline.js";

const v2Dir = fileURLToPath(new URL("../public/screen/v2/", import.meta.url));

const at = (time, day = "2026-11-18") => Date.parse(`${day}T${time.length === 5 ? `${time}:00` : time}-03:00`);
const OPTIONS = { namesFromMinute: 57, namesUntilMinute: 5, finalCountSeconds: 10 };

function scheduleWith(classHours, { lobby = false } = {}) {
  const starts = new Set(classHours.map((time) => at(time)));
  return {
    hasClassAt: (classStart) => starts.has(classStart),
    lobbyFor: (classStart, now) => (lobby && starts.has(classStart) ? demoLobby(classStart, now) : null),
  };
}

const everyHour = { hasClassAt: () => true, lobbyFor: () => null };
const view = (time, schedule) => computeView(at(time), schedule, OPTIONS);

test("short probes only while an incoming group still has arrivals", () => {
  const room = { starts_at: new Date(at("18:00")).toISOString(), athletes: [{ checked_in_at: null }] };
  assert.equal(watchArrivals(null, at("17:58")), false);
  assert.equal(watchArrivals(room, at("17:56")), false);
  assert.equal(watchArrivals(room, at("17:57")), true);
  assert.equal(watchArrivals(room, at("17:59:50")), false);
  room.athletes[0].checked_in_at = room.starts_at;
  assert.equal(watchArrivals(room, at("17:58")), false);
});

test("99 stays unlit until the shared 100 cue, then appears exactly once", () => {
  const cue = at("17:58:02.500");
  const athlete = { id: "m", name: "Martina", session_number: 100, milestone: true,
    roll_at: new Date(cue).toISOString(), checked_in_at: new Date(cue - 1500).toISOString() };
  const schedule = { hasClassAt: () => true, lobbyFor: () => ({ athletes: [athlete] }) };
  const roster = view("17:58:02", schedule).names;
  const before = arrivalFrame(roster, cue - 1);
  assert.equal(before.nextAt, cue);
  assert.equal(before.names.athletes[0].number, 99);
  assert.equal(before.names.lit, 0);
  const after = arrivalFrame(roster, cue).names;
  const scans = newScans(before.names, after);
  assert.equal(featuredArrival(after, scans, cue).number, 100);
  assert.equal(featuredArrival(after, newScans(after, after), cue), null);
  assert.equal(featuredArrival(after, newScans(null, after), cue), null);
  const manual = { ...after, athletes: [{ ...after.athletes[0], rollAt: undefined }] };
  assert.equal(featuredArrival(manual, scans, cue), null);
  assert.equal(featuredArrival(after, scans, cue + 4500), null);
  assert.equal(featuredArrival({ ...after, classStart: cue + 10500 }, scans, cue), null);
  after.athletes[0].milestone = false;
  assert.equal(featuredArrival(after, scans, cue), null);
  after.athletes[0].first = true;
  assert.equal(featuredArrival(after, scans, cue).id, "m");
  after.athletes.push({ ...after.athletes[0], id: "b" });
  assert.equal(featuredArrival(after, [...scans, { id: "b" }], cue), null);
});

test("minutes 0-44 show only the countdown, «Últimos 10 minutos» from :45, the bar fills to :55", () => {
  const schedule = scheduleWith(["20:00", "21:00"], { lobby: true });
  assert.deepEqual(
    ["20:08", "20:30", "20:48"].map((time) => {
      const v = view(time, schedule);
      return [v.mode, v.stage, v.num, v.last, v.inverted];
    }),
    [
      ["class", "work", "47:00", false, false],
      ["class", "work", "25:00", false, false],
      ["class", "last", "07:00", true, false],
    ]
  );
  assert.deepEqual([view("20:44:59", schedule).stage, view("20:45", schedule).stage], ["work", "last"]);
  assert.deepEqual([view("20:00", schedule).fill, view("20:27:30", schedule).fill], [0, 0.5]);
  assert.equal(view("20:54:59", schedule).num, "00:01");
});

test("voice lines: no minute 20, «Quedan diez minutos» at :45, every cue has its line", () => {
  assert.equal(VOICE_LINES.minute20, undefined);
  assert.equal(VOICE_LINES.minute45, "Quedan diez minutos");
  assert.deepEqual(
    CUES.map((cue) => cue.id),
    ["count5", "count4", "count3", "count2", "count1", "start", "minute45", "end"]
  );
  for (const cue of CUES) assert.equal(typeof VOICE_LINES[cue.line], "string", cue.line);
});

test("a recorded mp3 exists for every voice line, and nothing else", () => {
  const keys = Object.keys(VOICE_LINES);
  assert.deepEqual(readdirSync(`${v2Dir}voice`).sort(), keys.map((key) => `${key}.mp3`).sort());
  for (const key of keys) {
    const bytes = readFileSync(`${v2Dir}voice/${key}.mp3`);
    const id3 = bytes.subarray(0, 3).toString("latin1") === "ID3";
    const frameSync = bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
    assert.ok(bytes.length > 4000 && (id3 || frameSync), `${key}.mp3 is an mp3`);
    assert.equal(voiceFileUrl(key), `/screen/v2/voice/${key}.mp3`);
  }
});

test("/screen/v2 plays the recorded files and never asks /screen/tts", () => {
  for (const file of readdirSync(v2Dir).filter((name) => /\.(js|html)$/.test(name))) {
    assert.ok(!readFileSync(`${v2Dir}${file}`, "utf8").includes("/screen/tts"), `${file} mentions /screen/tts`);
  }
  assert.match(readFileSync(`${v2Dir}app.js`, "utf8"), /fetch\(voiceFileUrl\(key\)\)/);
});

test("«start» fires 0.30 s before the hour; the numbers stay one per second", () => {
  assert.deepEqual(Object.fromEntries(CUES.map((cue) => [cue.id, cue.offset])), {
    count5: -5000,
    count4: -4000,
    count3: -3000,
    count2: -2000,
    count1: -1000,
    start: -300,
    minute45: 45 * 60 * 1000,
    end: 55 * 60 * 1000,
  });
  const due = dueCues(at("20:59:59.650"), everyHour, { hasLine: () => true, lookaheadMs: 100, lateMs: 300 });
  assert.deepEqual(
    due.map((cue) => [cue.cue.id, cue.at]),
    [["start", at("21:00") - 300]]
  );
});

test("cues wait for the audio output clock to start before being scheduled", () => {
  // 1 s of sim time per 1000 ms of performance time, sim epoch = performance.now() + 1e12.
  const epochAtPerf = (perf) => perf + 1e12;
  assert.equal(outputTimeFor(1e12 + 5000, { contextTime: 0, performanceTime: 0 }, epochAtPerf), null);
  // Heard at performance 2000 ms is context sample 1.25 s: a sound for sim 5000 ms starts at context 4.25 s.
  assert.equal(outputTimeFor(1e12 + 5000, { contextTime: 1.25, performanceTime: 2000 }, epochAtPerf), 4.25);
});

test("a missing recorded file keeps the whole voice silent and is reported", () => {
  const keys = Object.keys(VOICE_LINES);
  const loaded = new Map(keys.map((key) => [key, { duration: 1 }]));
  assert.deepEqual(voiceStatus(keys, loaded), { ready: true, missing: [] });

  loaded.delete("count3");
  const status = voiceStatus(keys, loaded);
  assert.deepEqual(status, { ready: false, missing: ["count3"] });
  const canSpeak = (line) => status.ready && loaded.has(line);
  assert.deepEqual(dueCues(at("20:59:45"), everyHour, { hasLine: canSpeak, lookaheadMs: 20000, lateMs: 300 }), []);
});

test("«Sesión completa» from :55, then from :57 the white lobby of the class coming in, and the 10 count", () => {
  const schedule = scheduleWith(["20:00", "21:00"], { lobby: true });
  const done = view("20:55", schedule);
  assert.deepEqual([done.mode, done.inverted, done.num, done.fill, done.names], ["done", true, "05:00", null, null]);
  assert.equal(view("20:59:52", schedule).fill, null, "no exercise bar during «Sesión completa» and the lobby, 10 count included");
  assert.notEqual(view("21:00", schedule).fill, null, "the bar is back with the new class");
  assert.deepEqual([view("20:56:59", schedule).mode, view("20:56:59", schedule).names], ["done", null]);

  const lobby = view("20:57", schedule);
  assert.deepEqual(
    [lobby.mode, lobby.stage, lobby.inverted, lobby.fill, lobby.num, lobby.nextClassStart],
    ["lobby", "lobby", true, null, "03:00", at("21:00")]
  );
  assert.equal(lobby.names.total, 6);
  assert.equal(lobby.names.lit, 2, "Luna and Agustina scanned before :57");
  assert.equal(view("20:57:10", schedule).names.lit, 3);
  assert.equal(view("20:59:36", schedule).mode, "lobby");

  assert.deepEqual([view("20:59:45", schedule).final, view("20:59:45", schedule).num], [false, "00:15"]);
  assert.deepEqual([view("20:59:50", schedule).final, view("20:59:50", schedule).num], [true, "10"]);
  assert.equal(view("20:59:59", schedule).num, "1");
});

test(":00 starts the new class and the big names stay until minute 5", () => {
  const schedule = scheduleWith(["20:00", "21:00"], { lobby: true });
  const start = view("21:00", schedule);
  assert.deepEqual([start.mode, start.stage, start.inverted, start.num], ["class", "work", false, "55:00"]);
  assert.deepEqual([start.names.total, start.names.compact], [6, false]);
  assert.equal(view("21:00:39", schedule).names.lit, 3);
  assert.equal(view("21:00:40", schedule).names.lit, 4);
  assert.notEqual(view("21:04:59", schedule).names, null);
  assert.equal(view("21:05", schedule).names, null, "without current.athletes: exactly as before");
});

// A class every hour; the portal's lobby and current both come from the demo roster.
const withCurrent = (currentFor = (classStart, now) => demoLobby(classStart, now)) => ({
  hasClassAt: () => true,
  lobbyFor: (classStart, now) => demoLobby(classStart, now),
  currentFor,
});

test("from minute 5 to :55 the row has only the athletes present, from current.athletes", () => {
  const schedule = withCurrent();
  const big = view("21:04:59", schedule).names;
  assert.deepEqual([big.compact, big.total], [false, 6]);

  const row = view("21:05", schedule);
  assert.deepEqual([row.mode, row.stage, row.names.compact, row.names.coach], ["class", "work", true, "Joaquín"]);
  assert.deepEqual(
    row.names.athletes.map((a) => [a.name, a.lit]),
    [
      ["Agustina", true],
      ["Luna", true],
      ["Marta", true],
      ["Maximiliano", true],
    ],
    "Tomás has not arrived yet and Belén never comes: neither is on the wall"
  );
  const last = view("21:50", schedule);
  assert.deepEqual([last.stage, last.last, last.names.compact], ["last", true, true]);
});

test("a late arrival joins the row when they scan", () => {
  const schedule = withCurrent();
  assert.ok(!view("21:09:59", schedule).names.athletes.some((a) => a.name === "Tomás"));
  const after = view("21:10", schedule).names.athletes;
  assert.deepEqual(after.at(-1), {
    id: "demo-tomas",
    name: "Tomás",
    lit: true,
    first: false,
    milestone: false,
    number: 12,
    finalNumber: 12,
    scannedAt: at("21:10"),
  });
  assert.equal(after.length, 5);
});

test("without current.athletes, or with nobody present, there are no names after minute 5", () => {
  const oldPortal = withCurrent((classStart) => ({ starts_at: new Date(classStart).toISOString(), ends_at: null }));
  assert.notEqual(view("21:04", oldPortal).names, null);
  assert.equal(view("21:05", oldPortal).names, null);
  assert.equal(view("21:30", oldPortal).names, null);

  const nobody = withCurrent((classStart) => ({
    starts_at: new Date(classStart).toISOString(),
    athletes: [{ id: "x", name: "Belén", checked_in_at: null }],
  }));
  assert.equal(view("21:20", nobody).names, null);
});

test("the row ends with the class: «Sesión completa» at :55, the next lobby at :57", () => {
  const schedule = withCurrent();
  assert.equal(view("21:54:59", schedule).names.compact, true);
  const done = view("21:55", schedule);
  assert.deepEqual([done.mode, done.names], ["done", null]);
  const lobby = view("21:57", schedule);
  assert.deepEqual([lobby.mode, lobby.names.compact, lobby.names.classStart], ["lobby", false, at("22:00")]);
});

test("the portal is asked every 15 s during a class, every 5 s from :50 to :10", () => {
  const options = { fastMs: 5000, classMs: 15000, slowMs: 60000 };
  assert.equal(lobbyPollDelayMs(at("20:20"), true, options), 15000);
  assert.equal(lobbyPollDelayMs(at("20:20"), false, options), 60000);
  assert.equal(lobbyPollDelayMs(at("20:49:50"), true, options), 10000, "never later than :50");
  assert.equal(lobbyPollDelayMs(at("20:50"), true, options), 5000);
  assert.equal(lobbyPollDelayMs(at("21:05"), true, options), 5000);
  assert.equal(lobbyPollDelayMs(at("20:30"), true, { ...options, rate: 10 }), 15000);
});

test("first class of the day: the same white lobby from :57, nothing before", () => {
  const schedule = scheduleWith(["21:00"], { lobby: true });
  const before = view("20:55", schedule);
  assert.deepEqual([before.mode, before.nextClassStart], ["idle", at("21:00")]);
  const lobby = view("20:57", schedule);
  assert.deepEqual([lobby.mode, lobby.inverted, lobby.fill, lobby.num, lobby.names.total], ["lobby", true, null, "03:00", 6]);
  assert.deepEqual([view("20:59:50", schedule).final, view("20:59:50", schedule).num], [true, "10"]);
  assert.equal(view("21:00", schedule).mode, "class");

  // Nobody booked yet: still the incoming class's lobby (title and countdown), without names.
  const empty = view("20:58", scheduleWith(["21:00"]));
  assert.deepEqual([empty.mode, empty.inverted, empty.names], ["lobby", true, null]);
});

test("without a class coming in, or without its names, «Sesión completa» stays the five minutes", () => {
  const last = view("20:58", scheduleWith(["20:00"], { lobby: true }));
  assert.deepEqual([last.mode, last.stage, last.names], ["done", "done", null]);

  const nobody = {
    hasClassAt: (classStart) => classStart === at("20:00") || classStart === at("21:00"),
    lobbyFor: (classStart) => ({ starts_at: new Date(classStart).toISOString(), coach: "Joaquín", athletes: [] }),
  };
  const noNames = view("20:58", nobody);
  assert.deepEqual([noNames.mode, noNames.names], ["done", null]);
  assert.deepEqual([view("20:59:50", nobody).final, view("20:59:50", nobody).num], [true, "10"]);
});

test("the line above the names is the coach alone, and missing without one", () => {
  const withCoach = (coach) => ({
    hasClassAt: () => true,
    lobbyFor: (classStart) => ({ starts_at: new Date(classStart).toISOString(), coach, athletes: [{ id: "a", name: "Marta" }] }),
  });
  assert.equal(view("20:58", withCoach(" Joaquín ")).names.coach, "Joaquín");
  assert.equal(view("21:01", withCoach("Joaquín")).names.coach, "Joaquín");
  for (const coach of [null, undefined, "", "   ", 7]) assert.equal(view("20:58", withCoach(coach)).names.coach, null);
});

test("last class of a block counts to the hour without the 10 count", () => {
  const schedule = scheduleWith(["20:00"]);
  const end = view("20:59:50", schedule);
  assert.deepEqual([end.mode, end.final, end.num], ["done", false, "00:10"]);
  assert.equal(view("21:00", schedule).mode, "idle");
});

test("no class and no lobby shows the clock", () => {
  const schedule = scheduleWith([]);
  const idle = view("20:12", schedule);
  assert.deepEqual([idle.mode, idle.num, idle.fill, idle.nextClassStart], ["idle", "20:12", null, null]);
  assert.equal(view("20:57", schedule).mode, "idle");
});

test("without portal data every hour behaves like a class, without names", () => {
  const v = view("20:57", everyHour);
  assert.deepEqual([v.mode, v.inverted, v.names], ["done", true, null]);
  assert.equal(view("20:59:51", everyHour).num, "9");
});

test("voice cues are due only for hours with a class", () => {
  const options = { hasLine: () => true, lookaheadMs: 20000, lateMs: 300 };
  const ids = (time, schedule) => dueCues(at(time), schedule, options).map((cue) => cue.cue.id);

  assert.deepEqual(ids("20:59:40", everyHour), ["count5", "count4", "count3", "count2", "count1", "start"]);
  assert.deepEqual(ids("20:44:41", everyHour), ["minute45"]);
  assert.deepEqual(ids("20:54:50", everyHour), ["end"]);
  assert.deepEqual(ids("20:45:00.200", everyHour), ["minute45"]);
  assert.deepEqual(ids("20:45:01", everyHour), []);
  for (const time of ["20:14:50", "20:19:50", "20:24:50", "20:34:50"]) {
    assert.deepEqual(ids(time, everyHour), [], `no voice before ${time.slice(0, 5)}`);
  }

  assert.deepEqual(ids("20:54:50", scheduleWith(["21:00"])), [], "no «Sesión completa» without a class");
  assert.deepEqual(ids("20:59:45", scheduleWith(["20:00"])), [], "no countdown without an incoming class");
  assert.deepEqual(ids("20:12", scheduleWith([])), []);
  assert.deepEqual(dueCues(at("20:59:40"), everyHour, { ...options, hasLine: (line) => line !== "count3" }).length, 5);
});

test("music goes low for «Sesión completa» until :02 and around each phrase", () => {
  const options = (durationMs) => ({
    lineDurationMs: () => durationMs,
    leadMs: 3500,
    tailMs: 800,
    restoreMinute: 2,
  });
  const low = (time, schedule, durationMs = null) => musicShouldBeLow(at(time), schedule, options(durationMs));

  assert.equal(low("20:54:56", everyHour), false);
  assert.equal(low("20:54:57", everyHour), true);
  assert.equal(low("21:01:59", everyHour), true);
  assert.equal(low("21:02:00", everyHour), false);
  assert.equal(low("20:19:57", everyHour), false, "no voice, no duck");

  assert.equal(low("20:19:57", everyHour, 2000), false, "no phrase at minute 20 any more");
  assert.equal(low("20:44:57", everyHour, 2000), true);
  assert.equal(low("20:45:02.700", everyHour, 2000), true);
  assert.equal(low("20:45:03", everyHour, 2000), false);

  const first = scheduleWith(["21:00"]);
  assert.equal(low("20:55:30", first, 1500), false, "no hold without a class that ends");
  assert.equal(low("20:59:52", first, 1500), true);
  assert.equal(low("21:00:03", first, 1500), false);

  assert.equal(low("20:56", scheduleWith([]), 1500), false, "no class: the volume is never touched");
});

test("class memory keeps the hour that just ended and drops cancelled lobbies", () => {
  const memory = createClassMemory();
  memory.absorb({ current: { starts_at: "2026-11-18T20:00:00-03:00" }, lobby: null }, at("20:30"));
  memory.absorb({ current: null, lobby: { starts_at: "2026-11-18T21:00:00-03:00" } }, at("20:57"));
  assert.ok(memory.has(at("20:00")));
  assert.ok(memory.has(at("21:00")));

  memory.absorb({ current: null, lobby: null }, at("20:58"));
  assert.ok(!memory.has(at("21:00")), "the portal dropped the 21:00 class");
  assert.ok(memory.has(at("20:00")));

  memory.absorb({ current: null, lobby: null }, at("23:30"));
  assert.ok(!memory.has(at("20:00")), "old hours are pruned");
});

test("demo lobby keeps the portal order and shows every card state", () => {
  const lobby = demoLobby(at("21:00"), at("21:00"));
  assert.deepEqual(
    lobby.athletes.map((a) => [a.name, Boolean(a.checked_in_at), a.session_number, a.first_session, a.milestone]),
    [
      ["Agustina", true, 1, true, false],
      ["Luna", true, 247, false, false],
      ["Marta", true, 100, false, true],
      ["Tomás", false, 12, false, false],
      ["Maximiliano", false, 88, false, false],
      ["Belén", false, 31, false, false],
    ]
  );
  assert.equal(demoLobby(at("21:00"), at("21:00"), 8).athletes.length, 8);
  assert.equal(demoLobby(at("21:00"), at("21:00"), 10).athletes.length, 10);
  assert.deepEqual(
    demoLobby(at("21:00"), at("20:57:00"), 2).athletes.map((a) => [a.name, Boolean(a.checked_in_at)]),
    [
      ["Agustina", true],
      ["Marta", false],
    ]
  );
});

test("athlete cards carry the session number, first session and milestone", () => {
  const athletes = [
    { id: "a", name: "Agustina", first_session: true, session_number: 1, checked_in_at: "2026-11-18T20:58:00-03:00" },
    { id: "b", name: "Marta", session_number: 100, milestone: true },
    { id: "c", name: "Luna", session_number: 247 },
    { id: "d", name: "Tomás" },
    { id: "e", name: "Belén", session_number: 0 },
    { id: "f", name: "Bruno", session_number: "12", milestone: "yes" },
    { id: "g", name: "Facundo", session_number: 4.5 },
    { id: "h", name: "Sol", first_session: true },
  ];
  const schedule = {
    hasClassAt: () => true,
    lobbyFor: (classStart) => ({ starts_at: new Date(classStart).toISOString(), coach: "Joaquín", athletes }),
  };
  const cards = view("20:58:30", schedule).names.athletes;
  assert.deepEqual(
    cards.map((c) => [c.name, c.number, c.finalNumber, c.first, c.milestone, c.lit]),
    [
      ["Agustina", 1, 1, true, false, true],
      ["Marta", 99, 100, false, false, false],
      ["Luna", 246, 247, false, false, false],
      ["Tomás", null, null, false, false, false],
      ["Belén", null, null, false, false, false],
      ["Bruno", null, null, false, false, false],
      ["Facundo", null, null, false, false, false],
      ["Sol", 1, 1, true, false, false],
    ]
  );
});

test("the number counts sessions done: the scan adds one, and the milestone shows at the scan", () => {
  const card = (athlete, scanned) => {
    const schedule = {
      hasClassAt: () => true,
      lobbyFor: (classStart) => ({
        starts_at: new Date(classStart).toISOString(),
        athletes: [{ id: "x", name: "Ana", ...athlete, checked_in_at: scanned ? "2026-11-18T20:58:00-03:00" : null }],
      }),
    };
    const c = view("20:58:30", schedule).names.athletes[0];
    return [c.number, c.finalNumber, c.milestone];
  };
  assert.deepEqual([card({ session_number: 12 }, false), card({ session_number: 12 }, true)], [
    [11, 12, false],
    [12, 12, false],
  ]);
  assert.deepEqual([card({ session_number: 100, milestone: true }, false), card({ session_number: 100, milestone: true }, true)], [
    [99, 100, false],
    [100, 100, true],
  ]);
  assert.deepEqual([card({ session_number: 1, first_session: true }, false), card({ first_session: true }, true)], [
    [1, 1, false],
    [1, 1, false],
  ], "a first session never shows 0");
  assert.deepEqual(card({ session_number: 1 }, false), [1, 1, false], "never 0, even with odd data");
  assert.deepEqual([card({}, false), card({ session_number: null }, true)], [
    [null, null, false],
    [null, null, false],
  ]);
});

test("Argentina wall clock helpers", () => {
  assert.equal(hourStartOf(Date.parse("2026-11-18T20:57:12-03:00")), at("20:00"));
  assert.equal(hourStartOf(Date.parse("2026-11-19T02:30:00Z")), at("23:00"));
  assert.equal(sameDayAt(at("10:00"), (20 * 60 + 57) * 60 * 1000), at("20:57"));
  assert.equal(sameDayAt(Date.parse("2026-11-19T02:30:00Z"), 60 * 1000), at("00:01"));
});

// ===== Scan chime =====
test("a chime for each card that lights up: a scan, a milestone, a late arrival into the row", () => {
  const schedule = withCurrent();
  const names = (time) => view(time, schedule).names;
  assert.deepEqual(newScans(names("21:00:39"), names("21:00:41")), [{ id: "demo-maximiliano", milestone: false }]);
  assert.deepEqual(newScans(names("20:57:09"), names("20:57:11")), [{ id: "demo-marta", milestone: true }]);
  assert.deepEqual(newScans(names("21:09:59"), names("21:10:01")), [{ id: "demo-tomas", milestone: false }]);
  assert.deepEqual(newScans(names("21:20"), names("21:20:05")), [], "nothing new, nothing plays");
});

test("no chime when the names just appear, at the minute-5 change or when the class changes", () => {
  const schedule = withCurrent();
  const names = (time) => view(time, schedule).names;
  assert.deepEqual(newScans(null, names("20:58")), [], "page loaded with athletes already scanned");
  assert.deepEqual(newScans(names("21:04:59"), names("21:05")), [], "minute 5: big cards to the row");
  assert.deepEqual(newScans(names("21:54:59"), names("21:57")), [], "the next class's lobby");
});

test("the chime never plays over the voice, and needs running audio", () => {
  const clear = (time, lineDurationMs = () => 1000) =>
    chimeClear(at(time), everyHour, { lineDurationMs, clearMs: 1000 });
  assert.equal(clear("20:59:53"), true);
  assert.equal(clear("20:59:54.200"), false, "«Cinco» starts in under a second");
  assert.equal(clear("20:59:56.500"), false, "a number is playing");
  const startLasts = (line) => (line === "start" ? 3082 : 950);
  assert.equal(clear("21:00:02", startLasts), false, "«Comienza la sesión» is still playing");
  assert.equal(clear("21:00:03", startLasts), true);
  assert.equal(clear("20:44:30"), true);
  assert.equal(clear("20:44:59.500"), false);
  assert.equal(clear("20:59:56.500", () => null), true, "a voice that will not play is not in the way");

  const scans = [{ id: "a", milestone: false }];
  assert.deepEqual(planChimes(scans, 0, { enabled: false, gapMs: 300, max: 3, isClear: () => true }), [], "mute or audio off");
  assert.deepEqual(planChimes(scans, 0, { enabled: true, gapMs: 300, max: 3, isClear: () => false }), [], "dropped, not queued");
});

test("several scans at once: one chime each, 300 ms apart, at most three", () => {
  const scans = ["a", "b", "c", "d", "e"].map((id) => ({ id, milestone: id === "b" }));
  const plan = planChimes(scans, 1000, { enabled: true, gapMs: 300, max: 3, isClear: () => true });
  assert.deepEqual(plan.map((c) => [c.id, c.milestone, c.at]), [
    ["a", false, 1000],
    ["b", true, 1300],
    ["c", false, 1600],
  ]);
  const blocked = planChimes(scans, 1000, { enabled: true, gapMs: 300, max: 3, isClear: (t) => t !== 1300 });
  assert.deepEqual(blocked.map((c) => [c.id, c.at]), [
    ["a", 1000],
    ["c", 1600],
  ]);
});

test("the chime is short and well under the voice", () => {
  assert.ok(CHIME.length >= 0.3 && CHIME.length <= 0.45, "300-450 ms");
  assert.ok(CHIME.accentDelay + CHIME.length <= 0.6, "the milestone version stays short");
  assert.ok(CHIME.level <= 0.25, "peak around -12.5 dBFS, about 12 LU under the voice");
  assert.ok(CHIME.accent > CHIME.note, "the milestone's second note is higher");
});

// ===== Early scans: one by one when the lobby appears =====
const lobbyWith = (athletes) => ({
  hasClassAt: () => true,
  lobbyFor: (classStart) => ({ starts_at: new Date(classStart).toISOString(), coach: "Joaquín", athletes }),
});
const scannedAt = (time) => new Date(at(time)).toISOString();
const ARRIVAL = { mode: "lobby", onSince: at("20:56:50"), namesFromMinute: 57, done: null };

test("early scans: who lights up one by one at :57, and in scan order", () => {
  const demo = view("20:57", withCurrent());
  assert.deepEqual(scanOrder(demo.names.athletes), ["demo-luna", "demo-agustina"], "Luna scanned at :56:20, Agustina at :56:45");
  assert.equal(lightsUpOnArrival(demo.names, { ...ARRIVAL, mode: demo.mode }), true);

  const names = view(
    "20:57",
    lobbyWith([
      { id: "a", name: "Agustina", first_session: true, session_number: 1, checked_in_at: scannedAt("20:56:45") },
      { id: "l", name: "Luna", session_number: 247, checked_in_at: scannedAt("20:56:20") },
      { id: "m", name: "Marta", session_number: 100, milestone: true, checked_in_at: scannedAt("20:55:10") },
      { id: "x", name: "Sol", session_number: 5, checked_in_at: "yes" },
      { id: "b", name: "Belén", session_number: 31, checked_in_at: null },
    ])
  ).names;
  assert.deepEqual(scanOrder(names.athletes), ["m", "l", "a", "x"], "first to scan first; no scan time goes last; Belén waits");

  const held = holdBack(names, new Set(scanOrder(names.athletes)));
  assert.deepEqual(
    held.athletes.map((c) => [c.name, c.lit, c.number, c.milestone]),
    [
      ["Agustina", false, 1, false],
      ["Luna", false, 246, false],
      ["Marta", false, 99, false],
      ["Sol", false, 4, false],
      ["Belén", false, 30, false],
    ],
    "they come in like anyone who has not scanned: one lower, no milestone colour yet, a first session stays 1"
  );
  assert.equal(held.lit, 0);
  assert.equal(holdBack(names, new Set()), names);
  assert.deepEqual(holdBack(names, new Set(["l"])).athletes.map((c) => c.lit), [true, false, true, true, false]);
});

test("early scans: not on a page loaded with the lobby on, not in the class, once per class", () => {
  const schedule = withCurrent();
  const lobby = view("20:57:30", schedule).names;
  assert.equal(lightsUpOnArrival(lobby, ARRIVAL), true, "on since :56:50: the screen went into the lobby on its own");
  assert.equal(lightsUpOnArrival(lobby, { ...ARRIVAL, onSince: at("20:30") }), true, "on since «Sesión completa» or earlier");
  assert.equal(lightsUpOnArrival(lobby, { ...ARRIVAL, onSince: at("20:57:20") }), false, "reloaded with the lobby on");
  assert.equal(lightsUpOnArrival(lobby, { ...ARRIVAL, onSince: at("20:57") }), false, "loaded right at :57");
  assert.equal(lightsUpOnArrival(lobby, { ...ARRIVAL, onSince: Number.NaN }), false);
  assert.equal(lightsUpOnArrival(lobby, { ...ARRIVAL, done: at("21:00") }), false, "the names came back after a blip");
  assert.equal(lightsUpOnArrival(lobby, { ...ARRIVAL, done: at("20:00") }), true, "the last class's sequence does not count");
  assert.equal(lightsUpOnArrival(view("21:02", schedule).names, { ...ARRIVAL, mode: "class" }), false, "the class view");
  assert.equal(lightsUpOnArrival(view("21:07", schedule).names, { ...ARRIVAL, mode: "class" }), false, "the class row");
  assert.equal(lightsUpOnArrival(null, ARRIVAL), false);
});

test("early scans: one card at a time, a gap apart, a chime for the first three only", () => {
  const six = lobbyWith(
    ["20:56:00", "20:56:10", "20:56:20", "20:56:30", "20:56:40", "20:56:50"].map((time, index) => ({
      id: `p${index}`,
      name: `P${index}`,
      session_number: 10 + index,
      checked_in_at: scannedAt(time),
    }))
  );
  const names = view("20:57", six).names;
  const lightUp = createLightUp({ maxSounds: 3 });
  assert.equal(lightUp.start(names, 0, { delayMs: 1200, gap: 550 }), 6);
  assert.equal(lightUp.held().size, 6);
  assert.equal(lightUp.step(1199), null, "the cards are still coming in");

  const released = [];
  for (let t = 1200; t <= 6000; t += 25) {
    const card = lightUp.step(t);
    if (card) released.push([card.id, card.sound, t]);
  }
  assert.deepEqual(released, [
    ["p0", true, 1200],
    ["p1", true, 1750],
    ["p2", true, 2300],
    ["p3", false, 2850],
    ["p4", false, 3400],
    ["p5", false, 3950],
  ]);
  assert.equal(lightUp.held().size, 0);
  assert.ok(released.at(-1)[2] - released[0][2] <= 3000, "six cards in under 3 s");

  // A lagging tab never lights two at once: the next one waits a full gap from the last.
  const late = createLightUp({ maxSounds: 3 });
  late.start(names, 0, { delayMs: 1200, gap: 550 });
  assert.equal(late.step(5000).id, "p0");
  assert.equal(late.step(5000), null);
  assert.equal(late.step(5550).id, "p1");
});

test("early scans: the gap tightens with many so the whole sequence stays short", () => {
  const options = { gapMs: 550, spanMs: 2750, minGapMs: 350 };
  assert.deepEqual([1, 2, 6, 7, 10].map((n) => lightUpGapMs(n, options)), [550, 550, 550, 458, 350]);
});

test("early scans: someone who scans during the sequence joins the end, nobody is lost", () => {
  const athletes = [
    { id: "a", name: "Agustina", first_session: true, session_number: 1, checked_in_at: scannedAt("20:56:45") },
    { id: "l", name: "Luna", session_number: 247, checked_in_at: scannedAt("20:56:20") },
    { id: "m", name: "Marta", session_number: 100, milestone: true, checked_in_at: null },
    { id: "t", name: "Tomás", session_number: 12, checked_in_at: null },
  ];
  const names = (marta, tomas) =>
    view(
      "20:57:02",
      lobbyWith(athletes.map((a) => (a.id === "m" ? { ...a, checked_in_at: marta } : a.id === "t" ? { ...a, checked_in_at: tomas } : a)))
    ).names;

  const lightUp = createLightUp({ maxSounds: 3 });
  lightUp.start(names(null, null), 0, { delayMs: 1200, gap: 550 });
  assert.equal(lightUp.step(1200).id, "l");
  lightUp.absorb(names(scannedAt("20:57:01"), null), 1300);
  assert.deepEqual([...lightUp.held()], ["a", "m"], "Marta scanned during the sequence: after Agustina, not over her");
  const held = holdBack(names(scannedAt("20:57:01"), null), lightUp.held());
  assert.deepEqual(held.athletes.map((c) => [c.name, c.lit, c.number, c.milestone]), [
    ["Agustina", false, 1, false],
    ["Luna", true, 247, false],
    ["Marta", false, 99, false],
    ["Tomás", false, 11, false],
  ]);
  assert.equal(lightUp.step(1750).id, "a");
  const marta = lightUp.step(2300);
  assert.deepEqual([marta.id, marta.sound], ["m", true], "a live scan keeps its chime");

  // Within one gap of the end a new scan still waits its turn; after it, scans light up as always.
  lightUp.absorb(names(scannedAt("20:57:01"), scannedAt("20:57:02")), 2500);
  assert.deepEqual([...lightUp.held()], ["t"]);
  assert.equal(lightUp.step(2600), null);
  assert.equal(lightUp.step(2850).id, "t");
  const after = createLightUp({ maxSounds: 3 });
  after.start(names(null, null), 0, { delayMs: 0, gap: 550 });
  after.step(0);
  after.step(550);
  after.absorb(names(scannedAt("20:57:01"), null), 5000);
  assert.equal(after.held().size, 0, "the sequence is over: Marta lights up at once, like any live scan");
});

test("early scans: the queue lets go at minute 5, on a class change, or without names", () => {
  const start = () => {
    const lightUp = createLightUp({ maxSounds: 3 });
    lightUp.start(view("20:57", withCurrent()).names, 0, { delayMs: 1200, gap: 550 });
    return lightUp;
  };
  for (const [label, names] of [
    ["the class row", view("21:05", withCurrent()).names],
    ["another class", view("21:57", withCurrent()).names],
    ["no names", null],
  ]) {
    const lightUp = start();
    lightUp.absorb(names, 100);
    assert.equal(lightUp.held().size, 0, label);
  }
  const unscanned = start();
  unscanned.absorb(
    view("20:57", lobbyWith([{ id: "demo-luna", name: "Luna", session_number: 247, checked_in_at: scannedAt("20:56:20") }])).names,
    100
  );
  assert.deepEqual([...unscanned.held()], ["demo-luna"], "a card no longer scanned (or no longer booked) leaves the queue");
});

test("demo: two scan before :57 and light up at the lobby; Marta's milestone is still a live scan", () => {
  const schedule = withCurrent();
  assert.equal(view("20:56:50", schedule).mode, "done");
  const lobby = view("20:57", schedule);
  assert.deepEqual(
    lobby.names.athletes.map((a) => [a.name, a.lit]),
    [
      ["Agustina", true],
      ["Luna", true],
      ["Marta", false],
      ["Tomás", false],
      ["Maximiliano", false],
      ["Belén", false],
    ]
  );
  assert.deepEqual(newScans(view("20:57:09", schedule).names, view("20:57:11", schedule).names), [
    { id: "demo-marta", milestone: true },
  ]);
});
