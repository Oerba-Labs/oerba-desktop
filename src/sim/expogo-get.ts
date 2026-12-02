/* Fetching one of Expo's carried Expo Go builds (src/sim/expogo.ts) and putting it into a simulator. The build is downloaded into the
   app's own folder (its userData's expo-go, the person's alone), counted and hashed as it comes, and refused unless its size and
   SHA-256 are the ones this release carries: only then is it kept. To install it, the kept build is copied into a new folder of
   mode 0700, hashed as it is copied, and only that copy, at the carried digest, is unpacked, so the bytes unpacked are the bytes
   hashed. It is unpacked by /usr/bin/tar in that folder, installed by `xcrun simctl install` into the one device, a UUID, and the
   folder is then removed; one left by a crash is removed at the next install. Nothing else on the Mac is touched: no program but tar and simctl is run, each without a shell,
   with fixed words but the paths this file made and the device's UUID.
   Since 0.10.0 an Android emulator's is the APK, kept beside the iOS build: copied and checked the same way, then installed by the SDK's
   own `adb install` into the one emulator, by its serial; an Expo Go of another SDK there is uninstalled first, since Android refuses an
   older build over a newer one. */

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { isPort, isUdid } from "./decide";
import { EXPO_GO_PACKAGE, isEmulatorSerial } from "./android";
import { isApk, isCarried, keptName, manifestSdk, MAX_MANIFEST, type Build, type Progress } from "./expogo";
import type { Runner } from "./run";

/** What a download needs of fetch: a status and the body as bytes. The app hands it Node's own fetch; a test, a stand-in. */
export type FetchBytes = (url: string, init: { signal: AbortSignal; redirect: "follow" }) => Promise<{ status: number; body: AsyncIterable<Uint8Array> | null }>;

export interface GetDeps {
  /** The app's own folder for builds. */
  dir: string;
  fetchFn: FetchBytes;
  run: Runner;
}

const TAR = "/usr/bin/tar";
const XCRUN = "/usr/bin/xcrun";
/** A download may take ten minutes: 155 MB at 2 Mbit/s. */
const DOWNLOAD_MS = 600_000;
const UNPACK_MS = 180_000;
const INSTALL_MS = 180_000;
/** The kept builds of each kind: a newer one of a kind replaces the older, and never the other kind's. */
const KEPT_IOS = /^Expo-Go-[0-9]+\.[0-9]+\.[0-9]+\.tar\.gz(\.part)?$/;
const KEPT_APK = /^Expo-Go-[0-9]+\.[0-9]+\.[0-9]+\.apk(\.part)?$/;
/** mkdtemp's folders for an install, by the name it gives them. */
const UNPACK = /^unpack-[A-Za-z0-9]{6}$/;

/** Downloads a carried build into the app's folder, refusing it, and keeping nothing, unless its size and digest are the carried
    ones; builds of other versions kept there before are removed once this one is kept. */
export async function download(b: Build, d: GetDeps, progress: Progress): Promise<{ file: string } | { why: string }> {
  if (!isCarried(b)) return { why: "that build is not one this app carries" };
  await mkdir(d.dir, { recursive: true, mode: 0o700 });
  const file = path.join(d.dir, keptName(b));
  const part = `${file}.part`;
  const signal = AbortSignal.timeout(DOWNLOAD_MS);
  let why: string | null = null;
  // Counted and hashed as it passes; a byte past the carried size stops it. pipeline() ends, or fails, with every stream in it, so a
  // write that fails (the disk full, the folder gone) is said here and never thrown in the main process.
  const hash = createHash("sha256");
  let got = 0;
  let shown = -1;
  let larger = false;
  let unwritten = false;
  try {
    const res = await d.fetchFn(b.url, { signal, redirect: "follow" });
    if (res.status !== 200 || res.body === null) return { why: `Expo's download answered ${res.status}` };
    const count = new Transform({
      transform(chunk: Buffer, _enc, done) {
        got += chunk.length;
        if (got > b.size) { larger = true; done(new Error("larger")); return; }
        hash.update(chunk);
        const pc = Math.floor((got * 100) / b.size);
        if (pc !== shown) { shown = pc; progress(pc); }
        done(null, chunk);
      },
    });
    const out = createWriteStream(part, { mode: 0o600 });
    out.on("error", () => { unwritten = true; });
    await pipeline(Readable.from(res.body), count, out);
    if (got !== b.size) why = "the download stopped short";
    else if (hash.digest("hex") !== b.sha256) why = "the download was not Expo's build (its digest differs)";
  } catch (e) {
    why = larger ? "the download was larger than Expo's build"
      : unwritten ? "the download could not be written to this Mac's disk"
      : signal.aborted ? "the download took too long"
      : `the download failed (${e instanceof Error ? e.message.slice(0, 80) : "no reason given"})`;
  }
  if (why !== null) { await rm(part, { force: true }).catch(() => undefined); return { why }; }
  await rename(part, file);
  const kind = isApk(b) ? KEPT_APK : KEPT_IOS;
  for (const n of await readdir(d.dir).catch(() => [] as string[])) if (kind.test(n) && n !== keptName(b)) await rm(path.join(d.dir, n), { force: true });
  return { file };
}

