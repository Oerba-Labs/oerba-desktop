/* A workspace's Swift project copied to this Mac and built for the dev panel's iPhone (0.13.0; src/present/swift.ts says what is read).

   THE COPY. Into a folder of the app's own for each workspace (`<the app's data>/swift/<owner>--<name>/src`), never one of the
   person's: each file of the list whose bytes the folder has not, fetched at the workspace's door, its SHA-256 and size checked, and
   written beside its place under a new name of its own (`O_EXCL`, so nothing there is followed) and renamed into place; each file
   the folder was given before and the list no longer has, removed. A folder, or a link, found where the list wants a file's folder
   (the build runs as the person, and could have put one there) is taken away first, within the copy's own folder alone. What was
   written is recorded beside it, `files.json`, with each file's size and time, so a file changed on the Mac is written again.

   THE BUILD. `xcodebuild` by `xcrun`, a fixed program with fixed words: the project's `-project` or `-workspace` (a path inside the
   copy), its scheme (`lab ios --scheme`'s, else the one the project has, asked of `xcodebuild -list`), the panel's simulator by its
   UDID, the copy's own DerivedData, Debug, `-quiet`, and `CODE_SIGNING_ALLOWED=NO`, a simulator build needing no signing; no shell.
   The project's own build phases, package plugins and macros run as the person, as anything built on this Mac does: that is the
   once-per-workspace question's (presence.ts). Xcode's own checks of plugins and macros are not skipped. Then the built app, found
   in the copy's DerivedData alone, is installed in that simulator and launched (`simctl install`, `simctl launch
   --terminate-running-process`), its bundle id read from its own Info.plist and held to a bundle id's shape. */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, unlink, writeFile, chmod } from "node:fs/promises";
import path from "node:path";
import { errorLines, kept, plan, relPath, schemeName, sha256, type SwiftFile, type SwiftList } from "../present/swift";
import { isUdid } from "./decide";
import type { Runner } from "./run";

const XCRUN = "/usr/bin/xcrun";
const PLUTIL = "/usr/bin/plutil";
/** `-list` resolves the project's Swift packages first, which a first copy may take minutes to fetch. */
const LIST_MS = 10 * 60_000;
const BUILD_MS = 20 * 60_000;
const INSTALL_MS = 120_000;
const QUICK = 30_000;

export interface BuildRan { code: number | null; out: string; stdout: string }
/** Runs xcodebuild: its output and errors together (`out`), and its output alone (`stdout`, where `-list -json` writes its JSON and
    nothing else does), bounded (32 MB; `-quiet` prints warnings and errors alone). `signal` stops it (SIGTERM) when Forget is pressed
    or the panel closes while it runs. */
export type BuildRunner = (file: string, args: readonly string[], timeoutMs: number, signal?: AbortSignal) => Promise<BuildRan>;
export const realBuildRunner: BuildRunner = (file, args, timeoutMs, signal) => new Promise((resolve) => {
  execFile(file, [...args], { timeout: timeoutMs, maxBuffer: 32_000_000, windowsHide: true, ...(signal ? { signal } : {}) }, (err, stdout, stderr) => {
    const code = err === null ? 0 : typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : null;
    const o = typeof stdout === "string" ? stdout : "";
    resolve({ code, out: `${o}\n${typeof stderr === "string" ? stderr : ""}`, stdout: o });
  });
});

/** How xcodebuild is run. The self-test puts a stand-in here; the app never does. */
export const swiftTools: { build: BuildRunner } = { build: realBuildRunner };

/** A workspace's folder under the app's data: its owner and name, already held to On-Demand's plain pattern by the caller. */
export const swiftFolder = (base: string, owner: string, name: string): string => path.join(base, "swift", `${owner.toLowerCase()}--${name.toLowerCase()}`);

type Record_ = Map<string, { kept: string; size: number; mtimeMs: number }>;

