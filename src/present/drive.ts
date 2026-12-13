/* A workspace's agent driving its app on the Android emulator (0.14.0; release 5 of the dev panel). OpenCode, or any agent in a workspace,
   has six tools there (look, tap, swipe, type, a key, the app's logs); the first use holds the driving port inside the workspace, and
   this app, seeing that port among the ports of the workspace whose app its dev panel shows on an Android emulator, asks it for the next
   action as the person, carries it out through the panel's own helper, and answers it there. So the app dials the workspace, as its
   forwards and release 4's request do, and the workspace never reaches into the Mac, nor holds the emulator's key (the lab's plan,
   "Release 5's drive, version 1", which the workspace's side is built to as well).

   Pure: the shape of what is read, held exactly; the limits (five actions a second, no swipe from the screen's edges, the app in
   front); and the addresses and bodies of what is sent. Nothing here fetches, opens or runs anything (src/present/session.ts asks,
   src/sim/emu-front.ts does), so a test can read every decision. This file is also bundled into the Android helper, which holds the
   commands it is given to the same shape and does the same checks again: so it imports nothing that needs Electron. */

import { upstreamName } from "../relay/rules";
import { byName } from "./ask";

/** The driving port: four or five digits as On-Demand's doors need, below Linux's range of given ports, beside the asking port's 17357
    and Swift's 17358, and one number both sides hold. Never offered as a forward, and refused by one (src/relay/manager.ts). */
export const DRIVE_PORT = 17359;

/** The most bytes of an action read: the workspace's side serves well under it. */
export const MAX_DRIVE_BYTES = 4096;

/** The most bytes of an answer sent: the workspace's side refuses more with a 413. */
export const MAX_DONE_BYTES = 1_000_000;

/** Expo Go, the one app driven: the workspace's app runs inside it (the panel opens it there, src/sim/android-run.ts). */
export const EXPO_GO = "host.exp.exponent";

/** The activity of Expo Go that shows a project: ExperienceActivity, in expo/expo's template-files/android/AndroidManifest.xml. Its home
    is HomeActivity, its trampoline LauncherActivity and its own load-error screen ErrorActivity, none of which is a project. serve-emu's
    /api/foreground names an activity in full (`host.exp.exponent/.experience.ExperienceActivity` is read as this). Taken from Expo's
    source, not yet seen on a running emulator: it is confirmed in the owner's live try. */
export const PROJECT_ACTIVITY = "host.exp.exponent.experience.ExperienceActivity";

/** What a refusal for the app not being in front says, and no more: nothing of what is in front is told to the workspace. */
export const NOT_IN_FRONT = "the app is not in front";

/** The keys an agent may press, and the Android key code each is (KEYCODE_ENTER, _DEL, _TAB, _ESCAPE and the d-pad's). `back` is
    serve-emu's own named key, which it sends by its back-or-screen-on packet. Never home, recents or power. */
export const DRIVE_KEYS = ["back", "enter", "delete", "tab", "escape", "up", "down", "left", "right"] as const;
export type DriveKey = (typeof DRIVE_KEYS)[number];
const KEYCODES: Readonly<Record<Exclude<DriveKey, "back">, number>> = { enter: 66, delete: 67, tab: 61, escape: 111, up: 19, down: 20, left: 21, right: 22 };

/** What each act's own keys are, beside the four every action has (`act`, `by`, `id`, `v`). An action with a key more or fewer is not read. */
const ACT_KEYS: Readonly<Record<string, readonly string[]>> = {
  look: [], tap: ["x", "y"], swipe: ["ms", "x1", "x2", "y1", "y2"], type: ["text"], key: ["key"], logs: ["lines"],
};

export type DriveAct =
  | { act: "look" }
  | { act: "tap"; x: number; y: number }
  | { act: "swipe"; x1: number; y1: number; x2: number; y2: number; ms: number }
  | { act: "type"; text: string }
  | { act: "key"; key: DriveKey }
  | { act: "logs"; lines: number };
/** An action as read: its id, whoever drives (a plain name, as release 4's `by`), and one act. */
export type DriveAction = DriveAct & { id: string; by: string };

const ID = /^[0-9a-f]{16}(?![\s\S])/;
/** Every character the Unicode category Cc names: the C0 and C1 controls and DEL. */
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g;

