import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACT_TIMEOUT_MS, devicePath, DRIVE_KEYS, LOOK_LADDER, MAX_LOOK_BYTES, DRIVE_PORT, doneBody, FOCUS_COMMAND, focusVerdict, FOREGROUND_PATH, LOGCAT_PATH, SCREENSHOT_PATH, STEP_MS, driveId, driveUrl, EDGE, emuRequest, EXPO_GO, foregroundVerdict, isPng, KEEP_LOG_LINES, linePid, logEventLines, LogKeeper,
  MAX_ACTIONS_A_SECOND, MAX_DONE_BYTES, MAX_DRIVE_BYTES, NOT_IN_FRONT, parseDrive, plain, PROJECT_ACTIVITY, RateWindow, refusal, SseReader, wire, type DriveAction,
} from "../src/present/drive";
import { parsePorts, TOOL_PORTS } from "../src/present/ports";
import { ASK_PORT } from "../src/present/ask";
import { SWIFT_PORT } from "../src/sim/decide";
import { RelayManager } from "../src/relay/manager";
import { readCommand, readMessage } from "../src/sim/emu-rules";
import { DriveSession, MAX_FAILED_ASKS, type SessionDeps } from "../src/present/session";
import type { NextRead } from "../src/present/fetch";

const base = { v: 1, id: "0123456789abcdef", by: "OpenCode" };
const acts: Record<string, Record<string, unknown>> = {
  look: { ...base, act: "look" },
  tap: { ...base, act: "tap", x: 0.5, y: 0.25 },
  swipe: { ...base, act: "swipe", x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.3, ms: 300 },
  type: { ...base, act: "type", text: "hello" },
  key: { ...base, act: "key", key: "enter" },
  logs: { ...base, act: "logs", lines: 100 },
};

// ---- the driving port ------------------------------------------------------------------------------------------------------

test("the driving port is one On-Demand's doors take, beside the others, outside the given ports, and its reads are small", () => {
  assert.equal(DRIVE_PORT, 17359);
  assert.ok(DRIVE_PORT >= 1024 && DRIVE_PORT < TOOL_PORTS.from);
  assert.notEqual(DRIVE_PORT, ASK_PORT);
  assert.notEqual(DRIVE_PORT, SWIFT_PORT);
  assert.equal(MAX_DRIVE_BYTES, 4096);
  assert.equal(MAX_DONE_BYTES, 1_000_000);
  // On-Demand's list keeps it, so that the presence can see a workspace being driven; the presence keeps it out of every offer.
  assert.deepEqual(parsePorts({ ports: [{ network: "tcp", port: DRIVE_PORT }, { network: "tcp", port: 8081 }] }), [8081, DRIVE_PORT]);
});

test("no forward is made of the driving port", async () => {
  const m = new RelayManager({ target: () => { throw new Error("never dialled"); } });
  const r = await m.tryStart("alice", "demo", DRIVE_PORT);
  assert.ok("why" in r && /driven/.test(r.why), JSON.stringify(r));
  assert.deepEqual(m.list(), []);
});

test("an action is read at the driving port's own door, by the forwards' rule", () => {
  assert.equal(driveUrl("Alice", "Demo", "next"), "https://17359--main--demo--alice.ondemand.oerba.dev/next");
  assert.equal(driveUrl("alice", "demo", "done"), "https://17359--main--demo--alice.ondemand.oerba.dev/done");
  for (const [o, n] of [["alice", "a.b"], ["a--b", "demo"], ["alice", "demo.evil.example"], ["alice", ""], ["al ice", "demo"]]) assert.equal(driveUrl(o!, n!, "next"), null);
});

// ---- the shape ---------------------------------------------------------------------------------------------------------------

test("an action of version 1's shape is read, whatever its act", () => {
  assert.deepEqual(parseDrive(acts["look"]!), { act: "look", id: "0123456789abcdef", by: "OpenCode" });
  assert.deepEqual(parseDrive(acts["tap"]!), { act: "tap", id: "0123456789abcdef", by: "OpenCode", x: 0.5, y: 0.25 });
  assert.deepEqual(parseDrive(acts["swipe"]!), { act: "swipe", id: "0123456789abcdef", by: "OpenCode", x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.3, ms: 300 });
  assert.deepEqual(parseDrive(acts["type"]!), { act: "type", id: "0123456789abcdef", by: "OpenCode", text: "hello" });
  assert.deepEqual(parseDrive(acts["key"]!), { act: "key", id: "0123456789abcdef", by: "OpenCode", key: "enter" });
  assert.deepEqual(parseDrive(acts["logs"]!), { act: "logs", id: "0123456789abcdef", by: "OpenCode", lines: 100 });
  for (const key of DRIVE_KEYS) assert.equal(parseDrive({ ...acts["key"]!, key })?.act, "key", key);
  // The ends of every range: 0 is a fraction, 1 is not; ms 50 and 2000; 200 characters; lines 1 and 200.
  assert.ok(parseDrive({ ...acts["tap"]!, x: 0, y: 0.9999 }));
  assert.ok(parseDrive({ ...acts["swipe"]!, ms: 50 }) && parseDrive({ ...acts["swipe"]!, ms: 2000 }));
  assert.ok(parseDrive({ ...acts["type"]!, text: "x".repeat(200) }) && parseDrive({ ...acts["type"]!, text: "é".repeat(200) }) && parseDrive({ ...acts["type"]!, text: "😀".repeat(200) }));
  assert.ok(parseDrive({ ...acts["logs"]!, lines: 1 }) && parseDrive({ ...acts["logs"]!, lines: 200 }));
});

