import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { appContainer, EXPO_GO_BUILDS, isCarried, manifestSdk, parseVersion, planExpoGo, type Build } from "../src/sim/expogo";
import { copyChecked, download, installIos, readSdk, type FetchBytes, type FetchManifest } from "../src/sim/expogo-get";
import { openInSimulator, type ExpoGoDeps, type Runner } from "../src/sim/run";

const UDID = "265CBECB-2CF9-4E96-A149-C2CAEFC1AE27";
const HOME = "/Users/someone";

test("every carried build is Expo's, at its releases on GitHub, with a size and a digest", () => {
  assert.ok(Object.keys(EXPO_GO_BUILDS).length >= 1);
  for (const [sdk, b] of Object.entries(EXPO_GO_BUILDS)) {
    for (const build of [b.ios, b.android]) {
      assert.ok(isCarried(build), JSON.stringify(build));
      assert.equal(parseVersion(build.version)?.[0], Number(sdk), "a build's major version is its SDK");
    }
    assert.match(b.ios.url, /\.tar\.gz$/);
    assert.match(b.android.url, /\.apk$/);
  }
  for (const bad of [
    { version: "58.0.7", url: "https://example.com/Expo-Go-58.0.7/Expo-Go-58.0.7.tar.gz", size: 1, sha256: "a".repeat(64) },
    { version: "58.0.7", url: "http://github.com/expo/expo-go-releases/releases/download/Expo-Go-58.0.7/Expo-Go-58.0.7.tar.gz", size: 1, sha256: "a".repeat(64) },
    { version: "58.0.7", url: "https://github.com/expo/expo-go-releases/releases/download/Expo-Go-58.0.7/Expo-Go-58.0.7.tar.gz", size: 1, sha256: "A".repeat(64) },
    { version: "58.0.6", url: "https://github.com/expo/expo-go-releases/releases/download/Expo-Go-58.0.7/Expo-Go-58.0.7.tar.gz", size: 1, sha256: "a".repeat(64) },
    { version: "58.0.7", url: "https://github.com/expo/expo-go-releases/releases/download/Expo-Go-58.0.7/Expo-Go-58.0.7.tar.gz", size: 0, sha256: "a".repeat(64) },
  ]) assert.equal(isCarried(bad), false, JSON.stringify(bad));
});

test("a manifest names its SDK, and nothing else is taken from it", () => {
  assert.equal(manifestSdk(JSON.stringify({ runtimeVersion: "exposdk:58.0.0", extra: { expoClient: { sdkVersion: "58.0.0" } } })), 58);
  assert.equal(manifestSdk(JSON.stringify({ runtimeVersion: "exposdk:58.0.0" })), 58);
  assert.equal(manifestSdk(JSON.stringify({ extra: { expoClient: { sdkVersion: "57.0.0" } } })), 57);
  for (const junk of ["", "x", "[]", "null", "{}", JSON.stringify({ runtimeVersion: "exposdk:58.0.0", extra: { expoClient: { sdkVersion: "57.0.0" } } }),
    JSON.stringify({ runtimeVersion: "exposdk:58.0.0; rm" }), JSON.stringify({ runtimeVersion: "1.0.0" }), JSON.stringify({ runtimeVersion: "exposdk:5.0.0" }), JSON.stringify({ runtimeVersion: 58 }),
    JSON.stringify({ runtimeVersion: "exposdk:58.0.0", pad: "x".repeat(1_000_001) })]) assert.equal(manifestSdk(junk), null, junk.slice(0, 80));
});