/** A position as a fraction of the screen: a number from 0 up to, but not including, 1. */
const unit = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1;
const whole = (v: unknown, from: number, to: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= from && v <= to;

/** The length of a string in characters as a person counts them (code points), as the workspace's side counts them. */
const chars = (s: string): number => Array.from(s).length;

/** The id of an action, if it has a well-formed one: that is what it is answered by when the rest of it is not read. */
export function driveId(body: Record<string, unknown> | null): string | null {
  const id = body?.["id"];
  return typeof id === "string" && ID.test(id) ? id : null;
}

/** The action read at the driving port's `/next`, held to version 1's shape exactly: the keys of its act and no other, version 1, an id of
    sixteen lower-case hex digits, each position a fraction in [0, 1), a swipe's `ms` a whole number from 50 to 2000, a text of at most
    200 characters with no control character, a key from the list, `lines` a whole number from 1 to 200. Null for anything else: an
    action of another version, or with a key or value this app does not know, is not done, rather than done in part. */
export function parseDrive(body: Record<string, unknown> | null): DriveAction | null {
  if (body === null) return null;
  const act = body["act"];
  if (typeof act !== "string" || !Object.hasOwn(ACT_KEYS, act)) return null;
  const want = ["act", "by", "id", "v", ...ACT_KEYS[act]!].sort();
  const keys = Object.keys(body).sort();
  if (keys.length !== want.length || keys.some((k, i) => k !== want[i])) return null;
  if (body["v"] !== 1) return null;
  const id = driveId(body);
  if (id === null) return null;
  const by = byName(body["by"]);
  switch (act) {
    case "look": return { act, id, by };
    case "tap": {
      const { x, y } = body;
      return unit(x) && unit(y) ? { act, id, by, x, y } : null;
    }
    case "swipe": {
      const { x1, y1, x2, y2, ms } = body;
      return unit(x1) && unit(y1) && unit(x2) && unit(y2) && whole(ms, 50, 2000) ? { act, id, by, x1, y1, x2, y2, ms } : null;
    }
    case "type": {
      const { text } = body;
      return typeof text === "string" && chars(text) <= 200 && !CONTROL.test(text) ? { act, id, by, text } : null;
    }
    case "key": {
      const { key } = body;
      return typeof key === "string" && (DRIVE_KEYS as readonly string[]).includes(key) ? { act, id, by, key: key as DriveKey } : null;
    }
    case "logs": {
      const { lines } = body;
      return whole(lines, 1, 200) ? { act, id, by, lines } : null;
    }
    default: return null;
  }
}

/** An action as it travels to the helper: as the workspace said it, which parseDrive reads again there. */
export function wire(a: DriveAction): Record<string, unknown> {
  return { v: 1, ...a };
}

/** The address of the driving port's route in a workspace, `https://17359--main--<workspace>--<owner>.ondemand.oerba.dev/<route>`, built
    by the forwards' own rule, or null for a name it refuses. */
export function driveUrl(owner: string, name: string, route: "next" | "done"): string | null {
  const host = upstreamName(DRIVE_PORT, name, owner);
  return host === null ? null : `https://${host}/${route}`;
}

/** The most actions done in a second. */
export const MAX_ACTIONS_A_SECOND = 5;

/** A sliding window of the actions done in the last second: one more is allowed while fewer than the most have been. Only an action
    that is allowed is counted, so a flood of refused ones does not keep a good one out for ever. */
export class RateWindow {
  private times: number[] = [];

  constructor(private readonly most = MAX_ACTIONS_A_SECOND, private readonly windowMs = 1000) {}

  /** Whether an action at this time may be done; if so, it is counted. */
  allow(now: number): boolean {
    this.times = this.times.filter((t) => now - t < this.windowMs);
    if (this.times.length >= this.most) return false;
    this.times.push(now);
    return true;
  }
}

/** How much of the screen's top and bottom a swipe may not start in: the notification shade comes down from the top, and the home
    gesture goes up from the bottom. A tap there is a tap on the app, and is allowed. */
export const EDGE = 0.05;

/** Why an action is refused whatever is in front, or null: a swipe starting in the top or bottom 5% of the screen. */
export function refusal(a: DriveAction): string | null {
  if (a.act === "swipe" && (a.y1 < EDGE || a.y1 >= 1 - EDGE)) return "a swipe may not start in the top or bottom 5% of the screen";
  return null;
}

/** What serve-emu's /api/foreground says (`{ ok: true, app: { packageName, activity, pid, … } }`), as far as the rule needs: whether
    Expo Go is in front showing a project, and Expo Go's own process id (only when Expo Go is the package in front: the pid is that of the
    package named, so it is another app's otherwise). Anything not of that shape is not in front. */
export function foregroundVerdict(answer: unknown): { front: boolean; pid: number | null } {
  const app = typeof answer === "object" && answer !== null ? (answer as { ok?: unknown; app?: unknown }).app : null;
  if (typeof app !== "object" || app === null || (answer as { ok?: unknown }).ok !== true) return { front: false, pid: null };
  const a = app as { packageName?: unknown; activity?: unknown; pid?: unknown };
  if (a.packageName !== EXPO_GO) return { front: false, pid: null };
  const pid = typeof a.pid === "number" && Number.isInteger(a.pid) && a.pid > 0 ? a.pid : null;
  return { front: a.activity === PROJECT_ACTIVITY, pid };
}

/** The fixed command the helper reads the focused window by, itself: nothing from the workspace is in it. serve-emu's own foreground
    read falls back to `mFocusedApp` when `mCurrentFocus` names no activity (the notification shade, the lock screen, the volume panel),
    so the app can look in front while a system window is over it; this reads the window that has the focus. The `Display:` lines are kept
    because Android prints `mCurrentFocus` once for each display, under its own `Display: mDisplayId=<n>` line
    (DisplayContent.dump in AOSP's services/core/java/com/android/server/wm; there is no global line), and the default display's is the
    emulator's screen. */
export const FOCUS_COMMAND = "dumpsys window | grep -E 'Display: mDisplayId=|mCurrentFocus='";

/** Whether the default display's (display 0) focused window is a project of Expo Go: its `mCurrentFocus=` line names
    `host.exp.exponent/` and its project activity. A window with no activity (the shade is `NotificationShade`, the lock screen
    `StatusBar`), `null`, a line of any other shape, or no line for display 0, is not. Another display's line, a null one included, is not
    read. A line before any `Display:` line (an Android that prints none) is taken as display 0's. The format is taken from Android's
    source (`mCurrentFocus=Window{1a2b3c u0 host.exp.exponent/host.exp.exponent.experience.ExperienceActivity}`), not yet seen on the
    owner's emulator: confirmed in their live try, and wrong only in the safe direction, by refusing. */
export function focusVerdict(dump: string): boolean {
  let display = 0;
  const mine: string[] = [];
  for (const raw of dump.split("\n")) {
    const line = raw.trim();
    const d = /^Display: mDisplayId=([0-9]+)(?![0-9])/.exec(line);
    if (d !== null) { display = Number(d[1]); continue; }
    if (display === 0 && line.includes("mCurrentFocus=")) mine.push(line);
  }
  if (mine.length === 0) return false;
  return mine.every((l) => {
    const m = /^mCurrentFocus=Window\{[0-9a-f]+ u[0-9]+ ([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)\}$/.exec(l);
    if (m === null || m[1] !== EXPO_GO) return false;
    const activity = m[2]!.startsWith(".") ? `${m[1]}${m[2]}` : m[2];
    return activity === PROJECT_ACTIVITY;
  });
}

/** A path of serve-emu's router for the one emulator the panel shows: `device=<serial>` is on every request the helper makes. Without it
    serve-emu takes the first online device when its own choice goes offline (a phone on USB, another emulator), and changes its
    choice; with it, a device that is not connected is an error. */
export function devicePath(path: string, serial: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}device=${encodeURIComponent(serial)}`;
}

/** The paths of serve-emu's router the helper asks besides an action's own (emuRequest): what is in front, the screenshot and the logs. */
export const FOREGROUND_PATH = "/api/foreground";
export const SCREENSHOT_PATH = "/api/screenshot";
export const LOGCAT_PATH = `/api/logcat?package=${EXPO_GO}`;

/** The longest each step of an action may take in the helper, and the latest it may be dispatched after it began. serve-emu's foreground
    read is several adb calls (dumpsys window, dumpsys package, pidof), slow on a slow emulator. A step that times out is given up and
    waited for up to `settle` more, so that the next action never overlaps it. Together at most dispatchBy + dispatch + settle (21 s),
    inside the app's own wait for the helper (ACT_TIMEOUT_MS) so that an action the app has given up on is never done late, which is in
    turn inside the workspace's 30 s. */
export const STEP_MS = { foreground: 8000, focus: 5000, dispatchBy: 14_000, dispatch: 6000, settle: 1000 } as const;
export const ACT_TIMEOUT_MS = 24_000;

/** The most bytes of a look's JPEG: the workspace refuses an image over 512 KB decoded, and this is under it with room. */
export const MAX_LOOK_BYTES = 400_000;
/** What a look is encoded at, in turn, until it is under the limit: the first is the usual (LOOK_WIDTH, LOOK_QUALITY), then lower
    qualities, then narrower. */
export const LOOK_LADDER: readonly (readonly [width: number, quality: number])[] = [[540, 70], [540, 50], [540, 35], [540, 20], [400, 35], [300, 30], [200, 25]];

/** The request serve-emu is made, for an action that does something on the device: its route and body, in serve-emu's own words. A
    tap and a swipe are fractions of the screen as read (a swipe's time is `durationMs`), a text is typed, and a key is serve-emu's named
    `back` or its key code. A look and the logs are not requests of this kind (null). */
export function emuRequest(a: DriveAction): { path: string; body: Record<string, unknown> } | null {
  switch (a.act) {
    case "tap": return { path: "/api/tap", body: { x: a.x, y: a.y } };
    case "swipe": return { path: "/api/swipe", body: { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, durationMs: a.ms } };
    case "type": return { path: "/api/text", body: { text: a.text } };
    case "key": return { path: "/api/key", body: a.key === "back" ? { key: "back" } : { keycode: KEYCODES[a.key] } };
    default: return null;
  }
}

/** A look is at most this many pixels wide, scaled by the app (Electron's nativeImage; serve-emu's own scaling wants `sharp`, which is
    not carried) and sent as a JPEG of this quality, so that an answer stays small. */
export const LOOK_WIDTH = 540;
export const LOOK_QUALITY = 70;

/** Whether bytes are a PNG: its eight-byte signature. What a screenshot from serve-emu is, and nothing else is passed on. */
export function isPng(b: unknown): b is Uint8Array {
  if (!(b instanceof Uint8Array) || b.length < 24 || b.length > 32_000_000) return false;
  return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v);
}

/** A sentence of the workspace's own to be read by a model: control characters made spaces, cut to this many characters. */
export function plain(s: string, max: number): string {
  return Array.from(s.replace(CONTROLS, " ")).slice(0, max).join("");
}

/** The most lines of the app's logs one answer holds, and the most characters of each; and the most lines kept in a session. */
export const MAX_LOG_LINES = 200;
export const MAX_LOG_CHARS = 300;
export const KEEP_LOG_LINES = 500;

/** What happened to an action, for the answer: whether it was done, a sentence either way, and for a look its picture, for the logs
    their lines. */
export interface Outcome {
  ok: boolean;
  why: string;
  image?: { jpeg: Uint8Array; width: number; height: number };
  lines?: string[];
}

/** The answer's body, at most MAX_DONE_BYTES: version 1, the action's id, whether it was done, a sentence of at most 200 characters and,
    for a look, `image` (a JPEG in base64) with its `width` and `height`; for logs `lines` (at most 200 of at most 300 characters, control
    characters made spaces). One over the limit is not sent whole: it says it was too large instead. */
export function doneBody(id: string, o: Outcome): string {
  const body: Record<string, unknown> = { v: 1, id, ok: o.ok, why: plain(o.why, 200) };
  if (o.ok && o.image) {
    const { jpeg, width, height } = o.image;
    body["image"] = Buffer.from(jpeg).toString("base64");
    body["width"] = width;
    body["height"] = height;
  }
  if (o.ok && o.lines) body["lines"] = o.lines.slice(0, MAX_LOG_LINES).map((l) => plain(l, MAX_LOG_CHARS));
  const text = JSON.stringify(body);
  if (Buffer.byteLength(text, "utf8") <= MAX_DONE_BYTES) return text;
  return JSON.stringify({ v: 1, id, ok: false, why: "the answer was too large to send" });
}

/** The process id a logcat line in `threadtime` form belongs to (`12-13 14:46:01.123  1234  5678 I Tag: text`), read as serve-emu's own
    package filter reads it, or null. serve-emu's filter also passes any line merely containing the package's name, so a line is kept
    here only when its process is the app's own. */
export function linePid(line: string): number | null {
  const field = line.trim().split(/\s+/, 4)[2];
  return field !== undefined && /^[0-9]{1,10}$/.test(field) ? Number(field) : null;
}

/** The app's logs of a session: lines whose process is the app's own, the newest 500 held. The app's process id is learned from
    serve-emu's /api/foreground (when Expo Go is in front); a line that arrives before it is known waits, the newest 500 of those too,
    and is kept if that process turns out to be the app's. A line of any other process is dropped. */
export class LogKeeper {
  private seq = 0;
  private own: { n: number; text: string }[] = [];
  private pending: { n: number; pid: number; text: string }[] = [];
  private readonly pids = new Set<number>();

  /** A line from the logcat stream. */
  add(line: string): void {
    const pid = linePid(line);
    if (pid === null) return;
    const text = plain(line, MAX_LOG_CHARS);
    const n = ++this.seq;
    if (this.pids.has(pid)) { this.own.push({ n, text }); if (this.own.length > KEEP_LOG_LINES) this.own.shift(); return; }
    this.pending.push({ n, pid, text });
    if (this.pending.length > KEEP_LOG_LINES) this.pending.shift();
  }

  /** The app's own process, as the foreground said: the lines already waiting from it are kept. At most eight are known at once, the
      oldest let go (the app restarted), so that a workspace cannot widen the set by restarting it. */
  learn(pid: number): void {
    if (this.pids.has(pid)) return;
    this.pids.add(pid);
    if (this.pids.size > 8) this.pids.delete(this.pids.values().next().value as number);
    const mine = this.pending.filter((p) => p.pid === pid);
    if (mine.length === 0) return;
    this.pending = this.pending.filter((p) => p.pid !== pid);
    this.own = [...this.own, ...mine.map((p) => ({ n: p.n, text: p.text }))].sort((a, b) => a.n - b.n).slice(-KEEP_LOG_LINES);
  }

  /** The newest `n` lines (at most 200), oldest first. */
  last(n: number): string[] {
    return this.own.slice(-Math.max(0, Math.min(n, MAX_LOG_LINES))).map((l) => l.text);
  }
}

/** Server-sent events as serve-emu's logcat stream sends them (`event: logs`, `data: {json}`, a blank line): fed text as it arrives, it
    gives each complete event. A partial event waits for the rest; one longer than a megabyte is dropped. */
export class SseReader {
  private buffer = "";

  push(text: string): { event: string; data: string }[] {
    this.buffer += text;
    const out: { event: string; data: string }[] = [];
    for (;;) {
      const end = this.buffer.indexOf("\n\n");
      if (end < 0) break;
      const block = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      let event = "message";
      const data: string[] = [];
      for (const raw of block.split("\n")) {
        if (raw.startsWith("event:")) event = raw.slice(6).trim();
        else if (raw.startsWith("data:")) data.push(raw.slice(5).replace(/^ /, ""));
      }
      out.push({ event, data: data.join("\n") });
    }
    if (this.buffer.length > 1_000_000) this.buffer = "";
    return out;
  }
}

/** The lines of one `logs` event's data (`{ lines: [{ line, at }, …], … }`); none for anything else. */
export function logEventLines(data: string): string[] {
  try {
    const parsed: unknown = JSON.parse(data);
    const list = typeof parsed === "object" && parsed !== null ? (parsed as { lines?: unknown }).lines : null;
    if (!Array.isArray(list)) return [];
    const out: string[] = [];
    for (const l of list) {
      const line = typeof l === "object" && l !== null ? (l as { line?: unknown }).line : null;
      if (typeof line === "string") out.push(line);
    }
    return out;
  } catch {
    return [];
  }
}