async function readRecord(file: string): Promise<Record_> {
  const out: Record_ = new Map();
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return out;
    for (const [p, v] of Object.entries(parsed as Record<string, unknown>)) {
      const o = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
      if (relPath(p) && typeof o?.["kept"] === "string" && /^[0-9a-f]{64}(\+x)?$/.test(o["kept"]) && typeof o["size"] === "number" && typeof o["mtimeMs"] === "number") {
        out.set(p, { kept: o["kept"], size: o["size"], mtimeMs: o["mtimeMs"] });
      }
    }
  } catch { /* none yet, or not ours: everything is fetched */ }
  return out;
}

/** A folder at `dir`, made if missing; a file or link there is taken away first. Only ever inside the copy's own folder. */
async function folderAt(dir: string): Promise<void> {
  const st = await lstat(dir).catch(() => null);
  if (st?.isDirectory() && !st.isSymbolicLink()) return;
  if (st) await rm(dir, { recursive: true, force: true });
  try { await mkdir(dir, { mode: 0o755 }); } catch (e) {
    // Another of the copy's workers made it a moment before: a real folder is what was wanted.
    const now = await lstat(dir).catch(() => null);
    if (!(now?.isDirectory() && !now.isSymbolicLink())) throw e;
  }
}

/** Whether every folder from `root` down to `rel`'s parent is a real folder, no link among them: a file is removed only through
    such, so that a link the build planted in the copy never takes a removal outside it. */
async function realFoldersTo(root: string, rel: string): Promise<boolean> {
  let at = root;
  for (const p of rel.split("/").slice(0, -1)) {
    at = path.join(at, p);
    const st = await lstat(at).catch(() => null);
    if (!st?.isDirectory() || st.isSymbolicLink()) return false;
  }
  return true;
}

/** The folders from `root` down to `rel`'s parent, each a real folder. */
async function foldersTo(root: string, rel: string): Promise<void> {
  const parts = rel.split("/").slice(0, -1);
  let at = root;
  for (const p of parts) { at = path.join(at, p); await folderAt(at); }
}

export type Copied = { ok: true; fetched: number; removed: number } | { ok: false; why: string; again: boolean; stopped?: true };

/** Makes `<dir>/src` the list. `fetch` gives a file's bytes from the workspace, or null. A file whose bytes are not what the list
    says (changed while it was copied) stops the copy, to be made again at the next digest (`again`). `go` is asked before each
    file: false (Forget pressed, the panel turned elsewhere, the copy's time up) stops it there (`stopped`). */
export async function copyFiles(dir: string, list: SwiftList, fetch: (f: SwiftFile) => Promise<Buffer | null>, progress: (done: number, of: number) => void = () => undefined, go: () => boolean = () => true): Promise<Copied> {
  await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
  await folderAt(dir);
  const src = path.join(dir, "src");
  await folderAt(src);
  const recordFile = path.join(dir, "files.json");
  const record = await readRecord(recordFile);
  // A file the record has is taken as kept only while the disk still shows what was written: a regular file of that size and time.
  const had = new Map<string, string>();
  for (const [p, r] of record) {
    const st = await lstat(path.join(src, ...p.split("/"))).catch(() => null);
    if (st?.isFile() && st.size === r.size && st.mtimeMs === r.mtimeMs) had.set(p, r.kept);
  }
  const todo = plan(had, list, [...record.keys()]);
  // Removed first, so that a file becoming a folder ("a" to "a/b") has its place: every file this app wrote that the list no longer
  // has, as written or changed since, through real folders alone.
  let removed = 0;
  for (const p of todo.remove) {
    const at = path.join(src, ...p.split("/"));
    const st = await lstat(at).catch(() => null);
    if (st && !st.isDirectory() && (await realFoldersTo(src, p))) { await unlink(at).catch(() => undefined); removed++; }
    record.delete(p);
  }
  let fetched = 0;
  let bad: string | null = null;
  let stopped = false;
  const queue = [...todo.fetch];
  const worker = async (): Promise<void> => {
    for (let f = queue.shift(); f !== undefined && bad === null && !stopped; f = queue.shift()) {
      if (!go()) { stopped = true; return; }
      const bytes = await fetch(f);
      if (bytes === null || bytes.length !== f.size || sha256(bytes) !== f.sha256) { bad = f.path; return; }
      await foldersTo(src, f.path);
      const at = path.join(src, ...f.path.split("/"));
      const part = `${at}.oerba-${randomBytes(6).toString("hex")}`;
      await writeFile(part, bytes, { flag: "wx", mode: 0o644 });
      if (f.exec) await chmod(part, 0o755);
      const there = await lstat(at).catch(() => null);
      if (there?.isDirectory()) await rm(at, { recursive: true, force: true });
      await rename(part, at);
      const st = await lstat(at);
      record.set(f.path, { kept: kept(f), size: st.size, mtimeMs: st.mtimeMs });
      fetched++;
      progress(fetched, todo.fetch.length);
    }
  };
  try {
    await Promise.all(Array.from({ length: 6 }, worker));
  } finally {
    const part = `${recordFile}.oerba-${randomBytes(6).toString("hex")}`;
    await writeFile(part, JSON.stringify(Object.fromEntries(record)), { flag: "wx", mode: 0o600 });
    await rename(part, recordFile);
  }
  if (stopped) return { ok: false, why: "the copy was stopped", again: false, stopped: true };
  if (bad !== null) return { ok: false, why: `${bad} changed while it was copied`, again: true };
  return { ok: true, fetched, removed };
}