test("an action outside the list is refused: every other act, key, version, id and value is not read", () => {
  assert.equal(parseDrive(null), null);
  const bad: [string, Record<string, unknown>][] = [
    ["an act not in the list", { ...base, act: "install" }],
    ["an act of the list's neighbours", { ...base, act: "home" }],
    ["a prototype's name for an act", { ...base, act: "constructor" }],
    ["no act", { ...base }],
    ["an act that is not a word", { ...base, act: 7 }],
    ["version 2", { ...acts["look"]!, v: 2 }],
    ["version as a word", { ...acts["look"]!, v: "1" }],
    ["no version", (({ v: _v, ...r }) => r)(acts["look"]!)],
    ["an id of capitals", { ...acts["look"]!, id: "0123456789ABCDEF" }],
    ["an id too short", { ...acts["look"]!, id: "0123456789abcde" }],
    ["an id too long", { ...acts["look"]!, id: "0123456789abcdef0" }],
    ["an id with a newline", { ...acts["look"]!, id: "0123456789abcdef\n" }],
    ["an id that is a number", { ...acts["look"]!, id: 1234567890123456 }],
    ["a look with a key more", { ...acts["look"]!, x: 0.5 }],
    ["a tap with a key more", { ...acts["tap"]!, ms: 100 }],
    ["a tap with a key fewer", (({ y: _y, ...r }) => r)(acts["tap"]!)],
    ["a tap's x as a word", { ...acts["tap"]!, x: "0.5" }],
    ["a tap at 1", { ...acts["tap"]!, x: 1 }],
    ["a tap below 0", { ...acts["tap"]!, y: -0.01 }],
    ["a tap at NaN", { ...acts["tap"]!, x: Number.NaN }],
    ["a tap at infinity", { ...acts["tap"]!, y: Number.POSITIVE_INFINITY }],
    ["a swipe too quick", { ...acts["swipe"]!, ms: 49 }],
    ["a swipe too slow", { ...acts["swipe"]!, ms: 2001 }],
    ["a swipe's ms not whole", { ...acts["swipe"]!, ms: 300.5 }],
    ["a swipe's ms as a word", { ...acts["swipe"]!, ms: "300" }],
    ["a swipe ending at 1", { ...acts["swipe"]!, y2: 1 }],
    ["a swipe with no ms", (({ ms: _m, ...r }) => r)(acts["swipe"]!)],
    ["a text of 201 characters", { ...acts["type"]!, text: "x".repeat(201) }],
    ["a text of 201 emoji", { ...acts["type"]!, text: "😀".repeat(201) }],
    ["a text with a newline", { ...acts["type"]!, text: "a\nb" }],
    ["a text with a tab", { ...acts["type"]!, text: "a\tb" }],
    ["a text with NUL", { ...acts["type"]!, text: "a\u0000b" }],
    ["a text with DEL", { ...acts["type"]!, text: "a\u007fb" }],
    ["a text with a C1 control", { ...acts["type"]!, text: "a\u0085b" }],
    ["a text that is a number", { ...acts["type"]!, text: 5 }],
    ["a key not in the list", { ...acts["key"]!, key: "home" }],
    ["power", { ...acts["key"]!, key: "power" }],
    ["recents", { ...acts["key"]!, key: "recents" }],
    ["a key in capitals", { ...acts["key"]!, key: "Enter" }],
    ["a key as a keycode", { ...acts["key"]!, key: 66 }],
    ["logs of 0 lines", { ...acts["logs"]!, lines: 0 }],
    ["logs of 201 lines", { ...acts["logs"]!, lines: 201 }],
    ["logs of 1.5 lines", { ...acts["logs"]!, lines: 1.5 }],
    ["logs with no lines", (({ lines: _l, ...r }) => r)(acts["logs"]!)],
    ["no by", (({ by: _b, ...r }) => r)(acts["look"]!)],
    ["an extra key of any kind", { ...acts["look"]!, extra: 1 }],
    ["a key that is a package name", { ...acts["tap"]!, package: "com.evil" }],
  ];
  for (const [what, b] of bad) assert.equal(parseDrive(b), null, what);
});

test("who drives is a plain name, held to release 4's rule, else An agent", () => {
  assert.equal(parseDrive({ ...acts["look"]!, by: "Claude Code" })?.by, "Claude Code");
  for (const by of ["", "x".repeat(31), "Oerba\nsays", "<b>x</b>", 7, null, "a‮b"]) assert.equal(parseDrive({ ...acts["look"]!, by })?.by, "An agent", String(by));
});