test("what to do before opening: open, put Expo Go in, or say why not", () => {
  assert.deepEqual(planExpoGo("58.0.7", 58), { kind: "open" });
  assert.deepEqual(planExpoGo("58.0.1", 58), { kind: "open" }, "any 58 runs SDK 58");
  assert.deepEqual(planExpoGo(null, 58), { kind: "install", sdk: 58, build: EXPO_GO_BUILDS[58]?.ios, replacing: false });
  assert.deepEqual(planExpoGo("57.0.9", 58), { kind: "install", sdk: 58, build: EXPO_GO_BUILDS[58]?.ios, replacing: true });
  assert.deepEqual(planExpoGo("unknown", 58), { kind: "open" }, "one that could not be read is not replaced on a guess");
  assert.deepEqual(planExpoGo(null, 61), { kind: "unknown-sdk", sdk: 61 });
  assert.deepEqual(planExpoGo("58.0.7", 61), { kind: "unknown-sdk", sdk: 61 });
  assert.deepEqual(planExpoGo("58.0.7", null), { kind: "open" }, "as before 0.9.0");
  assert.deepEqual(planExpoGo(null, null), { kind: "missing" });
  assert.deepEqual(planExpoGo(null, 58, {}), { kind: "unknown-sdk", sdk: 58 });
  // An SDK that is a name on Object's prototype is not a build.
  assert.deepEqual(planExpoGo(null, Number("constructor"), EXPO_GO_BUILDS), { kind: "missing" });
});

test("Expo Go's Info.plist is read only inside that device's own folder", () => {
  const ok = `${HOME}/Library/Developer/CoreSimulator/Devices/${UDID}/data/Containers/Bundle/Application/AAAA/Expo Go.app`;
  assert.equal(appContainer(`${ok}\n`, HOME, UDID), ok);
  assert.equal(appContainer(`${ok}\n`, `${HOME}/`, UDID.toLowerCase()), ok);
  for (const bad of [
    `${HOME}/Library/Developer/CoreSimulator/Devices/6F6F6F6F-0000-4000-8000-6F6F6F6F6F6F/data/x/Expo Go.app`,
    `${HOME}/Library/Developer/CoreSimulator/Devices/${UDID}/../../../../etc/x.app`,
    `/etc/Expo Go.app`, `${ok}/Info.plist`, `${ok}\n/x.app`, "", `${HOME}/Library/Developer/CoreSimulator/Devices/${UDID}x/a.app`,
  ]) assert.equal(appContainer(bad, HOME, UDID), null, bad);
});

// ---- the download, against a stand-in fetch, into a folder of the test's own -----------------------------------------------

const bytes = Buffer.from("an Expo Go build, as a test has it ".repeat(200));
const buildOf = (content: Buffer, version = "58.0.7"): Build => ({ version, url: `https://github.com/expo/expo-go-releases/releases/download/Expo-Go-${version}/Expo-Go-${version}.tar.gz`, size: content.length, sha256: createHash("sha256").update(content).digest("hex") });
const serving = (content: Buffer, status = 200): { fetchFn: FetchBytes; asked: string[] } => {
  const asked: string[] = [];
  return { asked, fetchFn: async (url) => { asked.push(url); return { status, body: (async function* () { for (let i = 0; i < content.length; i += 1000) yield content.subarray(i, i + 1000); })() }; } };
};
const folder = (): string => mkdtempSync(path.join(tmpdir(), "oerba-expogo-test-"));
const noRun: Runner = async () => { throw new Error("no program is run"); };