export type Built =
  | { ok: true; app: string; bundleId: string }
  | { ok: false; why: string; lines: string[]; stopped?: "before-build" | "during-build" | "before-install" };

/** When a build may go on (src/present/presence.ts): `start`, before Xcode first runs (`-list` fetches packages; the build runs the
    project's own code); `keep`, asked every second while Xcode runs, false stopping it; `install`, before the app is installed. */
export interface Go { start: () => boolean; keep: () => boolean; install: () => boolean }
const always: Go = { start: () => true, keep: () => true, install: () => true };

/** Runs xcodebuild, stopped as soon as `keep` says no; null when it was. */
async function stoppable(build: BuildRunner, args: readonly string[], timeoutMs: number, keep: () => boolean): Promise<BuildRan | null> {
  const ac = new AbortController();
  const tick = setInterval(() => { if (!keep()) ac.abort(); }, 1000);
  try {
    const r = await build(XCRUN, args, timeoutMs, ac.signal);
    return ac.signal.aborted ? null : r;
  } finally {
    clearInterval(tick);
  }
}

/** The scheme to build: the one given, else the project's only one, else the one named as the project is; null and why otherwise. */
async function chooseScheme(build: BuildRunner, kind: string, project: string, given: string | null, src: string, hide: readonly string[], keep: () => boolean): Promise<{ scheme: string } | { why: string; lines: string[]; stopped?: true }> {
  if (given !== null) return schemeName(given) ? { scheme: given } : { why: "the scheme lab ios named is not a plain name", lines: [] };
  const r = await stoppable(build, ["xcodebuild", "-list", "-json", kind, project], LIST_MS, keep);
  if (r === null) return { why: "the build was stopped", lines: [], stopped: true };
  if (r.code !== 0) {
    const lines = errorLines(r.out, src, hide);
    return { why: lines[0] ?? (r.code === null ? "Xcode took too long to read the project" : "Xcode could not read the project"), lines };
  }
  let names: string[] = [];
  try {
    const j = JSON.parse(r.stdout) as Record<string, { schemes?: unknown } | undefined>;
    const s = (j["project"] ?? j["workspace"])?.schemes;
    names = Array.isArray(s) ? s.filter(schemeName) : [];
  } catch { /* none read */ }
  if (names.length === 1) return { scheme: names[0]! };
  const base = path.basename(project).replace(/\.(xcodeproj|xcworkspace)$/, "");
  if (names.includes(base)) return { scheme: base };
  if (names.length === 0) return { why: "Xcode found no scheme in the project", lines: [] };
  return { why: `the project has ${names.length} schemes (${names.slice(0, 4).join(", ")}): name one with lab ios --scheme`, lines: [] };
}

/** Builds the copy for the simulator `udid`, then installs and launches the app there. `home` is hidden from every line sent back.
    `go` says when it may go on (`Go`); stopped, it says where (`stopped`). */