test("an id is recovered from an action not otherwise read, so that it is answered", () => {
  assert.equal(driveId({ ...acts["look"]!, act: "install" }), "0123456789abcdef");
  assert.equal(driveId({ id: "nope" }), null);
  assert.equal(driveId(null), null);
});

// ---- the limits --------------------------------------------------------------------------------------------------------------

test("no more than five actions are done in a second, and only those done are counted", () => {
  assert.equal(MAX_ACTIONS_A_SECOND, 5);
  const w = new RateWindow();
  for (let i = 0; i < 5; i++) assert.equal(w.allow(1000 + i), true, String(i));
  assert.equal(w.allow(1100), false, "the sixth");
  assert.equal(w.allow(1999), false, "still within the first's second");
  assert.equal(w.allow(2000), true, "the first's second has gone by");
  const flood = new RateWindow();
  for (let i = 0; i < 5; i++) flood.allow(0);
  for (let i = 0; i < 100; i++) assert.equal(flood.allow(500), false);
  assert.equal(flood.allow(1000), true, "a flood of refused actions did not keep the window shut");
});

test("no swipe starts in the top or bottom 5% of the screen, and a tap there is the app's own", () => {
  assert.equal(EDGE, 0.05);
  const swipe = (y1: number): DriveAction => parseDrive({ ...acts["swipe"]!, y1 })!;
  assert.ok(refusal(swipe(0)) !== null && refusal(swipe(0.049)) !== null, "the top");
  assert.ok(refusal(swipe(0.95)) !== null && refusal(swipe(0.9999)) !== null, "the bottom");
  assert.equal(refusal(swipe(0.05)), null);
  assert.equal(refusal(swipe(0.5)), null);
  assert.equal(refusal(swipe(0.9499)), null);
  // It is where the swipe starts that counts: one that ends at the edge starts inside the screen.
  assert.equal(refusal(parseDrive({ ...acts["swipe"]!, y1: 0.5, y2: 0.01 })!), null);
  assert.equal(refusal(parseDrive({ ...acts["tap"]!, y: 0.01 })!), null);
});

test("the app is in front only when Expo Go shows a project, and what is in front is told no further", () => {
  const fg = (packageName: unknown, activity: unknown, pid: unknown = 4242): unknown => ({ ok: true, app: { packageName, activity, pid } });
  assert.deepEqual(foregroundVerdict(fg(EXPO_GO, PROJECT_ACTIVITY)), { front: true, pid: 4242 });
  assert.equal(PROJECT_ACTIVITY, "host.exp.exponent.experience.ExperienceActivity");
  for (const activity of ["host.exp.exponent.experience.HomeActivity", "host.exp.exponent.LauncherActivity", "host.exp.exponent.experience.ErrorActivity", "host.exp.exponent.home.auth.AuthActivity", null, 5]) {
    assert.equal(foregroundVerdict(fg(EXPO_GO, activity)).front, false, String(activity));
  }
  // Another app's pid is not Expo Go's: it is not learned.
  assert.deepEqual(foregroundVerdict(fg("com.android.settings", PROJECT_ACTIVITY)), { front: false, pid: null });
  assert.deepEqual(foregroundVerdict(fg("com.android.launcher3", "com.android.launcher3.Launcher")), { front: false, pid: null });
  assert.deepEqual(foregroundVerdict(fg(EXPO_GO, PROJECT_ACTIVITY, "x")), { front: true, pid: null });
  assert.deepEqual(foregroundVerdict(fg(null, null, null)), { front: false, pid: null });
  for (const bad of [null, undefined, "x", 7, {}, { ok: true }, { ok: false, app: { packageName: EXPO_GO, activity: PROJECT_ACTIVITY } }, { ok: true, app: null }]) assert.deepEqual(foregroundVerdict(bad), { front: false, pid: null }, JSON.stringify(bad));
  assert.equal(NOT_IN_FRONT, "the app is not in front");
});

// ---- what is done ------------------------------------------------------------------------------------------------------------

test("each action that does something is a request of serve-emu in its own words, and a key a name or a key code from the list", () => {
  assert.deepEqual(emuRequest(parseDrive(acts["tap"]!)!), { path: "/api/tap", body: { x: 0.5, y: 0.25 } });
  assert.deepEqual(emuRequest(parseDrive(acts["swipe"]!)!), { path: "/api/swipe", body: { x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.3, durationMs: 300 } });
  assert.deepEqual(emuRequest(parseDrive(acts["type"]!)!), { path: "/api/text", body: { text: "hello" } });
  assert.deepEqual(emuRequest(parseDrive({ ...acts["key"]!, key: "back" })!), { path: "/api/key", body: { key: "back" } });
  const codes: Record<string, number> = { enter: 66, delete: 67, tab: 61, escape: 111, up: 19, down: 20, left: 21, right: 22 };
  for (const [key, keycode] of Object.entries(codes)) assert.deepEqual(emuRequest(parseDrive({ ...acts["key"]!, key })!), { path: "/api/key", body: { keycode } }, key);
  assert.equal(DRIVE_KEYS.length, 9);
  assert.equal(emuRequest(parseDrive(acts["look"]!)!), null);
  assert.equal(emuRequest(parseDrive(acts["logs"]!)!), null);
});

