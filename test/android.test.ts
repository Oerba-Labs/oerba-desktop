import { test } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  avdId, avdLabel, avdOf, describeAndroid, emulatorArgs, emulators, expoGoVersion, hasExpoGo, isAvdName, isDeviceId, isEmulatorSerial, openArgs, opened,
  parseAdbDevices, parseAvdName, parseAvds, pickEmulator, pickerEmulators, reverseArgs, type AndroidOutcome,
} from "../src/sim/android";
import { androidEnv, findAndroidSdk, listEmulators, openOnEmulator, readyEmulator, startedCount, stopStarted, type AndroidDeps, type AndroidExpo, type AndroidSdk } from "../src/sim/android-run";
import { configurePage, cookieToken, deviceList, EMU_ROUTES, oneDevice, frontArgs, hostOk, isClientFile, isToken, readMessage, route, sameOrigin, socketRoute, tokenCookie } from "../src/sim/emu-rules";
import { EXPO_GO_BUILDS, keptName, planExpoGo, type Build } from "../src/sim/expogo";
import { installAndroid, type FetchBytes } from "../src/sim/expogo-get";
import { DeviceMemory, parseRemembered } from "../src/sim/remember";
import type { Ran, Runner } from "../src/sim/run";

const AVD = "Medium_Phone_API_37.0";
const SERIAL = "emulator-5554";
const SDK: AndroidSdk = { root: "/Users/someone/Library/Android/sdk", adb: "/Users/someone/Library/Android/sdk/platform-tools/adb", emulator: "/Users/someone/Library/Android/sdk/emulator/emulator" };

// ---- names and ids -------------------------------------------------------------------------------------------------------------

test("an emulator is named by its AVD as avd:<name>, and nothing that could be read as an option or a path is one", () => {
  assert.ok(isAvdName(AVD) && isAvdName("Pixel_9") && isAvdName("a"));
  for (const bad of ["", "-avd", ".hidden", "a b", "a/b", "../x", `${AVD}\n`, "x".repeat(101), "a;b", "a$b", null, 5]) assert.equal(isAvdName(bad), false, JSON.stringify(bad));
  assert.equal(avdId(AVD), `avd:${AVD}`);
  assert.equal(avdId("-x"), null);
  assert.equal(avdOf(`avd:${AVD}`), AVD);
  for (const bad of ["avd:", "avd:-x", "AVD:x", "265CBECB-2CF9-4E96-A149-C2CAEFC1AE27", AVD, null]) assert.equal(avdOf(bad), null, String(bad));
  assert.ok(isDeviceId(`avd:${AVD}`) && isDeviceId("265CBECB-2CF9-4E96-A149-C2CAEFC1AE27"));
  assert.ok(!isDeviceId("booted") && !isDeviceId("avd:../x"));
  assert.equal(avdLabel(AVD), "Medium Phone API 37.0");
});

test("a serial is only one of the emulator's own, at a console port it takes", () => {
  for (const ok of ["emulator-5554", "emulator-5556", "emulator-5682"]) assert.ok(isEmulatorSerial(ok), ok);
  for (const bad of ["emulator-5552", "emulator-5684", "emulator-55540", "R58M123ABC", "emulator-5554\n", " emulator-5554", "localhost:5555", "", null]) assert.equal(isEmulatorSerial(bad), false, JSON.stringify(bad));
});

// ---- what the SDK's programs print ------------------------------------------------------------------------------------------------

test("the SDK's lists are read held to their shape", () => {
  assert.deepEqual(parseAvds(`INFO    | Storing crashdata in: /tmp/x\n${AVD}\nPixel_9\n\n${AVD}\n-bad\n`), [AVD, "Pixel_9"]);
  assert.deepEqual(parseAvds(Array.from({ length: 60 }, (_, i) => `a${i}`).join("\n")).length, 40);
  assert.deepEqual(parseAdbDevices("List of devices attached\nemulator-5554\tdevice\nemulator-5556\toffline\nR58M123ABC\tdevice\nemulator-5558\tunauthorized\nemulator-5560\tdevice\n"), ["emulator-5554", "emulator-5560"]);
  assert.equal(parseAvdName(`${AVD}\r\nOK\r\n`), AVD);
  for (const junk of ["", "OK\n", `${AVD}\nKO\n`, "-x\nOK\n", "KO: unknown command\n"]) assert.equal(parseAvdName(junk), null, junk);
});