export async function buildAndRun(run: Runner, build: BuildRunner, opts: { dir: string; project: string; scheme: string | null; udid: string; home: string; go?: Go }): Promise<Built> {
  const go = opts.go ?? always;
  if (!isUdid(opts.udid) || !relPath(opts.project)) return { ok: false, why: "nothing to build", lines: [] };
  const src = path.join(opts.dir, "src");
  const dd = path.join(opts.dir, "dd");
  const project = path.join(src, ...opts.project.split("/"));
  const kind = opts.project.endsWith(".xcworkspace") ? "-workspace" : "-project";
  const hide = [dd, opts.dir, opts.home];
  // Before -list too, which fetches the project's packages from wherever it names.
  if (!go.start()) return { ok: false, why: "the build was stopped", lines: [], stopped: "before-build" };
  const chosen = await chooseScheme(build, kind, project, opts.scheme, src, hide, go.keep);
  if ("stopped" in chosen) return { ok: false, why: chosen.why, lines: [], stopped: "during-build" };
  if ("why" in chosen) return { ok: false, why: chosen.why, lines: chosen.lines };
  if (!go.start()) return { ok: false, why: "the build was stopped", lines: [], stopped: "before-build" };
  const r = await stoppable(build, ["xcodebuild", kind, project, "-scheme", chosen.scheme, "-destination", `id=${opts.udid}`, "-derivedDataPath", dd, "-configuration", "Debug", "-quiet", "CODE_SIGNING_ALLOWED=NO", "build"], BUILD_MS, go.keep);
  if (r === null) return { ok: false, why: "the build was stopped while it ran", lines: [], stopped: "during-build" };
  if (r.code !== 0) {
    const lines = errorLines(r.out, src, hide);
    return { ok: false, why: lines[0] ?? (r.code === null ? "the build took too long, or stopped" : "the build failed"), lines };
  }
  // The app built: in the copy's own DerivedData alone, a real folder, one, or the one named as the scheme is.
  const products = path.join(dd, "Build", "Products", "Debug-iphonesimulator");
  const apps: string[] = [];
  for (const n of await readdir(products).catch(() => [] as string[])) {
    if (!n.endsWith(".app")) continue;
    const st = await lstat(path.join(products, n)).catch(() => null);
    if (st?.isDirectory() && !st.isSymbolicLink()) apps.push(n);
  }
  const name = apps.length === 1 ? apps[0] : apps.find((a) => a === `${chosen.scheme}.app`);
  if (!name) return { ok: false, why: apps.length === 0 ? "the build made no app for the simulator" : "the build made several apps, and none is named as its scheme", lines: [] };
  const app = path.join(products, name);
  const id = await run(PLUTIL, ["-extract", "CFBundleIdentifier", "raw", "-o", "-", path.join(app, "Info.plist")], QUICK);
  const bundleId = id.stdout.trim();
  if (id.code !== 0 || !/^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/.test(bundleId)) return { ok: false, why: "the app's bundle id could not be read", lines: [] };
  if (!go.install()) return { ok: false, why: "the build was stopped before it was installed", lines: [], stopped: "before-install" };
  if ((await run(XCRUN, ["simctl", "install", opts.udid, app], INSTALL_MS)).code !== 0) return { ok: false, why: "the simulator would not install the app", lines: [] };
  if ((await run(XCRUN, ["simctl", "launch", "--terminate-running-process", opts.udid, bundleId], QUICK)).code !== 0) return { ok: false, why: "the simulator would not launch the app", lines: [] };
  return { ok: true, app, bundleId };
}

/** Forget's stop for Swift apps: each launched by this app quit on its simulator, as Expo Go is (presence.ts). */
export async function quitSwiftApps(run: Runner, launched: Iterable<{ udid: string; bundleId: string }>): Promise<void> {
  for (const l of launched) {
    if (isUdid(l.udid) && /^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/.test(l.bundleId)) await run(XCRUN, ["simctl", "terminate", l.udid, l.bundleId], QUICK).catch(() => undefined);
  }
}