test("an answer is version 1, the action's id and whether it was done, its words cut and plain, and at most a megabyte", () => {
  assert.deepEqual(JSON.parse(doneBody("0123456789abcdef", { ok: true, why: "" })), { v: 1, id: "0123456789abcdef", ok: true, why: "" });
  assert.deepEqual(JSON.parse(doneBody("0123456789abcdef", { ok: false, why: "the app is not in front" })), { v: 1, id: "0123456789abcdef", ok: false, why: "the app is not in front" });
  const long = JSON.parse(doneBody("0123456789abcdef", { ok: false, why: "w\n".repeat(300) }));
  assert.equal(long.why.length, 200);
  assert.ok(!/[\x00-\x1f]/.test(long.why));
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3]);
  const look = JSON.parse(doneBody("0123456789abcdef", { ok: true, why: "", image: { jpeg, width: 540, height: 1200 } }));
  assert.deepEqual(look, { v: 1, id: "0123456789abcdef", ok: true, why: "", image: Buffer.from(jpeg).toString("base64"), width: 540, height: 1200 });
  const lines = Array.from({ length: 300 }, (_, i) => `line ${i}\u0000${"x".repeat(400)}`);
  const logs = JSON.parse(doneBody("0123456789abcdef", { ok: true, why: "", lines }));
  assert.equal(logs.lines.length, 200);
  assert.ok(logs.lines.every((l: string) => l.length <= 300 && !/[\x00-\x1f]/.test(l)));
  assert.equal(logs.lines[0].slice(0, 7), "line 0 ");
  // A failed action carries no picture and no lines, whatever it was given.
  const failed = JSON.parse(doneBody("0123456789abcdef", { ok: false, why: "no", image: { jpeg, width: 1, height: 1 }, lines: ["x"] }));
  assert.deepEqual(Object.keys(failed), ["v", "id", "ok", "why"]);
  // One too large for the workspace's door is not sent: it says so instead.
  const big = doneBody("0123456789abcdef", { ok: true, why: "", image: { jpeg: new Uint8Array(800_000), width: 540, height: 1200 } });
  assert.ok(Buffer.byteLength(big) <= MAX_DONE_BYTES);
  assert.deepEqual(JSON.parse(big), { v: 1, id: "0123456789abcdef", ok: false, why: "the answer was too large to send" });
});

// ---- the app's logs ----------------------------------------------------------------------------------------------------------

const threadtime = (pid: number, text: string): string => `12-13 14:46:01.123  ${pid}  ${pid + 1} I ReactNativeJS: ${text}`;

test("a logcat line's process is read as serve-emu reads it", () => {
  assert.equal(linePid(threadtime(1234, "hi")), 1234);
  assert.equal(linePid("--------- beginning of main"), null);
  assert.equal(linePid(""), null);
  assert.equal(linePid("12-13 14:46:01.123 abc 5 I T: x"), null);
});

test("only lines whose process is the app's own are kept, though serve-emu's package filter passes any line that names the package", () => {
  const k = new LogKeeper();
  k.learn(100);
  k.add(threadtime(100, "mine"));
  k.add(threadtime(200, "another process naming host.exp.exponent in its text"));
  k.add(threadtime(100, "mine too"));
  k.add("not a threadtime line at all");
  assert.deepEqual(k.last(10), [threadtime(100, "mine"), threadtime(100, "mine too")]);
  assert.deepEqual(k.last(1), [threadtime(100, "mine too")]);
});

test("lines that came before the app's process was known are kept once it is, and only if it is", () => {
  const k = new LogKeeper();
  k.add(threadtime(100, "early"));
  k.add(threadtime(300, "other early"));
  assert.deepEqual(k.last(10), []);
  k.learn(100);
  k.add(threadtime(100, "late"));
  assert.deepEqual(k.last(10), [threadtime(100, "early"), threadtime(100, "late")]);
  assert.ok(!k.last(10).some((l) => l.includes("other")));
});

test("a session holds the last 500 lines, and an answer at most 200 of them", () => {
  const k = new LogKeeper();
  k.learn(7);
  for (let i = 0; i < 700; i++) k.add(threadtime(7, `n${i}`));
  assert.equal(KEEP_LOG_LINES, 500);
  assert.equal(k.last(200).length, 200);
  assert.equal(k.last(1000).length, 200, "never more than an answer holds");
  assert.ok(k.last(200).at(-1)!.endsWith("n699") && k.last(200)[0]!.endsWith("n500"));
  // The waiting lines are held to 500 too.
  const w = new LogKeeper();
  for (let i = 0; i < 700; i++) w.add(threadtime(9, `p${i}`));
  w.learn(9);
  assert.equal(w.last(200).length, 200);
  assert.ok(w.last(1).at(0)!.endsWith("p699"));
  // A workspace cannot widen what is the app's by restarting it: at most eight process ids are known at once.
  const r = new LogKeeper();
  for (let p = 1; p <= 9; p++) r.learn(p);
  r.add(threadtime(1, "the first, let go"));
  r.add(threadtime(9, "the ninth"));
  assert.deepEqual(r.last(5), [threadtime(9, "the ninth")]);
});

