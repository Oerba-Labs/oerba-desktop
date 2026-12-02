/* Fetching one of Expo's carried Expo Go builds (src/sim/expogo.ts) and putting it into a simulator. The build is downloaded into the
   app's own folder (its userData's expo-go, the person's alone), counted and hashed as it comes, and refused unless its size and
   SHA-256 are the ones this release carries: only then is it kept, and only a kept build that is checked again is unpacked. It is
   unpacked by /usr/bin/tar into a folder of its own, installed by `xcrun simctl install` into the one device, a UUID, and the
   unpacked copy is then removed. Nothing else on the Mac is touched: no program but tar and simctl is run, each without a shell,
   with fixed words but the paths this file made and the device's UUID. */

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";
import { isPort, isUdid } from "./decide";
import { isCarried, keptName, manifestSdk, MAX_MANIFEST, type Build, type Progress } from "./expogo";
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
const KEPT = /^Expo-Go-[0-9]+\.[0-9]+\.[0-9]+\.tar\.gz(\.part)?$/;

/** A file's size and SHA-256. */
export async function digestOf(file: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file)) { hash.update(chunk as Buffer); size += (chunk as Buffer).length; }
  return { size, sha256: hash.digest("hex") };
}

/** The kept build's path if it is there and still the carried size and digest; one that is not is removed. Null otherwise. */
export async function keptBuild(b: Build, dir: string): Promise<string | null> {
  const file = path.join(dir, keptName(b));
  try { if (!(await stat(file)).isFile()) return null; } catch { return null; }
  try {
    const d = await digestOf(file);
    if (d.size === b.size && d.sha256 === b.sha256) return file;
  } catch { /* unreadable: removed below */ }
  await rm(file, { force: true });
  return null;
}

/** Downloads a carried build into the app's folder, refusing it, and keeping nothing, unless its size and digest are the carried
    ones; builds of other versions kept there before are removed once this one is kept. */
export async function download(b: Build, d: GetDeps, progress: Progress): Promise<{ file: string } | { why: string }> {
  if (!isCarried(b)) return { why: "that build is not one this app carries" };
  await mkdir(d.dir, { recursive: true, mode: 0o700 });
  const file = path.join(d.dir, keptName(b));
  const part = `${file}.part`;
  const signal = AbortSignal.timeout(DOWNLOAD_MS);
  let why: string | null = null;
  try {
    const res = await d.fetchFn(b.url, { signal, redirect: "follow" });
    if (res.status !== 200 || res.body === null) return { why: `Expo's download answered ${res.status}` };
    const out = createWriteStream(part, { mode: 0o600 });
    const hash = createHash("sha256");
    let got = 0;
    let shown = -1;
    try {
      for await (const chunk of res.body) {
        got += chunk.length;
        if (got > b.size) { why = "the download was larger than Expo's build"; break; }
        hash.update(chunk);
        if (!out.write(chunk)) await once(out, "drain");
        const pc = Math.floor((got * 100) / b.size);
        if (pc !== shown) { shown = pc; progress(pc); }
      }
    } finally {
      out.end();
      await once(out, "close").catch(() => undefined);
    }
    if (why === null && got !== b.size) why = "the download stopped short";
    if (why === null && hash.digest("hex") !== b.sha256) why = "the download was not Expo's build (its digest differs)";
  } catch (e) {
    why = signal.aborted ? "the download took too long" : `the download failed (${e instanceof Error ? e.message.slice(0, 80) : "no reason given"})`;
  }
  if (why !== null) { await rm(part, { force: true }); return { why }; }
  await rename(part, file);
  for (const n of await readdir(d.dir).catch(() => [] as string[])) if (KEPT.test(n) && n !== keptName(b)) await rm(path.join(d.dir, n), { force: true });
  return { file };
}

/** Puts a carried iOS build into one simulator: the kept build, checked again, or a fresh download; unpacked into a folder of its
    own, installed, and the unpacked copy removed. */
export async function installIos(udid: string, b: Build, d: GetDeps, progress: Progress): Promise<true | { why: string }> {
  if (!isUdid(udid)) return { why: "that device is not one this Mac listed" };
  let file = await keptBuild(b, d.dir);
  if (file === null) {
    const got = await download(b, d, progress);
    if ("why" in got) return got;
    file = got.file;
    // Checked again, now that it is kept: what is unpacked is what was hashed.
    if ((await keptBuild(b, d.dir)) !== file) return { why: "the kept build changed after it was checked" };
  }
  const tmp = await mkdtemp(path.join(d.dir, "unpack-"));
  try {
    const app = path.join(tmp, "Expo Go.app");
    await mkdir(app);
    if ((await d.run(TAR, ["-xzf", file, "-C", app], UNPACK_MS)).code !== 0) return { why: "the build could not be unpacked" };
    if ((await d.run(XCRUN, ["simctl", "install", udid, app], INSTALL_MS)).code !== 0) return { why: "the simulator would not install it" };
    return true;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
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