/** Copies a kept build to `to` (a new file of mode 0600), hashing what it copies; true only if the copy is the carried size and digest.
    What is unpacked is this copy, in a folder the install made, so a kept file changed after it was checked is never what is used. */
export async function copyChecked(from: string, to: string, b: Build): Promise<boolean> {
  const hash = createHash("sha256");
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      if (size > b.size) { done(new Error("larger")); return; }
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(createReadStream(from), count, createWriteStream(to, { mode: 0o600, flags: "wx" }));
  } catch {
    return false;
  }
  return size === b.size && hash.digest("hex") === b.sha256;
}

/** Puts a carried iOS build into one simulator: the kept build, or a fresh download, copied into a folder of the install's own and
    checked as it is copied; unpacked there, installed, and the folder removed. */
export async function installIos(udid: string, b: Build, d: GetDeps, progress: Progress): Promise<true | { why: string }> {
  if (!isUdid(udid)) return { why: "that device is not one this Mac listed" };
  return withCheckedCopy(b, d, progress, "build.tar.gz", async (copy, tmp) => {
    const app = path.join(tmp, "Expo Go.app");
    await mkdir(app);
    if ((await d.run(TAR, ["-xzf", copy, "-C", app], UNPACK_MS)).code !== 0) return { why: "the build could not be unpacked" };
    if ((await d.run(XCRUN, ["simctl", "install", udid, app], INSTALL_MS)).code !== 0) return { why: "the simulator would not install it" };
    return true;
  });
}

/** The kept build in a fresh folder of the install's own, checked as it is copied, fetched again if the kept one is missing or changed;
    `use` is handed the copy, and the folder is removed afterwards. */
async function withCheckedCopy(b: Build, d: GetDeps, progress: Progress, name: string, use: (copy: string, tmp: string) => Promise<true | { why: string }>): Promise<true | { why: string }> {
  await mkdir(d.dir, { recursive: true, mode: 0o700 });
  // An install a crash or a quit cut short leaves its folder: hundreds of megabytes, removed now.
  for (const n of await readdir(d.dir).catch(() => [] as string[])) if (UNPACK.test(n)) await rm(path.join(d.dir, n), { recursive: true, force: true });
  const tmp = await mkdtemp(path.join(d.dir, "unpack-"));
  try {
    const kept = path.join(d.dir, keptName(b));
    const copy = path.join(tmp, name);
    if (!(await copyChecked(kept, copy, b))) {
      await rm(copy, { force: true });
      await rm(kept, { force: true });
      const got = await download(b, d, progress);
      if ("why" in got) return got;
      if (!(await copyChecked(got.file, copy, b))) return { why: "the kept build changed after it was checked" };
    }
    return await use(copy, tmp);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Puts a carried APK into one running emulator, by its serial, with the SDK's own adb (an absolute path the caller found): the kept
    APK, or a fresh download, copied and checked as for iOS, then `adb -s <serial> install` of that copy. `replacing` uninstalls the
    Expo Go there first (another SDK's), since Android refuses an older build over a newer. */
export async function installAndroid(serial: string, adb: string, b: Build, d: GetDeps, progress: Progress, replacing: boolean): Promise<true | { why: string }> {
  if (!isEmulatorSerial(serial)) return { why: "that emulator is not one this Mac listed" };
  if (!adb.startsWith("/") || !isApk(b)) return { why: "that build is not Android's" };
  return withCheckedCopy(b, d, progress, "build.apk", async (copy) => {
    if (replacing) await d.run(adb, ["-s", serial, "uninstall", EXPO_GO_PACKAGE], INSTALL_MS);
    const r = await d.run(adb, ["-s", serial, "install", "-r", copy], INSTALL_MS);
    // adb prints "Success" when the package manager took it; a refusal prints "Failure [...]", sometimes with status 0.
    return r.code === 0 && /^Success\s*$/m.test(r.stdout) ? true : { why: "the emulator would not install it" };
  });
}

/** What reading a manifest needs of fetch: a status and the body as bytes, read here only up to the bound. */
export type FetchManifest = (url: string, init: { signal: AbortSignal; redirect: "manual"; headers: Record<string, string> }) => Promise<{ status: number; body: AsyncIterable<Uint8Array> | null }>;

/** The project's Expo SDK, from its Metro's manifest through the app's own forward at `port` on this Mac, asked as Expo Go asks for an
    iOS app; null where it does not answer in time, answers more than a manifest may be, or anything but a manifest naming one SDK
    (src/sim/expogo.ts, manifestSdk). What the workspace says is read for that number alone. */
export async function readSdk(port: number, fetchFn: FetchManifest): Promise<number | null> {
  if (!isPort(port)) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const res = await fetchFn(`http://127.0.0.1:${port}/`, { signal: ctl.signal, redirect: "manual", headers: { "expo-platform": "ios", accept: "application/expo+json,application/json" } });
    if (res.status !== 200 || res.body === null) return null;
    const parts: Uint8Array[] = [];
    let got = 0;
    for await (const chunk of res.body) {
      got += chunk.length;
      if (got > MAX_MANIFEST) { ctl.abort(); return null; }
      parts.push(chunk);
    }
    return manifestSdk(Buffer.concat(parts).toString("utf8"));
  } catch { return null; } finally { clearTimeout(timer); }
}