test("a download is kept only at the carried size and digest, and earlier versions go", async () => {
  const dir = folder();
  try {
    writeFileSync(path.join(dir, "Expo-Go-57.0.9.tar.gz"), "old");
    writeFileSync(path.join(dir, "notes.txt"), "the person's");
    const b = buildOf(bytes);
    const seen: number[] = [];
    const s = serving(bytes);
    const got = await download(b, { dir, fetchFn: s.fetchFn, run: noRun }, (pc) => seen.push(pc));
    assert.deepEqual(got, { file: path.join(dir, "Expo-Go-58.0.7.tar.gz") });
    assert.deepEqual(s.asked, [b.url]);
    assert.equal(seen.at(-1), 100);
    assert.deepEqual(readdirSync(dir).sort(), ["Expo-Go-58.0.7.tar.gz", "notes.txt"]);
    // A copy is checked as it is made: the kept build's is good; one changed after it was kept is not, nor is a missing one.
    const kept = path.join(dir, "Expo-Go-58.0.7.tar.gz");
    assert.equal(await copyChecked(kept, path.join(dir, "copy-1"), b), true);
    assert.deepEqual(readFileSync(path.join(dir, "copy-1")), bytes);
    assert.equal(statSync(path.join(dir, "copy-1")).mode & 0o777, 0o600);
    writeFileSync(kept, Buffer.concat([bytes.subarray(1), Buffer.from("x")]));
    assert.equal(await copyChecked(kept, path.join(dir, "copy-2"), b), false);
    writeFileSync(kept, Buffer.concat([bytes, Buffer.from("x")]));
    assert.equal(await copyChecked(kept, path.join(dir, "copy-3"), b), false, "one byte more");
    assert.equal(await copyChecked(path.join(dir, "none"), path.join(dir, "copy-4"), b), false);
    // It never writes over a file that is there.
    assert.equal(await copyChecked(path.join(dir, "copy-1"), path.join(dir, "notes.txt"), b), false);
    assert.equal(readFileSync(path.join(dir, "notes.txt"), "utf8"), "the person's");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a download of other bytes, more bytes, fewer bytes, or a refusal keeps nothing", async () => {
  const b = buildOf(bytes);
  const other = Buffer.from(bytes);
  other[10] = 0;
  for (const [what, content, status, why] of [
    ["other bytes", other, 200, /not Expo's build/], ["more bytes", Buffer.concat([bytes, Buffer.from("!")]), 200, /larger than Expo's build/],
    ["fewer bytes", bytes.subarray(0, bytes.length - 5), 200, /stopped short/], ["a refusal", bytes, 404, /answered 404/],
  ] as const) {
    const dir = folder();
    try {
      const got = await download(b, { dir, fetchFn: serving(content as Buffer, status).fetchFn, run: noRun }, () => undefined);
      assert.ok("why" in got && (why as RegExp).test(got.why), `${what}: ${JSON.stringify(got)}`);
      assert.deepEqual(readdirSync(dir), [], what);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // A build this app does not carry is not fetched at all.
  const s = serving(bytes);
  const got = await download({ ...b, url: "https://example.com/x.tar.gz" }, { dir: folder(), fetchFn: s.fetchFn, run: noRun }, () => undefined);
  assert.ok("why" in got);
  assert.deepEqual(s.asked, []);
});

test("a download that cannot be written is said, not thrown", async () => {
  const dir = folder();
  try {
    const b = buildOf(bytes);
    mkdirSync(path.join(dir, "Expo-Go-58.0.7.tar.gz.part"));
    const got = await download(b, { dir, fetchFn: serving(bytes).fetchFn, run: noRun }, () => undefined);
    assert.deepEqual(got, { why: "the download could not be written to this Mac's disk" });
    assert.equal(existsSync(path.join(dir, "Expo-Go-58.0.7.tar.gz")), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an install unpacks the checked build into a folder of its own, installs it into the one device, and removes the copy", async () => {
  const dir = folder();
  try {
    const b = buildOf(bytes);
    const calls: string[][] = [];
    const run: Runner = async (file, args) => { calls.push([file, ...args]); if (file === "/usr/bin/tar") assert.ok(existsSync(args[3] as string), "unpacked into a folder made for it"); return { code: 0, stdout: "" }; };
    assert.equal(await installIos(UDID, b, { dir, fetchFn: serving(bytes).fetchFn, run }, () => undefined), true);
    assert.equal(calls.length, 2);
    const [tar, install] = calls as [string[], string[]];
    const esc = dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.deepEqual(tar.slice(0, 2), ["/usr/bin/tar", "-xzf"]);
    assert.match(tar[2] ?? "", new RegExp(`^${esc}/unpack-[^/]+/build\\.tar\\.gz$`), "the copy checked as it was made is what is unpacked");
    assert.equal(tar[3], "-C");
    assert.match(tar[4] ?? "", new RegExp(`^${esc}/unpack-[^/]+/Expo Go\\.app$`));
    assert.equal(path.dirname(tar[2] ?? ""), path.dirname(tar[4] ?? ""));
    assert.deepEqual(install.slice(0, 4), ["/usr/bin/xcrun", "simctl", "install", UDID]);
    assert.equal(install[4], tar[4]);
    assert.deepEqual(readdirSync(dir), ["Expo-Go-58.0.7.tar.gz"], "the unpacked copy is gone");
    // The kept build is used the next time, and nothing is fetched; a folder a crash left is removed, and nothing else.
    mkdirSync(path.join(dir, "unpack-AbC123", "Expo Go.app"), { recursive: true });
    writeFileSync(path.join(dir, "notes.txt"), "the person's");
    const again = serving(bytes);
    assert.equal(await installIos(UDID, b, { dir, fetchFn: again.fetchFn, run }, () => undefined), true);
    assert.deepEqual(again.asked, []);
    assert.deepEqual(readdirSync(dir).sort(), ["Expo-Go-58.0.7.tar.gz", "notes.txt"]);
    rmSync(path.join(dir, "notes.txt"));
    // A kept build changed since it was kept is not used: it is fetched again, and the fresh copy is what goes in.
    writeFileSync(path.join(dir, "Expo-Go-58.0.7.tar.gz"), "changed");
    const fresh = serving(bytes);
    assert.equal(await installIos(UDID, b, { dir, fetchFn: fresh.fetchFn, run }, () => undefined), true);
    assert.deepEqual(fresh.asked, [b.url]);
    assert.deepEqual(readFileSync(path.join(dir, "Expo-Go-58.0.7.tar.gz")), bytes);
    // A device that is not a UUID is refused before anything.
    assert.ok((await installIos("booted", b, { dir, fetchFn: again.fetchFn, run: noRun }, () => undefined)) !== true);
    // simctl refusing: said, and the copy still removed.
    const refused = await installIos(UDID, b, { dir, fetchFn: again.fetchFn, run: async (f) => ({ code: f === "/usr/bin/tar" ? 0 : 1, stdout: "" }) }, () => undefined);
    assert.deepEqual(refused, { why: "the simulator would not install it" });
    assert.deepEqual(readdirSync(dir), ["Expo-Go-58.0.7.tar.gz"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the project's SDK is asked of its Metro on this Mac alone, as Expo Go asks, and a manifest too large is no answer", async () => {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const answer = (text: string, status = 200): FetchManifest => async (url, init) => { asked.push({ url, headers: init.headers }); return { status, body: (async function* () { yield Buffer.from(text); })() }; };
  assert.equal(await readSdk(8082, answer(JSON.stringify({ runtimeVersion: "exposdk:58.0.0" }))), 58);
  assert.deepEqual(asked[0], { url: "http://127.0.0.1:8082/", headers: { "expo-platform": "ios", accept: "application/expo+json,application/json" } });
  assert.equal(await readSdk(8082, answer("{}", 500)), null);
  assert.equal(await readSdk(8082, answer(" ".repeat(1_000_001))), null);
  assert.equal(await readSdk(0, answer("{}")), null);
  assert.equal(await readSdk(8082, async () => { throw new Error("refused"); }), null);
});

// ---- the sequence, with Expo Go's helper stood in -----------------------------------------------------------------------------

const DEVICES = JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [{ udid: UDID, isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-18", state: "Booted", name: "iPhone 18" }] } });
const CONTAINER = `${HOME}/Library/Developer/CoreSimulator/Devices/${UDID}/data/Containers/Bundle/Application/AAAA/Expo Go.app`;

function simWith(installed: string | null): { run: Runner; calls: string[] } {
  const calls: string[] = [];
  return { calls, run: async (file, args) => {
    const c = [file, ...args].join(" ");
    calls.push(c);
    if (c.endsWith("simctl list devices --json")) return { code: 0, stdout: DEVICES };
    if (c.includes("get_app_container")) return installed === null ? { code: 2, stdout: "" } : { code: 0, stdout: `${CONTAINER}\n` };
    if (file === "/usr/bin/plutil") return { code: 0, stdout: `${installed ?? ""}\n` };
    return { code: 0, stdout: "" };
  } };
}
function expoWith(sdk: number | null, result: true | { why: string } = true): { expo: ExpoGoDeps; installs: string[] } {
  const installs: string[] = [];
  return { installs, expo: { sdk: async () => sdk, home: HOME, install: async (udid, build, progress) => { installs.push(`${udid} ${build.version}`); progress(50); return result; } } };
}

test("the sequence puts Expo Go in where it is missing or for another SDK, then opens the address", async () => {
  for (const [installed, replacing] of [[null, false], ["57.0.9", true]] as const) {
    const s = simWith(installed);
    const e = expoWith(58);
    const said: string[] = [];
    const o = await openInSimulator(8082, s.run, { window: false, expo: e.expo, said: (t) => said.push(t) });
    assert.equal(o.kind, "opened");
    assert.equal(o.kind === "opened" ? o.put : undefined, "58.0.7");
    assert.deepEqual(e.installs, [`${UDID} 58.0.7`], `replacing ${replacing}`);
    const putting = replacing ? "Putting Expo Go 58 into iPhone 18, in place of Expo Go 57.0.9…" : "Putting Expo Go 58 into iPhone 18…";
    assert.deepEqual(said, [putting, "Downloading Expo Go 58 for iPhone 18… 50%", "Opening the app in Expo Go 58.0.7…"]);
    assert.ok(s.calls.indexOf(`/usr/bin/xcrun simctl openurl ${UDID} exp://127.0.0.1:8082`) > s.calls.findIndex((c) => c.includes("get_app_container")));
    if (installed) assert.ok(s.calls.includes(`/usr/bin/plutil -extract CFBundleShortVersionString raw -o - ${CONTAINER}/Info.plist`));
  }
});

test("the sequence opens with the Expo Go there for the SDK; says why not for an SDK it has no build for, or a failed install", async () => {
  const there = simWith("58.0.1");
  const e = expoWith(58);
  assert.equal((await openInSimulator(8082, there.run, { window: false, expo: e.expo })).kind, "opened");
  assert.deepEqual(e.installs, []);

  const newer = simWith("58.0.7");
  const n = await openInSimulator(8082, newer.run, { window: false, expo: expoWith(61).expo });
  assert.deepEqual(n, { kind: "expo-go-unknown-sdk", name: "iPhone 18", sdk: 61 });
  assert.ok(!newer.calls.some((c) => c.includes("openurl")));

  const failing = simWith(null);
  const f = await openInSimulator(8082, failing.run, { window: false, expo: expoWith(58, { why: "the download stopped short" }).expo });
  assert.deepEqual(f, { kind: "expo-go-failed", name: "iPhone 18", why: "the download stopped short" });
  assert.ok(!failing.calls.some((c) => c.includes("openurl")));

  const unread = simWith(null);
  assert.deepEqual(await openInSimulator(8082, unread.run, { window: false, expo: expoWith(null).expo }), { kind: "no-expo-go", name: "iPhone 18" });

  // A container path outside the device's folder is not read: its version is unknown, and it is let be.
  const odd: Runner = async (file, args) => {
    const c = [file, ...args].join(" ");
    if (c.endsWith("simctl list devices --json")) return { code: 0, stdout: DEVICES };
    if (c.includes("get_app_container")) return { code: 0, stdout: "/etc/Expo Go.app\n" };
    if (file === "/usr/bin/plutil") throw new Error("not read");
    return { code: 0, stdout: "" };
  };
  const oe = expoWith(58);
  assert.equal((await openInSimulator(8082, odd, { window: false, expo: oe.expo })).kind, "opened");
  assert.deepEqual(oe.installs, []);
});