test("the emulator used is the one asked for while the Mac has it, else a running one, else the first", () => {
  const list = emulators([AVD, "Pixel_9", "Small"], new Map([["Pixel_9", "emulator-5556"]]));
  assert.deepEqual(list.map((e) => e.serial), [null, "emulator-5556", null]);
  assert.equal(pickEmulator(list, AVD)?.avd, AVD);
  assert.equal(pickEmulator(list, "Gone")?.avd, "Pixel_9");
  assert.equal(pickEmulator(list, null)?.avd, "Pixel_9");
  assert.equal(pickEmulator(emulators([AVD, "Small"], new Map()), null)?.avd, AVD);
  assert.equal(pickEmulator([], AVD), null);
  assert.deepEqual(pickerEmulators(list).map((e) => e.avd), ["Pixel_9", AVD, "Small"]);
});

test("each program's words are fixed but an AVD, a serial and a port, each held to its shape", () => {
  assert.deepEqual(emulatorArgs(AVD), ["-avd", AVD, "-no-window", "-gpu", "host", "-feature", "GuestAngle", "-no-boot-anim", "-no-metrics"]);
  assert.equal(emulatorArgs("-wipe-data"), null);
  assert.deepEqual(reverseArgs(SERIAL, 8081), ["-s", SERIAL, "reverse", "tcp:8081", "tcp:8081"]);
  assert.deepEqual(openArgs(SERIAL, 8081), ["-s", SERIAL, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", "exp://127.0.0.1:8081", "host.exp.exponent"]);
  for (const [s, p] of [["R58M", 8081], [SERIAL, 0], [SERIAL, 70000], [SERIAL, "8081;reboot"], [SERIAL, 80.5]] as const) {
    assert.equal(reverseArgs(s, p), null, `${s} ${p}`);
    assert.equal(openArgs(s, p), null, `${s} ${p}`);
  }
});

test("Expo Go's presence, its version and whether am start opened are read from what Android printed", () => {
  assert.ok(hasExpoGo("package:host.exp.exponent\n"));
  assert.ok(!hasExpoGo("package:host.exp.exponent.dev\n") && !hasExpoGo(""));
  assert.equal(expoGoVersion("Packages:\n  Package [host.exp.exponent]\n    versionCode=300\n    versionName=58.0.6\n"), "58.0.6");
  assert.equal(expoGoVersion("    versionName=58.0.6-beta\n"), null);
  assert.ok(opened("Starting: Intent { act=android.intent.action.VIEW dat=exp://127.0.0.1:8081/... pkg=host.exp.exponent }\n"));
  assert.ok(!opened("Starting: Intent { ... }\nError: Activity not started, unable to resolve Intent\n"));
  assert.ok(!opened(""));
});

test("every outcome is said in words, and Android Studio is named where it is missing", () => {
  const all: AndroidOutcome[] = [
    { kind: "opened", avd: AVD, serial: SERIAL, name: "Medium Phone", booted: true, port: 8081, put: "58.0.6" }, { kind: "no-sdk" }, { kind: "no-emulator" },
    { kind: "boot-failed", name: "x" }, { kind: "no-expo-go", name: "x" }, { kind: "expo-go-unknown-sdk", name: "x", sdk: 60, known: [58] },
    { kind: "expo-go-failed", name: "x", why: "y" }, { kind: "open-failed", name: "x" }, { kind: "failed" },
    { kind: "expo-go-newer", name: "x", have: "59.0.1", want: "58.0.6", sdk: 58 }, { kind: "gone", name: "x" },
  ];
  for (const o of all) { const w = describeAndroid(o); assert.ok(w.title.length > 0 && w.body.length > 0, o.kind); }
  assert.match(describeAndroid({ kind: "no-sdk" }).title, /Android Studio/);
  assert.match(describeAndroid({ kind: "no-sdk" }).body, /Install Android Studio/);
});

// ---- the environment, and finding the SDK -------------------------------------------------------------------------------------

test("the emulator and adb get an environment built for them, not the app's", () => {
  const env = androidEnv({ HOME: "/Users/someone", TMPDIR: "/var/folders/x/", USER: "someone", ANDROID_SERIAL: "R58M", PATH: "/opt/evil/bin", NODE_OPTIONS: "--require x", ANDROID_AVD_HOME: "relative/avd", DYLD_INSERT_LIBRARIES: "/x.dylib", ANDROID_ADB_SERVER_PORT: "5099", SERVE_EMU_SCRCPY_BASE_URL: "https://example.com/" }, SDK.root);
  assert.deepEqual(Object.keys(env).sort(), ["ANDROID_HOME", "HOME", "NO_COLOR", "PATH", "TMPDIR", "USER"]);
  assert.equal(env["PATH"], `${SDK.root}/platform-tools:${SDK.root}/emulator:/usr/bin:/bin:/usr/sbin:/sbin`);
  assert.equal(androidEnv({ ANDROID_AVD_HOME: "/Users/someone/avd" }, SDK.root)["ANDROID_AVD_HOME"], "/Users/someone/avd");
});

test("the SDK is used only where its adb and emulator are both there", async () => {
  const files = new Set([`${SDK.root}/platform-tools/adb`]);
  const disk = { isDir: async (p: string) => p === SDK.root || p === `${SDK.root}/platform-tools`, isFile: async (p: string) => files.has(p), list: async () => [] };
  assert.equal(await findAndroidSdk(disk, "/Users/someone", { ANDROID_HOME: SDK.root }), null);
  files.add(`${SDK.root}/emulator/emulator`);
  assert.deepEqual(await findAndroidSdk(disk, "/Users/someone", { ANDROID_HOME: SDK.root }), SDK);
});

// ---- the sequence, against a stand-in adb and emulator --------------------------------------------------------------------------

/** A stand-in Android: emulators listed, those running with their serials, Expo Go's version in each, and every program asked. */
function standIn(opts: { avds?: string[]; running?: Record<string, string>; expoGo?: string | null; bootAfter?: number; start?: boolean; amStart?: string; install?: string } = {}) {
  const avds = opts.avds ?? [AVD];
  const running = new Map(Object.entries(opts.running ?? {}));
  let expoGo = opts.expoGo === undefined ? "58.0.6" : opts.expoGo;
  const calls: string[][] = [];
  const started: string[][] = [];
  let looks = 0;
  const ok = (stdout: string): Ran => ({ code: 0, stdout });
  const run: Runner = async (file, args) => {
    calls.push([file, ...args]);
    if (file === SDK.emulator && args[0] === "-list-avds") return ok(avds.join("\n"));
    if (file !== SDK.adb) return { code: 1, stdout: "" };
    if (args[0] === "devices") return ok(`List of devices attached\n${[...running.values()].map((s) => `${s}\tdevice`).join("\n")}\n`);
    const serial = args[1]!;
    const avd = [...running].find(([, s]) => s === serial)?.[0];
    const rest = args.slice(2).join(" ");
    if (rest === "emu avd name") return avd ? ok(`${avd}\nOK\n`) : { code: 1, stdout: "" };
    if (rest === "shell getprop sys.boot_completed") { looks++; return ok(looks >= (opts.bootAfter ?? 1) ? "1\n" : "\n"); }
    if (rest.startsWith("reverse ")) return ok("8081\n");
    if (rest === "shell pm list packages host.exp.exponent") return ok(expoGo ? "package:host.exp.exponent\n" : "");
    if (rest === "shell dumpsys package host.exp.exponent") return ok(`    versionName=${expoGo}\n`);
    if (rest.startsWith("shell am start")) return ok(opts.amStart ?? "Starting: Intent { act=android.intent.action.VIEW }\n");
    if (rest === "emu kill") { running.delete(avd ?? ""); return ok("OK: killing emulator, bye bye\n"); }
    return { code: 1, stdout: "" };
  };
  const deps: AndroidDeps = {
    run, env: { HOME: "/Users/someone", ANDROID_SERIAL: "R58M" }, sdk: async () => SDK, sleep: async () => undefined,
    start: (file, args, env) => { started.push([file, ...args, `PATH=${env["PATH"]}`, `ANDROID_SERIAL=${env["ANDROID_SERIAL"] ?? ""}`]); if (opts.start === false) return false; running.set(args[1]!, "emulator-5556"); return true; },
  };
  const installs: string[][] = [];
  const expo = (sdk: number | null): AndroidExpo => ({
    sdk: async () => sdk,
    install: async (serial, adb, build) => { installs.push([serial, adb, build.version]); if (opts.install) return { why: opts.install }; expoGo = build.version; return true; },
  });
  return { deps, calls, started, installs, expo, running };
}

test("the picker's list is the SDK's AVDs, each running one with its serial", async () => {
  const s = standIn({ avds: [AVD, "Pixel_9"], running: { Pixel_9: "emulator-5554" } });
  assert.deepEqual(await listEmulators(s.deps.run, SDK), [{ avd: AVD, name: "Medium Phone API 37.0", serial: null }, { avd: "Pixel_9", name: "Pixel 9", serial: "emulator-5554" }]);
});

test("an emulator already running is used as it is; one that is not is started with no window and waited for", async () => {
  const s = standIn({ running: { [AVD]: SERIAL } });
  const r = await readyEmulator(s.deps, AVD);
  assert.deepEqual(r, { kind: "ready", emulator: { avd: AVD, name: "Medium Phone API 37.0", serial: SERIAL }, booted: false });
  assert.deepEqual(s.started, []);

  const t = standIn({ bootAfter: 3 });
  const before = startedCount();
  const b = await readyEmulator(t.deps, null);
  assert.equal(b.kind, "ready");
  assert.deepEqual(t.started, [[SDK.emulator, "-avd", AVD, "-no-window", "-gpu", "host", "-feature", "GuestAngle", "-no-boot-anim", "-no-metrics", `PATH=${SDK.root}/platform-tools:${SDK.root}/emulator:/usr/bin:/bin:/usr/sbin:/sbin`, "ANDROID_SERIAL="]]);
  assert.equal(t.calls.filter((c) => c.includes("getprop")).length, 3, "it waits for Android to say its boot is complete");
  assert.equal(startedCount(), before + 1);
  // Quitting stops the one this app started, and only it.
  const stopped = await stopStarted(t.deps);
  assert.equal(stopped, 1);
  assert.deepEqual(t.calls.at(-1), [SDK.adb, "-s", "emulator-5556", "emu", "kill"]);
  assert.equal(startedCount(), 0);
  assert.equal(await stopStarted(s.deps), 0, "one the person started is let be");
  // One the app started, gone, its serial since taken by an emulator the person started: asked its AVD, and let be.
  const u = standIn({ avds: [AVD, "Pixel_9"], bootAfter: 1 });
  await readyEmulator(u.deps, AVD);
  u.running.delete(AVD);
  u.running.set("Pixel_9", "emulator-5556");
  assert.equal(await stopStarted(u.deps), 0);
  assert.ok(!u.calls.some((c) => c.includes("kill")), "the person's emulator at that serial is not stopped");
  assert.equal(startedCount(), 0);
  // An emulator asked for that the Mac no longer has: said, and no other used in its place.
  assert.deepEqual(await readyEmulator(standIn({ avds: ["Pixel_9"], running: { Pixel_9: SERIAL } }).deps, AVD), { kind: "gone", name: "Medium Phone API 37.0" });

  assert.deepEqual(await readyEmulator(standIn({ start: false }).deps, null), { kind: "boot-failed", name: "Medium Phone API 37.0" });
  assert.deepEqual(await readyEmulator(standIn({ avds: [] }).deps, null), { kind: "no-emulator" });
  assert.deepEqual(await readyEmulator({ ...s.deps, sdk: async () => null }, null), { kind: "no-sdk" });
});

test("the press maps the forward's port, opens the address in Expo Go, and puts Expo Go in only where it is missing or another SDK's", async () => {
  const s = standIn({ running: { [AVD]: SERIAL } });
  const o = await openOnEmulator(8081, s.deps, { avd: AVD, expo: s.expo(58) });
  assert.deepEqual(o, { kind: "opened", avd: AVD, serial: SERIAL, name: "Medium Phone API 37.0", booted: false, port: 8081 });
  const adb = s.calls.filter((c) => c[0] === SDK.adb && c[1] === "-s").map((c) => c.slice(3).join(" "));
  assert.deepEqual(adb.filter((c) => !c.startsWith("emu avd")), ["reverse tcp:8081 tcp:8081", "shell pm list packages host.exp.exponent", "shell dumpsys package host.exp.exponent", "shell am start -a android.intent.action.VIEW -d exp://127.0.0.1:8081 host.exp.exponent"]);
  assert.deepEqual(s.installs, []);

  const missing = standIn({ running: { [AVD]: SERIAL }, expoGo: null });
  const said: string[] = [];
  assert.equal((await openOnEmulator(8081, missing.deps, { avd: AVD, expo: missing.expo(58), said: (t) => said.push(t) })).kind, "opened");
  assert.deepEqual(missing.installs, [[SERIAL, SDK.adb, EXPO_GO_BUILDS[58]!.android.version]]);
  assert.ok(said.some((t) => t.startsWith("Putting Expo Go 58 into")));

  const other = standIn({ running: { [AVD]: SERIAL }, expoGo: "54.0.2" });
  assert.equal((await openOnEmulator(8081, other.deps, { avd: AVD, expo: other.expo(58) })).kind, "opened");
  assert.equal(other.installs.length, 1, "an older SDK's is put over, as Android allows");
  assert.ok(!other.calls.some((c) => c.includes("uninstall")), "and nothing is uninstalled");
  const newer = standIn({ running: { [AVD]: SERIAL }, expoGo: "59.0.1" });
  assert.deepEqual(await openOnEmulator(8081, newer.deps, { avd: AVD, expo: newer.expo(58) }), { kind: "expo-go-newer", name: "Medium Phone API 37.0", have: "59.0.1", want: EXPO_GO_BUILDS[58]!.android.version, sdk: 58 });
  assert.deepEqual(newer.installs, [], "a newer Expo Go is the person's to remove: nothing is put in or taken out");
  assert.deepEqual(await openOnEmulator(8081, standIn({ avds: ["Pixel_9"], running: { Pixel_9: SERIAL } }).deps, { avd: AVD, expo: null }), { kind: "gone", name: "Medium Phone API 37.0" });

  assert.deepEqual(await openOnEmulator(8081, standIn({ running: { [AVD]: SERIAL } }).deps, { avd: AVD, expo: standIn().expo(99) }), { kind: "expo-go-unknown-sdk", name: "Medium Phone API 37.0", sdk: 99, known: Object.keys(EXPO_GO_BUILDS).map(Number) });
  assert.equal((await openOnEmulator(8081, standIn({ running: { [AVD]: SERIAL }, expoGo: null }).deps, { avd: AVD, expo: null })).kind, "no-expo-go");
  const failing = standIn({ running: { [AVD]: SERIAL }, expoGo: null, install: "the emulator would not install it" });
  assert.deepEqual(await openOnEmulator(8081, failing.deps, { avd: AVD, expo: failing.expo(58) }), { kind: "expo-go-failed", name: "Medium Phone API 37.0", why: "the emulator would not install it" });
  assert.equal((await openOnEmulator(8081, standIn({ running: { [AVD]: SERIAL }, amStart: "Starting: Intent {}\nError: Activity not started\n" }).deps, { avd: AVD, expo: null })).kind, "open-failed");
  assert.equal((await openOnEmulator(0, s.deps, { avd: AVD, expo: null })).kind, "failed");
  assert.equal((await openOnEmulator(8081, { ...s.deps, sdk: async () => null }, { avd: AVD, expo: null })).kind, "no-sdk");
});

// ---- Expo Go's APK ---------------------------------------------------------------------------------------------------------------

test("the carried Android build is an APK, chosen for an emulator as the iOS one is for a simulator", () => {
  const b = EXPO_GO_BUILDS[58]!.android;
  assert.match(b.url, /^https:\/\/github\.com\/expo\/expo-go-releases\/releases\/download\/Expo-Go-[0-9.]+\/Expo-Go-[0-9.]+\.apk$/);
  assert.equal(keptName(b), `Expo-Go-${b.version}.apk`);
  assert.deepEqual(planExpoGo(null, 58, EXPO_GO_BUILDS, "android"), { kind: "install", sdk: 58, build: b, replacing: false });
  assert.equal(planExpoGo(b.version, 58, EXPO_GO_BUILDS, "android").kind, "open");
});

test("an APK is installed into the one emulator from a checked copy, over what is there, and nothing is uninstalled", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "oerba-apk-test-"));
  try {
    const bytes = Buffer.from("an Expo Go APK, as a test has it ".repeat(300));
    const b: Build = { version: "58.0.6", url: "https://github.com/expo/expo-go-releases/releases/download/Expo-Go-58.0.6/Expo-Go-58.0.6.apk", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    const fetchFn: FetchBytes = async () => ({ status: 200, body: (async function* () { yield bytes; })() });
    const calls: string[][] = [];
    const run: Runner = async (file, args) => { calls.push([file, ...args]); if (args[2] === "install") assert.ok(existsSync(args[4]!), "the copy is there while it is installed"); return { code: 0, stdout: args[2] === "install" ? "Performing Streamed Install\nSuccess\n" : "Success\n" }; };
    assert.equal(await installAndroid(SERIAL, SDK.adb, b, { dir, fetchFn, run }, () => undefined), true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.slice(0, 4), [SDK.adb, "-s", SERIAL, "install"]);
    assert.match(calls[0]![5]!, /\/unpack-[^/]+\/build\.apk$/);
    assert.deepEqual(readdirSync(dir), ["Expo-Go-58.0.6.apk"], "the copy is gone and the kept APK stays");
    assert.deepEqual(calls[0]!.slice(3, 5), ["install", "-r"]);
    const refusing: Runner = async () => ({ code: 0, stdout: "Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]\n" });
    assert.deepEqual(await installAndroid(SERIAL, SDK.adb, b, { dir, fetchFn, run: refusing }, () => undefined), { why: "the emulator would not install it" });
    const noRun: Runner = async () => { throw new Error("nothing is run"); };
    for (const [serial, adb, build] of [["R58M", SDK.adb, b], [SERIAL, "adb", b], [SERIAL, SDK.adb, EXPO_GO_BUILDS[58]!.ios]] as const) {
      assert.ok((await installAndroid(serial, adb, build, { dir, fetchFn, run: noRun }, () => undefined)) !== true, `${serial} ${adb} ${build.url}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a workspace's emulator is remembered beside its simulator", () => {
  const m = new DeviceMemory(null);
  m.set("alice", "demo", { udid: `avd:${AVD}`, name: "Medium Phone API 37.0" });
  assert.deepEqual(m.get("alice", "demo"), { udid: `avd:${AVD}`, name: "Medium Phone API 37.0" });
  m.set("alice", "other", { udid: "avd:-wipe-data", name: "x" });
  assert.equal(m.get("alice", "other"), null);
  assert.equal(parseRemembered(JSON.stringify({ workspaces: [{ key: "alice/x", udid: "avd:../../x", name: "x" }] })).size, 0);
});

// ---- the front's rules -------------------------------------------------------------------------------------------------------

test("the front passes on only the routes that show and drive the one emulator", () => {
  assert.deepEqual(route("GET", "/", SERIAL), { kind: "page" });
  assert.deepEqual(route("GET", "/api/devices", SERIAL), { kind: "devices" });
  assert.deepEqual(route("GET", "/_expo/static/js/web/index-abc123.js", SERIAL), { kind: "file", path: "/_expo/static/js/web/index-abc123.js" });
  assert.deepEqual(route("POST", "/vendor/serve-emu/api/tap", SERIAL), { kind: "serve-emu", path: "/api/tap" });
  assert.deepEqual(route("POST", "/vendor/serve-emu/api/screenshot", SERIAL), { kind: "serve-emu", path: "/api/screenshot" });
  assert.deepEqual(route("GET", `/vendor/serve-emu/api/foreground?device=${SERIAL}`, SERIAL), { kind: "serve-emu", path: "/api/foreground" });
  for (const [m, u] of [
    ["POST", "/vendor/serve-emu/api/apps/install"], ["POST", "/vendor/serve-emu/api/files/import"], ["POST", "/vendor/serve-emu/api/avds/start"], ["POST", "/vendor/serve-emu/api/avds/stop"],
    ["POST", "/vendor/serve-emu/api/devices/select"], ["POST", "/vendor/serve-emu/api/stream-mode"], ["POST", "/vendor/serve-emu/api/location"], ["GET", "/vendor/serve-emu/api/tap"],
    ["POST", "/vendor/serve-emu/api/devices"], ["GET", "/vendor/serve-emu/api/apps/icon?packageName=host.exp.exponent"], ["GET", "/vendor/serve-emu/api/screenshot"],
    ["GET", "/vendor/serve-emu/api/foreground?device=emulator-5556"], ["GET", `/vendor/serve-emu/api/foreground?device=${SERIAL}&device=emulator-5556`], ["POST", "/"], ["DELETE", "/api/devices"],
  ] as const) assert.deepEqual(route(m, u, SERIAL), { kind: "refused" }, `${m} ${u}`);
  for (const u of ["/index.html", "/_expo/static/css/../../../index.html", "/vendor/serve-sim/api", "/models/x.glb", "//evil.example/x", "/_expo/static/js/web/a b.js"]) assert.equal(route("GET", u, SERIAL).kind, "missing", u);
  assert.ok(!EMU_ROUTES.has("/api/apps/install") && !EMU_ROUTES.has("/api/files/import") && !EMU_ROUTES.has("/api/devices") && !EMU_ROUTES.has("/api/apps/icon"));
  // serve-emu's device list is asked by the front and cut to the one emulator: a phone on USB is never named to the page.
  assert.deepEqual(route("GET", "/vendor/serve-emu/api/devices", SERIAL), { kind: "emu-devices" });
  const listed = { ok: true, currentSerial: SERIAL, devices: [{ serial: "R58M123ABC", model: "SM-S928B", physical: true }, { serial: SERIAL, model: "sdk_gphone64_arm64", current: true }] };
  assert.deepEqual(oneDevice(listed, SERIAL), { ok: true, currentSerial: SERIAL, devices: [{ serial: SERIAL, model: "sdk_gphone64_arm64", current: true }] });
  for (const junk of [null, "x", { devices: "x" }, []]) assert.equal(oneDevice(junk, SERIAL), null, JSON.stringify(junk));
  assert.deepEqual(oneDevice({ devices: [null, 5, { serial: "emulator-5556" }] }, SERIAL), { ok: true, currentSerial: SERIAL, devices: [] });
  assert.ok(isClientFile("/favicon.ico") && !isClientFile("/_expo/static/css/x.map"));
  assert.equal(socketRoute("/vendor/serve-emu/ws", SERIAL), "serve-emu");
  assert.equal(socketRoute("/api/devices/ws", SERIAL), "devices");
  assert.equal(socketRoute("/api/argent-interactions/ws", SERIAL), "silent");
  assert.equal(socketRoute("/vendor/serve-emu/ws?device=emulator-5556", SERIAL), null);
  assert.equal(socketRoute("/vendor/serve-emu/webrtc", SERIAL), null);
});

test("a request is the front's own only by its Host, its site and its one cookie", () => {
  assert.ok(hostOk("127.0.0.1:4000", 4000));
  for (const h of ["localhost:4000", "127.0.0.1:4001", "evil.example:4000", undefined]) assert.ok(!hostOk(h, 4000), String(h));
  assert.ok(sameOrigin({ "sec-fetch-site": "same-origin" }, 4000) && sameOrigin({ "sec-fetch-site": "none" }, 4000) && sameOrigin({}, 4000) && sameOrigin({ origin: "http://127.0.0.1:4000" }, 4000));
  for (const h of [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "http://evil.example" }, { origin: "null" }]) assert.ok(!sameOrigin(h, 4000), JSON.stringify(h));
  const t = "A".repeat(43);
  assert.equal(tokenCookie(t), `oerba_emu=${t}; HttpOnly; SameSite=Strict; Path=/`);
  assert.equal(cookieToken(`a=b; oerba_emu=${t}`), t);
  for (const c of [`oerba_emu=${t}; oerba_emu=${t}`, "a=b", undefined, ""]) assert.equal(cookieToken(c), null, String(c));
  assert.ok(isToken(t) && !isToken(`${t}A`) && !isToken("A".repeat(42) + "+"));
});

test("the front is started with the serial and the AVD alone, and its page and list name only that emulator", () => {
  assert.deepEqual(frontArgs(SERIAL, AVD), [SERIAL, AVD]);
  assert.equal(frontArgs("R58M", AVD), null);
  assert.equal(frontArgs(SERIAL, "--inspect"), null);
  const page = configurePage("<div data-a='{{mount}}' data-p='{{platform}}' data-d='{{singleDevice}}' data-t='{{transport}}' data-s='{{hideSidebar}}' data-b='{{hideBootDevice}}'>{{singleDevice}}</div>", SERIAL);
  assert.equal(page, `<div data-a='' data-p='android' data-d='${SERIAL}' data-t='h264' data-s='true' data-b='true'>${SERIAL}</div>`);
  assert.equal(configurePage("x", "<script>"), null);
  assert.deepEqual(deviceList(SERIAL, "Medium Phone").emulators.map((e) => (e as { id: string }).id), [SERIAL]);
});

test("what the helper says is read held to its shape", () => {
  const t = "b".repeat(43);
  assert.deepEqual(readMessage({ type: "ready", port: 50000, token: t }), { type: "ready", port: 50000, token: t });
  for (const bad of [{ type: "ready", port: 80, token: t }, { type: "ready", port: 50000, token: "short" }, { type: "ready", port: "50000", token: t }, null, "ready", { type: "other" }]) assert.equal(readMessage(bad), null, JSON.stringify(bad));
  assert.deepEqual(readMessage({ type: "refused", what: "POST /vendor/serve-emu/api/apps/install\u001b[31m" }), { type: "refused", what: "POST /vendor/serve-emu/api/apps/install31m" });
  assert.equal((readMessage({ type: "failed", why: "x".repeat(500) }) as { why: string }).why.length, 120);
});

// ---- the staged front, forked under Node: its gate, before any device is asked anything -------------------------------------

const STAGED = path.join("dist", "resources", "serve-emu", "oerba", "front.mjs");

function ask(port: number, p: string, headers: Record<string, string> = {}, method = "GET"): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path: p, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    r.on("error", reject);
    r.end();
  });
}

test("the staged front listens on loopback, hands its token over its channel alone, and refuses all but its page's own requests", { skip: !existsSync(STAGED) && "the build staged no front" }, async () => {
  // No SDK on PATH: the gate is asked, and nothing that would reach a device.
  const child = fork(STAGED, [SERIAL, AVD], { env: { PATH: "/usr/bin:/bin", HOME: tmpdir() }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  let printed = "";
  child.stdout?.on("data", (c: Buffer) => { printed += c.toString(); });
  child.stderr?.on("data", (c: Buffer) => { printed += c.toString(); });
  const refused: string[] = [];
  try {
    const ready = await new Promise<{ port: number; token: string }>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`the front did not start: ${printed}`)), 20_000);
      child.on("message", (raw) => { const m = readMessage(raw); if (m?.type === "ready") { clearTimeout(t); resolve(m); } else if (m?.type === "refused") refused.push(m.what); else if (m?.type === "failed") { clearTimeout(t); reject(new Error(m.why)); } });
      child.on("exit", (c) => { clearTimeout(t); reject(new Error(`the front exited ${c}: ${printed}`)); });
    });
    const { port, token } = ready;
    assert.ok(isToken(token));
    assert.ok(!printed.includes(token), "the token is never printed");
    assert.equal((await ask(port, "/")).status, 401);
    assert.equal((await ask(port, `/?token=${"A".repeat(43)}`)).status, 401);
    const set = await ask(port, `/?token=${token}`);
    assert.equal(set.status, 302);
    assert.deepEqual(set.headers["set-cookie"], [tokenCookie(token)]);
    assert.equal(set.headers["location"], "/");
    const c = { cookie: `oerba_emu=${token}` };
    const page = await ask(port, "/", c);
    assert.equal(page.status, 200);
    assert.ok(page.body.includes(SERIAL) && !/\{\{[A-Za-z]+\}\}/.test(page.body), "the page is set for this emulator, every placeholder replaced");
    assert.equal((await ask(port, "/", { ...c, host: `localhost:${port}` })).status, 421);
    assert.equal((await ask(port, "/api/devices", { ...c, "sec-fetch-site": "cross-site" })).status, 401);
    assert.equal((await ask(port, "/vendor/serve-emu/api/foreground", { authorization: `Bearer ${token}` })).status, 401, "serve-emu's own token form is not the front's");
    const list = await ask(port, "/api/devices", c);
    assert.equal(list.status, 200);
    assert.deepEqual(JSON.parse(list.body), JSON.parse(JSON.stringify(deviceList(SERIAL, "Medium Phone API 37.0"))));
    assert.equal((await ask(port, "/vendor/serve-emu/api/apps/install", c, "POST")).status, 403);
    assert.equal((await ask(port, "/vendor/serve-emu/api/foreground?device=emulator-5556", c)).status, 403);
    assert.equal((await ask(port, "/index.html", c)).status, 404);
    assert.equal((await ask(port, "/_expo/static/css/../../../../etc/passwd", c)).status, 404);
    assert.deepEqual(refused.sort(), ["GET /vendor/serve-emu/api/foreground", "POST /vendor/serve-emu/api/apps/install"]);
  } finally {
    const gone = new Promise((r) => child.once("exit", r));
    child.send({ type: "stop" });
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});