test("serve-emu's logcat stream is read as server-sent events, whole ones only", () => {
  const sse = new SseReader();
  assert.deepEqual(sse.push('event: ready\ndata: {"serial":"emulator-5554"}\n'), []);
  assert.deepEqual(sse.push('\nevent: logs\ndata: {"lines":[{"line":"a","at":"t"},{"line":"b","at":"t"}]}\n\n'), [{ event: "ready", data: '{"serial":"emulator-5554"}' }, { event: "logs", data: '{"lines":[{"line":"a","at":"t"},{"line":"b","at":"t"}]}' }]);
  assert.deepEqual(logEventLines('{"lines":[{"line":"a","at":"t"},{"line":"b"},{"x":1},7]}'), ["a", "b"]);
  for (const bad of ["not json", "7", "{}", '{"lines":5}', "null"]) assert.deepEqual(logEventLines(bad), [], bad);
});

test("a screenshot is a PNG or it is not passed on", () => {
  const png = new Uint8Array(40);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(isPng(png), true);
  assert.equal(isPng(new Uint8Array(40)), false);
  assert.equal(isPng(png.slice(0, 10)), false);
  assert.equal(isPng("x"), false);
  assert.equal(isPng(null), false);
  assert.equal(plain("a\u0000b\nc", 10), "a b c");
});

// ---- what passes between the app and its helper ------------------------------------------------------------------------------

test("the helper is given only commands of its shape", () => {
  const act = parseDrive(acts["tap"]!)!;
  assert.deepEqual(readCommand({ type: "act", n: 3, action: wire(act) }), { type: "act", n: 3, action: act });
  assert.deepEqual(readCommand({ type: "stop" }), { type: "stop" });
  assert.deepEqual(readCommand({ type: "watch", on: true }), { type: "watch", on: true });
  assert.deepEqual(readCommand({ type: "act", n: 1, action: acts["look"] }), { type: "act", n: 1, action: parseDrive(acts["look"]!) }, "an action as the workspace said it is held to its shape again");
  const bad: unknown[] = [
    null, "stop", 7, {}, { type: "go" }, { type: "stop", extra: 1 }, { type: "watch" }, { type: "watch", on: "yes" }, { type: "watch", on: true, extra: 1 },
    { type: "act", action: wire(act) }, { type: "act", n: 0, action: wire(act) }, { type: "act", n: 1.5, action: wire(act) }, { type: "act", n: "1", action: wire(act) }, { type: "act", n: 3_000_000_000, action: wire(act) },
    { type: "act", n: 1, action: act }, // not in the wire shape: no version
    { type: "act", n: 1 }, { type: "act", n: 1, action: null }, { type: "act", n: 1, action: "tap" }, { type: "act", n: 1, action: wire(act), extra: 1 },
    { type: "act", n: 1, action: { ...acts["tap"], x: 1 } }, { type: "act", n: 1, action: { ...acts["key"], key: "power" } }, { type: "act", n: 1, action: { ...acts["look"], v: 2 } },
    { type: "act", n: 1, action: { ...acts["look"], act: "install" } }, { type: "act", n: 1, action: { ...acts["look"], package: "x" } },
  ];
  for (const b of bad) assert.equal(readCommand(b), null, JSON.stringify(b));
});

test("the app reads from the helper only how an action came out, in its shape", () => {
  const png = new Uint8Array(40);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.deepEqual(readMessage({ type: "acted", n: 2, ok: true, why: "" }), { type: "acted", n: 2, ok: true, why: "" });
  assert.deepEqual(readMessage({ type: "acted", n: 2, ok: false, why: "the app is\nnot in front" }), { type: "acted", n: 2, ok: false, why: "the app is not in front" });
  assert.deepEqual(readMessage({ type: "acted", n: 2, ok: true, why: "", png }), { type: "acted", n: 2, ok: true, why: "", png });
  assert.deepEqual(readMessage({ type: "acted", n: 2, ok: true, why: "", lines: ["a", "b\u0000"] }), { type: "acted", n: 2, ok: true, why: "", lines: ["a", "b "] });
  const bad: unknown[] = [
    { type: "acted" }, { type: "acted", n: 2, ok: true }, { type: "acted", n: 2, why: "" }, { type: "acted", ok: true, why: "" },
    { type: "acted", n: 0, ok: true, why: "" }, { type: "acted", n: 1.5, ok: true, why: "" }, { type: "acted", n: 2, ok: "yes", why: "" }, { type: "acted", n: 2, ok: true, why: 5 },
    { type: "acted", n: 2, ok: true, why: "", extra: 1 }, { type: "acted", n: 2, ok: true, why: "", png: new Uint8Array(40) }, { type: "acted", n: 2, ok: true, why: "", png: "iVBOR" },
    { type: "acted", n: 2, ok: true, why: "", lines: "a" }, { type: "acted", n: 2, ok: true, why: "", lines: [1] }, { type: "acted", n: 2, ok: true, why: "", lines: Array(201).fill("a") },
  ];
  for (const b of bad) assert.equal(readMessage(b), null, JSON.stringify(b));
  // What the helper told before is read as it was.
  assert.deepEqual(readMessage({ type: "refused", what: "GET /x" }), { type: "refused", what: "GET /x" });
  assert.deepEqual(readMessage({ type: "failed", why: "it broke" }), { type: "failed", why: "it broke" });
});

