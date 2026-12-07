/* Android emulators for the dev panel (0.10.0): what is read from the SDK's own `emulator` and `adb`, which emulator is used, the words
   each program is given and what the person is told. Pure: nothing here runs a program (src/sim/android-run.ts does), so a test can
   read every decision. Nothing a workspace, Oerba's API or a page said reaches any of it; the only inputs are what the SDK's programs
   printed on this Mac and the number a forward of the app's own took.

   An emulator is named to the app by its AVD's name, as `avd:<name>`, beside an iOS simulator's UUID: the picker, the memory of each
   workspace's device and the panel carry either. Its serial (`emulator-5554`) is only ever one adb listed while it runs. An Android
   emulator is a virtual machine, so a workspace's app there reaches none of the Mac's files; but its connections leave through this
   Mac, so it reaches what the Mac reaches as the person (Oerba, their other workspaces, their tailnet, and the Mac's own loopback at
   10.0.2.2). So the question asked once for each workspace before its code first runs in the iOS Simulator is asked for an emulator
   too (src/present/presence.ts; SECURITY.md). */

import { isPort, isUdid } from "./decide";

/** An AVD's name as Android's tools make it (letters, digits and `._-`), not starting with a dash or a dot, so that it is never read as
    an option; nothing else. */
export const isAvdName = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}(?![\s\S])/.test(v);

/** The id an emulator is known by in the app: `avd:<name>`. */
export const avdId = (name: string): string | null => (isAvdName(name) ? `avd:${name}` : null);

/** The AVD's name of an id, or null for anything that is not an emulator's id. */
export const avdOf = (id: unknown): string | null => (typeof id === "string" && id.startsWith("avd:") && isAvdName(id.slice(4)) ? id.slice(4) : null);

/** A device as the app names it: a simulator's UUID, or an emulator's `avd:<name>`. */
export const isDeviceId = (v: unknown): v is string => isUdid(v) || avdOf(v) !== null;

/** The dev panel's two platforms (0.11.0), each a tab of its bar beside Browser. */
export type Platform = "ios" | "android";
/** The platform of a device's id: an emulator's `avd:<name>` is Android's, a simulator's UUID iOS's. */
export const platformOf = (id: string): Platform => (avdOf(id) !== null ? "android" : "ios");

/** A running emulator's serial, `emulator-<port>`, at one of the console ports the emulator takes (5554 to 5682): nothing else. */
export function isEmulatorSerial(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = /^emulator-([0-9]{4})(?![\s\S])/.exec(v);
  const n = m ? Number(m[1]) : 0;
  return n >= 5554 && n <= 5682;
}

/** An emulator of this Mac: its AVD, the name shown for it, and its serial while it runs. */
export interface Emulator { avd: string; name: string; serial: string | null }

/** The name the picker shows: the AVD's, its underscores as spaces ("Medium_Phone_API_37.0" is "Medium Phone API 37.0"). */
export const avdLabel = (avd: string): string => avd.replace(/_/g, " ").trim() || "Android emulator";

/** The most emulators read: a Mac has a handful, and a menu that long is no use. */
export const MAX_AVDS = 40;

/** `emulator -list-avds`: one name a line, in its order. Lines that are not a name (its warnings, a blank) are left out. */
export function parseAvds(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const n = line.trim();
    if (isAvdName(n) && !out.includes(n)) out.push(n);
    if (out.length >= MAX_AVDS) break;
  }
  return out;
}

/** `adb devices`: the serials of the emulators online, in its order ("emulator-5554\tdevice"); an emulator offline or unauthorised,
    and every phone, is left out. */
export function parseAdbDevices(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [serial, state] = line.trim().split(/\s+/);
    if (state === "device" && isEmulatorSerial(serial) && !out.includes(serial)) out.push(serial);
  }
  return out.slice(0, MAX_AVDS);
}

/** `adb -s <serial> emu avd name`: the AVD's name on its first line, then "OK". Null for anything else. */
export function parseAvdName(text: string): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  return lines[1] === "OK" && isAvdName(lines[0]) ? lines[0] : null;
}

/** The emulators to list: every AVD, its serial where one of the running ones is it. */
export function emulators(avds: readonly string[], running: ReadonlyMap<string, string>): Emulator[] {
  return avds.map((avd) => ({ avd, name: avdLabel(avd), serial: running.get(avd) ?? null }));
}

/** The emulator to use: the preferred AVD when the Mac still has it; else a running one; else the first listed, to be started. */
export function pickEmulator(list: readonly Emulator[], preferred: string | null): Emulator | null {
  const want = preferred !== null ? list.find((e) => e.avd === preferred) : undefined;
  return want ?? list.find((e) => e.serial !== null) ?? list[0] ?? null;
}

/** The picker's Android rows: the running emulators first, then the others, each in the order the SDK listed them. */
export const pickerEmulators = (list: readonly Emulator[]): Emulator[] => [...list.filter((e) => e.serial !== null), ...list.filter((e) => e.serial === null)];

/** The words the emulator is started with: the AVD, and no window of its own, the panel showing it (as Device Hub is not opened for
    the iOS Simulator); the Mac's GPU, with ANGLE in the guest for the OpenGL ES 3.1 that recent Android asks for (0.10.1); no boot
    animation, and no usage reports to Google. Null for a name that is not an AVD's.
    With no window and nothing said of the GPU, the emulator draws on the CPU (SwiftShader): scrolling a list there was 68% janky
    frames on 2 Dec 2026, and 0% this way. Not taken: a hidden window (`-qt-hide-window`), which draws on the GPU too, but makes the
    emulator an app of its own in front, with a Dock icon, taking the focus from Oerba; `-gpu host` alone, OpenGL ES 3.0 only, a path
    the emulator calls deprecated on macOS. */
