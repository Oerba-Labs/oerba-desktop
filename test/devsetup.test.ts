import { test } from "node:test";
import assert from "node:assert/strict";
import { agentPrompt, androidSteps, COMMAND_MAX, iosSteps, isSdkPath, isSetupAction, platformView, promptCounts, STEP_IDS, type Facts } from "../src/devsetup/steps";
import { findSdk, parseRuntimes, probeAndroid, probeIos, type Disk, type ProbeDeps } from "../src/devsetup/probe";
import { checkedWords, DevSetup, type SetupBar, type SetupHooks } from "../src/devsetup/controller";
import type { Runner } from "../src/sim/run";

const NOTHING: Facts = {
  ios: { xcode: null, ready: false, runtime: null, iphone: false, iphoneType: null },
  android: { studio: false, sdk: null, tools: false, licences: false, api: null, image: false, avd: false, cmdline: false, brew: false },
};
// The owner's Mac on 1 Dec 2026: Xcode ready with iPhones; Android Studio installed, its first run not yet done; Homebrew.
const OWNERS: Facts = {
  ios: { xcode: "Xcode.app", ready: true, runtime: "com.apple.CoreSimulator.SimRuntime.iOS-27-0", iphone: true, iphoneType: { id: "com.apple.CoreSimulator.SimDeviceType.iPhone-18", name: "iPhone 18" } },
  android: { ...NOTHING.android, studio: true, brew: true },
};
const ANDROID_DONE: Facts["android"] = { studio: true, sdk: "~/Library/Android/sdk", tools: true, licences: true, api: 36, image: true, avd: true, cmdline: true, brew: true };

test("from nothing, each platform's first step is next and the rest wait; Oerba's Expo Go is shown and not counted", () => {
  const ios = platformView("ios", NOTHING);
  assert.deepEqual([ios.done, ios.total, ios.ready, ios.next], [0, 4, false, "Xcode"]);
  assert.deepEqual(ios.steps.map((s) => s.status), ["next", "waiting", "waiting", "waiting", "oerba"]);
  assert.deepEqual(ios.steps.map((s) => s.who), ["you", "you", "either", "either", "oerba"]);
  const android = platformView("android", NOTHING);
  assert.deepEqual([android.done, android.total, android.ready, android.next], [0, 4, false, "Android Studio"]);
  assert.equal(android.steps.at(-1)?.id, "android-expo-go");
});

test("the owner's Mac: iOS ready; Android at its first run, which is the owner's own", () => {
  assert.equal(platformView("ios", OWNERS).ready, true);
  const a = platformView("android", OWNERS);
  assert.deepEqual([a.done, a.total, a.next], [1, 4, "The Android SDK and its licences"]);
  const sdk = a.steps.find((s) => s.id === "sdk");
  assert.equal(sdk?.who, "you");
  assert.equal(sdk?.command, null);
  assert.equal(sdk?.open, "android-studio");
  assert.equal(platformView("android", { ...OWNERS, android: ANDROID_DONE }).ready, true);
});

test("a step's command is only this file's words and values held to their shape", () => {
  const ios = iosSteps(OWNERS.ios);
  assert.equal(ios.find((s) => s.id === "iphone")?.command, 'xcrun simctl create "iPhone 18" com.apple.CoreSimulator.SimDeviceType.iPhone-18 com.apple.CoreSimulator.SimRuntime.iOS-27-0');
  assert.equal(ios.find((s) => s.id === "ios-platform")?.command, "xcodebuild -downloadPlatform iOS");
  assert.equal(ios.find((s) => s.id === "xcode-ready")?.command, "sudo xcode-select -s /Applications/Xcode.app && sudo xcodebuild -license accept && sudo xcodebuild -runFirstLaunch");
  // A name or type of another shape makes no command: Xcode's own window is offered instead.
  for (const bad of [{ id: "com.apple.CoreSimulator.SimDeviceType.iPhone-18", name: 'iPhone"; rm -rf ~; "' }, { id: "com.apple.CoreSimulator.SimDeviceType.iPhone-18 --x", name: "iPhone 18" }, { id: "x", name: "iPhone" }]) {
    const st = iosSteps({ ...OWNERS.ios, iphone: false, iphoneType: bad }).find((s) => s.id === "iphone");
    assert.equal(st?.command, null, JSON.stringify(bad));
    assert.equal(st?.open, "xcode");
  }
  assert.equal(iosSteps({ ...OWNERS.ios, iphone: false, runtime: "com.apple.CoreSimulator.SimRuntime.iOS-27-0;id" }).find((s) => s.id === "iphone")?.command, null);
  // An Xcode of an odd name is not put in the command; Xcode-beta's is, and one with a space is quoted.
  assert.match(iosSteps({ ...NOTHING.ios, xcode: "Xcode'$(id).app" }).find((s) => s.id === "xcode-ready")?.command ?? "", /-s \/Applications\/Xcode\.app &&/);
  assert.match(iosSteps({ ...NOTHING.ios, xcode: "Xcode-beta.app" }).find((s) => s.id === "xcode-ready")?.command ?? "", /-s \/Applications\/Xcode-beta\.app &&/);
  assert.match(iosSteps({ ...NOTHING.ios, xcode: "Xcode 27.app" }).find((s) => s.id === "xcode-ready")?.command ?? "", /-s '\/Applications\/Xcode 27\.app' &&/);
});