// ---- a session, against stand-ins --------------------------------------------------------------------------------------------

/** A session whose workspace says the actions it is given, one after another, then nothing; whose helper does what a stand-in does. */
function rig(script: (Record<string, unknown> | "none" | "fail")[], opts: { showing?: () => boolean; act?: SessionDeps["act"]; now?: () => number; idleMs?: number; answered?: Map<string, string> } = {}) {
  const log: string[] = [];
  const done: Record<string, unknown>[] = [];
  const ended: string[] = [];
  let driving: string | null = "unset";
  let watching = false;
  let asks = 0;
  const left = [...script];
  const session = new DriveSession({
    owner: "alice", name: "demo",
    io: {
      next: (_o, _n, signal) => new Promise<NextRead>((resolve) => {
        asks++;
        const s = left.shift();
        if (s === undefined) { signal.addEventListener("abort", () => resolve({ kind: "failed" })); return; }   // holds, as the workspace does, until given up
        resolve(s === "none" ? { kind: "none" } : s === "fail" ? { kind: "failed" } : { kind: "body", body: s });
      }),
      done: async (_o, _n, body) => { done.push(JSON.parse(body) as Record<string, unknown>); return true; },
    },
    showing: opts.showing ?? (() => true),
    act: opts.act ?? (async (a) => { log.push(a.act); return a.act === "look" ? { n: 1, ok: true, why: "", png: new Uint8Array(30) } : a.act === "logs" ? { n: 1, ok: true, why: "", lines: ["x"] } : { n: 1, ok: true, why: "" }; }),
    scale: () => ({ jpeg: new Uint8Array([0xff, 0xd8, 0xff]), width: 540, height: 1200 }),
    driving: (by) => { driving = by; },
    watch: (on) => { watching = on; },
    ended: (why, stopped) => { ended.push(`${why}|${stopped}`); },
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.answered ? { answered: opts.answered } : {}),
    timings: { showingMs: 20, idleMs: opts.idleMs ?? 1, failMs: 1 },
  });
  return { session, log, done, ended, get driving() { return driving; }, get watching() { return watching; }, get asks() { return asks; } };
}
const until = async (what: string, f: () => boolean, ms = 2000): Promise<void> => {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 5)); }
};

test("a session carries out what is asked, one after another, answers each, and says who drives from the first", async () => {
  const r = rig([acts["tap"]!, "none", { ...acts["look"]!, id: "aaaaaaaaaaaaaaaa" }, { ...acts["logs"]!, id: "bbbbbbbbbbbbbbbb" }]);
  assert.equal(r.watching, true, "the app's logs are kept from the start");
  assert.equal(r.driving, "unset", "no one is said to drive before the first action");
  await until("three answers", () => r.done.length === 3);
  assert.equal(r.driving, "OpenCode");
  assert.deepEqual(r.log, ["tap", "look", "logs"]);
  assert.deepEqual(r.done[0], { v: 1, id: "0123456789abcdef", ok: true, why: "" });
  assert.equal(r.done[1]!["width"], 540);
  assert.equal(r.done[1]!["height"], 1200);
  assert.equal(typeof r.done[1]!["image"], "string");
  assert.deepEqual(r.done[2]!["lines"], ["x"]);
  r.session.stop();
  await r.session.finished;
});

test("an action not of the shape is answered not done, with nothing done", async () => {
  const r = rig([{ ...acts["tap"]!, x: 1 }, { ...acts["key"]!, id: "aaaaaaaaaaaaaaaa", key: "power" }, { id: "not an id", act: "tap" }, { ...acts["look"]!, id: "bbbbbbbbbbbbbbbb", v: 2 }]);
  await until("three answers", () => r.done.length === 3);
  assert.deepEqual(r.log, []);
  assert.deepEqual(r.done.map((d) => [d["id"], d["ok"]]), [["0123456789abcdef", false], ["aaaaaaaaaaaaaaaa", false], ["bbbbbbbbbbbbbbbb", false]]);
  assert.equal(r.driving, "unset", "an action not read does not make anyone the driver");
  r.session.stop();
  await r.session.finished;
});