export function emulatorArgs(avd: unknown): string[] | null {
  return isAvdName(avd) ? ["-avd", avd, "-no-window", "-gpu", "host", "-feature", "GuestAngle", "-no-boot-anim", "-no-metrics"] : null;
}

/** `adb -s <serial> reverse tcp:<port> tcp:<port>`: the emulator's own localhost:<port> reaches the Mac's, where the app's forward to the
    workspace's Metro listens, so that Expo Go there opens the address the forward gives on the Mac. One port; null for anything else. */
export function reverseArgs(serial: unknown, port: unknown): string[] | null {
  return isEmulatorSerial(serial) && isPort(port) ? ["-s", serial, "reverse", `tcp:${port}`, `tcp:${port}`] : null;
}

/** Expo Go's Android package name. */
export const EXPO_GO_PACKAGE = "host.exp.exponent";

/** Opening the address in Expo Go: `am start` with a view of exp://127.0.0.1:<port>, sent to Expo Go by its package. adb joins a shell
    command's words for the emulator's own shell, so every word here is fixed but the port, a number. */
export function openArgs(serial: unknown, port: unknown): string[] | null {
  return isEmulatorSerial(serial) && isPort(port) ? ["-s", serial, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `exp://127.0.0.1:${port}`, EXPO_GO_PACKAGE] : null;
}

/** Whether `am start`'s output says it started: it answers status 0 even when it did not, and says "Error" then. */
export const opened = (text: string): boolean => /^Starting: Intent/m.test(text) && !/^Error/m.test(text);

/** `pm list packages host.exp.exponent`: whether Expo Go is there (a line naming exactly it; the listing matches by prefix). */
export const hasExpoGo = (text: string): boolean => text.split(/\r?\n/).some((l) => l.trim() === `package:${EXPO_GO_PACKAGE}`);

/** Expo Go's version from `dumpsys package host.exp.exponent` ("versionName=58.0.6"), or null where none is given. */
export function expoGoVersion(text: string): string | null {
  const m = /^\s*versionName=([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})\s*$/m.exec(text);
  return m ? m[1]! : null;
}

/** How a press on an emulator ended. */
export type AndroidOutcome =
  | { kind: "opened"; avd: string; serial: string; name: string; booted: boolean; port: number; put?: string }
  | { kind: "no-sdk" }
  | { kind: "no-emulator" }
  | { kind: "boot-failed"; name: string }
  | { kind: "no-expo-go"; name: string }
  | { kind: "expo-go-unknown-sdk"; name: string; sdk: number; known: number[] }
  | { kind: "expo-go-newer"; name: string; have: string; want: string; sdk: number }
  | { kind: "expo-go-failed"; name: string; why: string }
  | { kind: "gone"; name: string }
  | { kind: "open-failed"; name: string }
  | { kind: "failed" };

/** What the person is told, from what was found. A name is the emulator's own, cut by the caller's `clean`. */
export function describeAndroid(o: AndroidOutcome): { title: string; body: string } {
  switch (o.kind) {
    case "opened": return { title: "Oerba", body: `${o.booted ? "Started" : "Used"} ${o.name}${o.put ? `, put Expo Go ${o.put} in it,` : ""} and opened exp://127.0.0.1:${o.port} in Expo Go` };
    case "no-sdk": return { title: "Android Studio is needed for the emulator", body: "Install Android Studio and open it once to bring the SDK. Set up a device, in the dev panel, says each step." };
    case "no-emulator": return { title: "No Android emulator", body: "Make one in Android Studio's Device Manager. Set up a device, in the dev panel, says how." };
    case "boot-failed": return { title: "The emulator did not start", body: `${o.name} would not start. Open it from Android Studio's Device Manager once, then try again.` };
    case "no-expo-go": return { title: "Expo Go is not in the emulator", body: `Not in ${o.name}, and the project's Expo SDK could not be read to choose its build. Start Metro in the workspace, then press again.` };
    case "expo-go-unknown-sdk": return { title: `Expo Go for SDK ${o.sdk} is not one this Oerba carries`, body: `It carries Expo Go for SDK ${o.known.join(", ")}. Update Oerba, or install Expo Go for SDK ${o.sdk} in ${o.name} yourself: Expo's page for Expo Go offers its Android build.` };
    case "expo-go-newer": return { title: `${o.name} has a newer Expo Go`, body: `Expo Go ${o.have} is there, and the project needs Expo Go ${o.want}, for SDK ${o.sdk}. Android does not put an older one over a newer: uninstall Expo Go in the emulator (hold its icon, then Uninstall) and press again.` };
    case "gone": return { title: "That emulator is no longer on this Mac", body: `${o.name} is not in Android Studio's list now. Choose another device in the panel's list.` };
    case "expo-go-failed": return { title: "Expo Go could not be put in", body: `Into ${o.name}: ${o.why}. Press again to try once more.` };
    case "open-failed": return { title: "Expo Go would not open it", body: `${o.name} refused the address. Is Metro running in the workspace?` };
    case "failed": return { title: "The emulator could not be used", body: "Something went wrong asking Android's tools. Try again, or open the emulator from Android Studio." };
  }
}