test("Android's commands name the SDK's own tools, and only with them; Homebrew's only where it is", () => {
  const withTools = androidSteps({ ...ANDROID_DONE, image: false, avd: false, api: 36 });
  assert.equal(withTools.find((s) => s.id === "image")?.command, '~/Library/Android/sdk/cmdline-tools/latest/bin/sdkmanager "system-images;android-36;google_apis_playstore;arm64-v8a"');
  assert.equal(withTools.find((s) => s.id === "emulator")?.command, '~/Library/Android/sdk/cmdline-tools/latest/bin/avdmanager create avd -n Oerba_Pixel -d pixel_9 -k "system-images;android-36;google_apis_playstore;arm64-v8a"');
  const noTools = androidSteps({ ...ANDROID_DONE, image: false, avd: false, cmdline: false });
  for (const id of ["image", "emulator"]) {
    assert.equal(noTools.find((s) => s.id === id)?.command, null);
    assert.equal(noTools.find((s) => s.id === id)?.open, "android-studio");
  }
  assert.equal(androidSteps({ ...NOTHING.android, brew: true })[0]?.command, "brew install --cask android-studio");
  assert.equal(androidSteps(NOTHING.android)[0]?.command, null);
  // The newest platform names the image; none known, Android 36.
  assert.match(androidSteps({ ...ANDROID_DONE, image: false, api: 37 }).find((s) => s.id === "image")?.command ?? "", /android-37;/);
  assert.match(androidSteps({ ...ANDROID_DONE, image: false, api: null }).find((s) => s.id === "image")?.command ?? "", /android-36;/);
  assert.match(androidSteps({ ...ANDROID_DONE, image: false, api: 5 }).find((s) => s.id === "image")?.command ?? "", /android-36;/);
  // An SDK with a space is quoted; one of another shape makes no command.
  assert.match(androidSteps({ ...ANDROID_DONE, sdk: "/Volumes/Big Disk/sdk", image: false }).find((s) => s.id === "image")?.command ?? "", /^'\/Volumes\/Big Disk\/sdk\/cmdline-tools\/latest\/bin\/sdkmanager' "/);
  for (const sdk of ["/x/$(id)", "~/../../etc", "relative/sdk", "/x/`id`", "/x/a;b", "/x/\nb"]) {
    assert.equal(isSdkPath(sdk), false, sdk);
    assert.equal(androidSteps({ ...ANDROID_DONE, sdk, image: false }).find((s) => s.id === "image")?.command, null, sdk);
  }
});

test("every command is shown whole: at the longest values the Mac may give, none is past what the bar shows", () => {
  const long = `/Volumes/${"a b".repeat(66)}/sdk`;
  assert.equal(isSdkPath(long), true);
  const atMost = (sdk: string): number => Math.max(...[
    ...iosSteps({ xcode: `Xcode${"x y".repeat(13)}.app`, ready: false, runtime: "com.apple.CoreSimulator.SimRuntime.iOS-999-999-999", iphone: false, iphoneType: { id: `com.apple.CoreSimulator.SimDeviceType.iPhone-${"9".repeat(40)}`, name: "i".repeat(40) } }),
    ...androidSteps({ ...ANDROID_DONE, sdk, image: false, avd: false, api: 99 }),
  ].map((st) => st.command?.length ?? 0));
  // An SDK path of 200 characters is put into the commands, and they fit; a longer one is not, and Android Studio's way is shown.
  assert.ok(atMost(long.slice(0, 200)) <= COMMAND_MAX, String(atMost(long.slice(0, 200))));
  const over = androidSteps({ ...ANDROID_DONE, sdk: long, image: false, avd: false });
  for (const id of ["image", "emulator"]) {
    assert.equal(over.find((st) => st.id === id)?.command, null, id);
    assert.equal(over.find((st) => st.id === id)?.open, "android-studio", id);
  }
});

test("the agent's prompt: what is left, in order, the person's own marked to stop at, never sudo", () => {
  const p = agentPrompt(OWNERS, ["ios", "android"]);
  assert.doesNotMatch(p, /\niOS\n/, "iOS is ready: nothing of it");
  assert.match(p, /\nAndroid\n1\. MINE: The Android SDK and its licences\..*stop here and tell me\.\n2\. MINE: An Android system image\./);
  assert.match(p, /Never use sudo, and install nothing that is not on this list\. Tell me what you ran\.$/);
  const fresh = agentPrompt(NOTHING, ["ios"]);
  assert.match(fresh, /1\. MINE: Xcode\./);
  assert.match(fresh, /2\. MINE: Xcode chosen, its licence accepted\./);
  assert.match(fresh, /3\. The iOS platform:\n   xcodebuild -downloadPlatform iOS/);
  assert.doesNotMatch(fresh, /Android/);
  // The only sudo is in the closing rule: the person's own step is named, never given as a command.
  for (const line of fresh.split("\n")) if (/sudo/.test(line)) assert.match(line, /^Never use sudo/);
  assert.doesNotMatch(agentPrompt(NOTHING, ["ios", "android"]), /Expo Go/);
  assert.equal(agentPrompt({ ios: OWNERS.ios, android: ANDROID_DONE }, ["ios", "android"]), "Nothing is left to set up on this Mac for Oerba's dev panel.");
  assert.deepEqual(promptCounts(OWNERS, ["ios", "android"]), { left: 3, mine: 3 });
  assert.deepEqual(promptCounts({ ...OWNERS, android: { ...ANDROID_DONE, image: false, avd: false } }, ["android"]), { left: 2, mine: 0 });
});

test("the bar's words for Set up are a fixed list and step ids", () => {
  for (const ok of ["setup-ios", "setup-check", "setup-copy-agent", "copy:ios-platform", "open:studio", ...STEP_IDS.map((i) => `copy:${i}`)]) assert.ok(isSetupAction(ok), ok);
  for (const bad of ["", "setup", "copy:", "copy:xcode ", "copy:../x", "open:https://x", "run:xcode", "COPY:xcode", 5, null, "setup-ios\n"]) assert.equal(isSetupAction(bad), false, JSON.stringify(bad));
});

// ---- the checks -------------------------------------------------------------------------------------------------------------

const RUNTIMES = JSON.stringify({ runtimes: [
  { identifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-5", isAvailable: true, supportedDeviceTypes: [{ identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17", name: "iPhone 17", productFamily: "iPhone" }] },
  { identifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-0", isAvailable: true, supportedDeviceTypes: [
    { identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro", name: "iPhone 17 Pro", productFamily: "iPhone" },
    { identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro", name: "iPhone 18 Pro", productFamily: "iPhone" },
    { identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-18", name: "iPhone 18", productFamily: "iPhone" },
    { identifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro", name: "iPad Pro", productFamily: "iPad" },
  ] },
  { identifier: "com.apple.CoreSimulator.SimRuntime.iOS-28-0", isAvailable: false, supportedDeviceTypes: [] },
  { identifier: "com.apple.CoreSimulator.SimRuntime.watchOS-12-0", isAvailable: true },
] });
const DEVICES = JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [{ udid: "265CBECB-2CF9-4E96-A149-C2CAEFC1AE27", isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-18", state: "Shutdown", name: "iPhone 18" }] } });

test("the newest available iOS runtime, and the newest plain iPhone it supports", () => {
  assert.deepEqual(parseRuntimes(RUNTIMES), { runtime: "com.apple.CoreSimulator.SimRuntime.iOS-27-0", iphoneType: { id: "com.apple.CoreSimulator.SimDeviceType.iPhone-18", name: "iPhone 18" } });
  for (const junk of ["", "x", "null", "{}", '{"runtimes":5}', '{"runtimes":[{"identifier":"com.apple.CoreSimulator.SimRuntime.iOS-27-0; x","isAvailable":true}]}']) assert.deepEqual(parseRuntimes(junk), { runtime: null, iphoneType: null }, junk);
});

const recorder = (answers: Record<string, { code: number; stdout: string }>): { run: Runner; calls: string[] } => {
  const calls: string[] = [];
  return { calls, run: async (file, args) => { const c = [file, ...args].join(" "); calls.push(c); return answers[c] ?? { code: 1, stdout: "" }; } };
};
const disk = (dirs: string[], files: string[], lists: Record<string, string[]> = {}): Disk => ({
  isDir: async (p) => dirs.includes(p), isFile: async (p) => files.includes(p), list: async (p) => lists[p] ?? [],
});
const deps = (run: Runner, d: Disk, env: Record<string, string> = {}): ProbeDeps => ({ run, disk: d, home: "/Users/someone", env });

test("iOS's checks: fixed programs only; the Command Line Tools alone are not an Xcode, and nothing more is asked", async () => {
  const clt = recorder({ "/usr/bin/xcode-select -p": { code: 0, stdout: "/Library/Developer/CommandLineTools\n" } });
  const f = await probeIos(deps(clt.run, disk([], [], { "/Applications": ["Safari.app"] })));
  assert.deepEqual(f, { xcode: null, ready: false, runtime: null, iphone: false, iphoneType: null });
  assert.deepEqual(clt.calls, ["/usr/bin/xcode-select -p"]);

  const full = recorder({
    "/usr/bin/xcode-select -p": { code: 0, stdout: "/Applications/Xcode.app/Contents/Developer\n" },
    "/usr/bin/xcodebuild -license check": { code: 0, stdout: "" },
    "/usr/bin/xcodebuild -checkFirstLaunchStatus": { code: 0, stdout: "" },
    "/usr/bin/xcrun simctl list runtimes --json": { code: 0, stdout: RUNTIMES },
    "/usr/bin/xcrun simctl list devices --json": { code: 0, stdout: DEVICES },
  });
  const g = await probeIos(deps(full.run, disk([], [], { "/Applications": ["Xcode-beta.app", "Xcode.app", "Xcode\"x.app"] })));
  assert.deepEqual(g, { xcode: "Xcode.app", ready: true, runtime: "com.apple.CoreSimulator.SimRuntime.iOS-27-0", iphone: true, iphoneType: { id: "com.apple.CoreSimulator.SimDeviceType.iPhone-18", name: "iPhone 18" } });
  assert.deepEqual(full.calls, ["/usr/bin/xcode-select -p", "/usr/bin/xcodebuild -license check", "/usr/bin/xcodebuild -checkFirstLaunchStatus", "/usr/bin/xcrun simctl list runtimes --json", "/usr/bin/xcrun simctl list devices --json"]);

  // The licence not accepted: not ready, and simctl is not asked.
  const unlicensed = recorder({ "/usr/bin/xcode-select -p": { code: 0, stdout: "/Applications/Xcode.app/Contents/Developer\n" }, "/usr/bin/xcodebuild -checkFirstLaunchStatus": { code: 0, stdout: "" } });
  assert.equal((await probeIos(deps(unlicensed.run, disk([], [])))).ready, false);
  assert.ok(!unlicensed.calls.some((c) => c.includes("simctl")));
});

test("Android's checks read files alone: Android Studio, the SDK where the environment or Android Studio put it, its parts, an emulator", async () => {
  const H = "/Users/someone";
  const SDK = `${H}/Library/Android/sdk`;
  assert.deepEqual(await probeAndroid(deps(async () => { throw new Error("no program is run"); }, disk([], []))), { studio: false, sdk: null, tools: false, licences: false, api: null, image: false, avd: false, cmdline: false, brew: false });
  const d = disk(
    ["/Applications/Android Studio.app", SDK, `${SDK}/system-images/android-36/google_apis_playstore/arm64-v8a`],
    ["/opt/homebrew/bin/brew", `${SDK}/platform-tools/adb`, `${SDK}/emulator/emulator`, `${SDK}/licenses/android-sdk-license`, `${SDK}/cmdline-tools/latest/bin/sdkmanager`, `${SDK}/cmdline-tools/latest/bin/avdmanager`],
    { [`${SDK}/platforms`]: ["android-35", "android-36", "android-36-ext19", "junk"], [`${SDK}/system-images`]: ["android-36"], [`${SDK}/system-images/android-36`]: ["google_apis_playstore"], [`${H}/.android/avd`]: ["Pixel_9.avd", "Pixel_9.ini"] },
  );
  assert.deepEqual(await probeAndroid(deps(async () => { throw new Error("no program is run"); }, d)), ANDROID_DONE);
  // ANDROID_HOME is used when it is a folder; a relative one, or one of another shape, is not.
  assert.deepEqual(await findSdk(deps(async () => ({ code: 1, stdout: "" }), disk(["/opt/sdk", SDK], []), { ANDROID_HOME: "/opt/sdk" })), { abs: "/opt/sdk", shown: "/opt/sdk" });
  assert.deepEqual(await findSdk(deps(async () => ({ code: 1, stdout: "" }), disk(["sdk", SDK], []), { ANDROID_HOME: "sdk" })), { abs: SDK, shown: "~/Library/Android/sdk" });
  assert.deepEqual(await findSdk(deps(async () => ({ code: 1, stdout: "" }), disk(["/opt/$(x)", SDK], []), { ANDROID_HOME: "/opt/$(x)" })), { abs: SDK, shown: "~/Library/Android/sdk" });
});

// ---- the controller -----------------------------------------------------------------------------------------------------------

function harness(facts: Facts, shown = true): { ctl: DevSetup; drawn: SetupBar[]; copied: string[]; opened: string[]; started: number; hidden: number; probes: number; setShown(v: boolean): void } {
  const h = { drawn: [] as SetupBar[], copied: [] as string[], opened: [] as string[], started: 0, hidden: 0, probes: 0, inSight: shown };
  const hooks: SetupHooks = {
    probe: async () => { h.probes++; return facts; },
    show: (b) => { h.drawn.push(b); },
    hide: () => { h.hidden++; },
    shown: () => h.inSight,
    copy: (t) => { h.copied.push(t); },
    open: (t) => { h.opened.push(t); },
    startDevice: () => { h.started++; },
    hasDevice: () => false,
  };
  const ctl = new DevSetup(hooks, 20);
  return { ctl, get drawn() { return h.drawn; }, get copied() { return h.copied; }, get opened() { return h.opened; }, get started() { return h.started; }, get hidden() { return h.hidden; }, get probes() { return h.probes; }, setShown: (v) => { h.inSight = v; } };
}
const settle = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("Set up opens checking, draws what was read, and copies and opens only a step's own", async () => {
  const t = harness(OWNERS);
  t.ctl.open("android");
  assert.equal(t.drawn[0]?.checked, "Checking…");
  await settle();
  const last = t.drawn.at(-1);
  assert.equal(last?.view, "android");
  assert.equal(last?.android.next, "The Android SDK and its licences");
  t.ctl.act("copy:ios-platform");
  assert.deepEqual(t.copied, ["xcodebuild -downloadPlatform iOS"]);
  assert.equal(t.drawn.at(-1)?.copied, "ios-platform");
  t.ctl.act("copy:sdk");   // the person's own step has no command: nothing is copied
  assert.equal(t.copied.length, 1);
  t.ctl.act("open:sdk");
  t.ctl.act("open:xcode");
  assert.deepEqual(t.opened, ["android-studio", "app-store-xcode"]);
  for (const bad of ["copy:nothing", "open:../x", "rm -rf", "setup-nowhere"]) t.ctl.act(bad);
  assert.equal(t.copied.length, 1);
  assert.equal(t.opened.length, 2);
  // From Android's steps, the prompt is Android's alone.
  t.ctl.act("setup-agent");
  assert.equal(t.drawn.at(-1)?.view, "agent");
  t.ctl.act("setup-copy-agent");
  assert.match(t.copied.at(-1) ?? "", /^Set up this Mac.*\n\nAndroid\n/s);
  assert.doesNotMatch(t.copied.at(-1) ?? "", /\niOS\n/);
  // Start, once iOS is ready: Set up goes, and the panel starts a device.
  t.ctl.act("setup-start");
  assert.equal(t.started, 1);
  assert.equal(t.hidden, 1);
  assert.equal(t.ctl.isActive, false);
  t.ctl.act("copy:ios-platform");   // gone: nothing more
  assert.equal(t.copied.length, 2);
});

test("Start does nothing while iOS is not ready", async () => {
  const t = harness(NOTHING);
  t.ctl.open();
  await settle();
  t.ctl.act("setup-start");
  assert.equal(t.started, 0);
  assert.equal(t.ctl.isActive, true);
  t.ctl.close();
});

test("the checks go on every few seconds while in sight, pause out of sight, and resume", async () => {
  const t = harness(OWNERS);
  t.ctl.open();
  await settle(70);
  const seen = t.probes;
  assert.ok(seen >= 2, `checked ${seen} times`);
  t.setShown(false);
  const paused = t.probes;
  await settle(80);
  assert.equal(t.probes, paused, "out of sight, no more checks, not even the one a timer had set");
  t.setShown(true);
  t.ctl.resume();
  await settle(50);
  assert.ok(t.probes > paused);
  t.ctl.forget();
  const after = t.probes;
  await settle(60);
  assert.equal(t.probes, after, "forgotten, no more checks");
  assert.equal(checkedWords(3_000), "Checked a moment ago");
  assert.equal(checkedWords(42_000), "Checked 42 seconds ago");
});