test("a sixth action in a second is refused, and a swipe from an edge is, with nothing done", async () => {
  let t = 10_000;
  const many = Array.from({ length: 7 }, (_, i) => ({ ...acts["tap"]!, id: i.toString(16).padStart(16, "0") }));
  const r = rig(many, { now: () => t });
  await until("seven answers", () => r.done.length === 7);
  assert.deepEqual(r.done.map((d) => d["ok"]), [true, true, true, true, true, false, false]);
  assert.match(String(r.done[5]!["why"]), /five a second/);
  assert.equal(r.log.length, 5);
  r.session.stop();
  await r.session.finished;
  const edge = rig([{ ...acts["swipe"]!, y1: 0.01 }, { ...acts["swipe"]!, id: "aaaaaaaaaaaaaaaa", y1: 0.99 }]);
  await until("two answers", () => edge.done.length === 2);
  assert.deepEqual(edge.done.map((d) => d["ok"]), [false, false]);
  assert.match(String(edge.done[0]!["why"]), /top or bottom/);
  assert.equal(edge.log.length, 0);
  edge.session.stop();
  await edge.session.finished;
});

test("what the helper could not do is answered not done, with its words, and an answer that never came says so", async () => {
  let n = 0;
  const r = rig([acts["tap"]!, { ...acts["tap"]!, id: "aaaaaaaaaaaaaaaa" }], { act: async () => (++n === 1 ? { n: 1, ok: false, why: "the app is not in front" } : null) });
  await until("two answers", () => r.done.length === 2);
  assert.deepEqual([r.done[0]!["ok"], r.done[0]!["why"]], [false, "the app is not in front"]);
  assert.equal(r.done[1]!["ok"], false);
  assert.match(String(r.done[1]!["why"]), /did not answer/);
  r.session.stop();
  await r.session.finished;
});

test("Stop answers the waiting action, ends the session, and leaves nothing held", async () => {
  let release: () => void = () => undefined;
  const r = rig([acts["tap"]!], { act: (_a, signal) => new Promise((resolve) => { release = () => resolve({ n: 1, ok: true, why: "" }); signal.addEventListener("abort", () => resolve(null)); }) });
  await until("the action to be waiting", () => r.driving === "OpenCode");
  r.session.stop();
  await r.session.finished;
  assert.deepEqual(r.done, [{ v: 1, id: "0123456789abcdef", ok: false, why: "the person pressed Stop" }]);
  assert.deepEqual(r.ended, ["the person pressed Stop|true"]);
  assert.equal(r.driving, null, "the bar is cleared");
  assert.equal(r.watching, false, "the logs are let go");
  // The helper's late answer is not sent.
  release();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(r.done.length, 1);
  const asks = r.asks;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(r.asks, asks, "no more is asked");
  r.session.stop();
  assert.equal(r.ended.length, 1, "it ends once");
});

test("three asks in a row that fail end the session; one that is answered between does not", async () => {
  assert.equal(MAX_FAILED_ASKS, 3);
  const two = rig(["fail", "fail", "none", "fail", "fail", acts["tap"]!]);
  await until("the tap answered", () => two.done.length === 1);
  assert.deepEqual(two.ended, []);
  two.session.stop();
  await two.session.finished;
  const three = rig(["fail", "fail", "fail", acts["tap"]!]);
  await three.session.finished;
  assert.deepEqual(three.ended, ["three asks in a row failed|false"]);
  assert.equal(three.log.length, 0, "it asks no more");
  assert.equal(three.driving, null);
  assert.equal(three.watching, false);
});

test("a session ends when the panel stops showing the app, answering what waits, and when it is told the port has gone", async () => {
  let shown = true;
  let release: () => void = () => undefined;
  const r = rig([acts["tap"]!], { showing: () => shown, act: (_a, signal) => new Promise((resolve) => { release = () => resolve({ n: 1, ok: true, why: "" }); signal.addEventListener("abort", () => resolve(null)); }) });
  await until("the action to be waiting", () => r.driving === "OpenCode");
  shown = false;
  await r.session.finished;
  assert.deepEqual(r.ended, ["the panel no longer shows that app|false"]);
  assert.equal(r.done.length, 1);
  assert.equal(r.done[0]!["ok"], false);
  assert.match(String(r.done[0]!["why"]), /stopped driving/);
  assert.equal(r.driving, null);
  assert.equal(r.watching, false);
  release();
  const gone = rig([]);
  await until("it to ask", () => gone.asks > 0);
  gone.session.end("its driving port is no longer listening");
  await gone.session.finished;
  assert.deepEqual(gone.ended, ["its driving port is no longer listening|false"]);
  assert.equal(gone.watching, false);
});

// ---- the panel's own emulator, and the window with the focus -----------------------------------------------------------------

test("every request the helper makes of serve-emu names the panel's own emulator, so that none falls to another device", () => {
  const paths = [FOREGROUND_PATH, SCREENSHOT_PATH, LOGCAT_PATH];
  for (const k of ["tap", "swipe", "type", "key"]) paths.push(emuRequest(parseDrive(acts[k]!)!)!.path);
  assert.equal(paths.length, 7, "foreground, screenshot, logcat, tap, swipe, text, key");
  for (const p of paths) {
    const url = new URL(devicePath(p, "emulator-5554"), "http://front.invalid");
    assert.deepEqual(url.searchParams.getAll("device"), ["emulator-5554"], p);
  }
  assert.equal(devicePath("/api/tap", "emulator-5554"), "/api/tap?device=emulator-5554");
  assert.equal(devicePath("/api/logcat?package=host.exp.exponent", "emulator-5554"), "/api/logcat?package=host.exp.exponent&device=emulator-5554");
});

test("an action is done only with the default display's focused window a project of Expo Go, and anything else, unreadable included, refuses", () => {
  const line = (w: string): string => `  mCurrentFocus=Window{1a2b3c u0 ${w}}\n`;
  const project = `host.exp.exponent/${PROJECT_ACTIVITY}`;
  assert.equal(FOCUS_COMMAND, "dumpsys window | grep -E 'Display: mDisplayId=|mCurrentFocus='");
  assert.equal(focusVerdict(line(project)), true, "a line before any Display line is the default display's");
  assert.equal(focusVerdict(line("host.exp.exponent/.experience.ExperienceActivity")), true);
  assert.equal(focusVerdict(`Display: mDisplayId=0\n${line(project)}`), true);
  for (const w of ["NotificationShade", "StatusBar", "VolumePanel", "host.exp.exponent/host.exp.exponent.experience.HomeActivity", "com.other/host.exp.exponent.experience.ExperienceActivity", "host.exp.exponentx/host.exp.exponent.experience.ExperienceActivity", "Application Not Responding: host.exp.exponent"]) assert.equal(focusVerdict(`Display: mDisplayId=0\n${line(w)}`), false, w);
  assert.equal(focusVerdict("Display: mDisplayId=0\n  mCurrentFocus=null\n"), false);
  assert.equal(focusVerdict(""), false);
  assert.equal(focusVerdict("error: device offline"), false);
  assert.equal(focusVerdict("Display: mDisplayId=0\n"), false, "no focus line for display 0");
  // Another display's focus is not read: a null there does not refuse for ever, and the project there does not pass.
  assert.equal(focusVerdict(`Display: mDisplayId=0\n${line(project)}Display: mDisplayId=2\n  mCurrentFocus=null\n`), true);
  assert.equal(focusVerdict(`Display: mDisplayId=0\n${line("NotificationShade")}Display: mDisplayId=2\n${line(project)}`), false);
  assert.equal(focusVerdict(`Display: mDisplayId=1\n${line(project)}`), false, "display 1's is not display 0's");
  assert.equal(focusVerdict(`Display: mDisplayId=0\n${line(project)}${line("NotificationShade")}`), false, "every line of display 0 must be the project's");
  const t = STEP_MS.dispatchBy + STEP_MS.dispatch + STEP_MS.settle;
  assert.ok(t < ACT_TIMEOUT_MS && ACT_TIMEOUT_MS <= 24_000, "an action the app has given up on is never done late, and the app waits well under the workspace's 30 s");
  assert.ok(STEP_MS.foreground >= 8000 && STEP_MS.foreground + STEP_MS.settle + STEP_MS.focus <= STEP_MS.dispatchBy);
});

test("a look over the limit is encoded again, lower and then narrower, and the ladder only goes down", () => {
  assert.ok(MAX_LOOK_BYTES <= 400_000);
  assert.deepEqual(LOOK_LADDER[0], [540, 70]);
  for (let i = 1; i < LOOK_LADDER.length; i++) {
    const [w0, q0] = LOOK_LADDER[i - 1]!;
    const [w1, q1] = LOOK_LADDER[i]!;
    assert.ok(w1 <= w0 && (w1 < w0 || q1 < q0), String(i));
  }
});

test("an action served again is answered again with the same body and not done twice, and a refused one waits before the next ask", async () => {
  const same = { ...acts["tap"]! };
  const r = rig([same, same, { ...acts["tap"]!, x: 1, id: "aaaaaaaaaaaaaaaa" }, same]);
  await until("four answers", () => r.done.length === 4);
  assert.deepEqual(r.log, ["tap"], "done once");
  assert.deepEqual(r.done[1], r.done[0]);
  assert.deepEqual(r.done[3], r.done[0]);
  assert.equal(r.done[2]!["ok"], false);
  r.session.stop();
  await r.session.finished;
  // Idle pause after a refusal: with a pause of 80 ms, five refused actions do not come back in the time two would.
  const slow = rig(Array.from({ length: 5 }, (_, i) => ({ ...acts["tap"]!, x: 1, id: i.toString(16).padStart(16, "0") })), { idleMs: 80 });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(slow.done.length <= 3, String(slow.done.length));
  slow.session.stop();
  await slow.session.finished;
  // The answered ids outlive a session, kept by the presence: one asked before a Stop is not done by the next session.
  const kept = new Map<string, string>();
  const first = rig([acts["tap"]!], { answered: kept });
  await until("the first answer", () => first.done.length === 1);
  first.session.stop();
  await first.session.finished;
  const next = rig([acts["tap"]!], { answered: kept });
  await until("the answer again", () => next.done.length === 1);
  assert.deepEqual(next.log, [], "the next session did not do it");
  assert.deepEqual(next.done[0], first.done[0]);
  next.session.stop();
  await next.session.finished;
});
