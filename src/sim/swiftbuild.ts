/* A workspace's Swift project copied to this Mac and built for the dev panel's iPhone (0.13.0; src/present/swift.ts says what is read).

   THE COPY. Into a folder of the app's own for each workspace (`<the app's data>/swift/<owner>--<name>/src`), never one of the
   person's: each file of the list whose bytes the folder has not, fetched at the workspace's door, its SHA-256 and size checked, and
   written beside its place under a new name of its own (`O_EXCL`, so nothing there is followed) and renamed into place. First,
   everything in the folder the list does not name is taken away, as the disk shows it, not as a record remembers: a file or link
   the list has not, a folder none of its files is in, and a link or file where the list wants a folder (the build runs as the
   person, and could have put any there), a link removed itself and never followed. What was written is recorded beside it,
   `files.json`, with each file's size and time, so that only what changed is fetched again; a record lost costs a fetch, never a
   removed file left to be built. Every path, with the copy's own folder, must fit a Mac's PATH_MAX, or nothing is copied.

   THE BUILD. `xcodebuild` by `xcrun`, a fixed program with fixed words: the project's `-project` or `-workspace` (a path inside the
   copy), its scheme (`lab ios --scheme`'s, else the one the project has, asked of `xcodebuild -list`), the panel's simulator by its
   UDID, the copy's own DerivedData, Debug, `-quiet`, and signed to run locally (`SIGN_LOCALLY`, below); no shell.
   The project's own build phases, package plugins and macros run as the person, as anything built on this Mac does: that is the
   once-per-workspace question's (presence.ts). Xcode's own checks of plugins and macros are not skipped. Then the built app, found
   in the copy's DerivedData alone, is installed in that simulator and launched (`simctl install`, `simctl launch
   --terminate-running-process`), its bundle id read from its own Info.plist and held to a bundle id's shape. */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rm, unlink, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { errorLines, folders, kept, plan, relPath, schemeName, sha256, type SwiftFile, type SwiftList } from "../present/swift";
import { isUdid } from "./decide";
import type { Runner } from "./run";

const XCRUN = "/usr/bin/xcrun";
const PLUTIL = "/usr/bin/plutil";
/** `-list` resolves the project's Swift packages first, which a first copy may take minutes to fetch. */
const LIST_MS = 10 * 60_000;
const BUILD_MS = 20 * 60_000;
const INSTALL_MS = 120_000;
const QUICK = 30_000;
/** Signed to run locally (0.13.3), as Xcode's own Run signs a simulator build: ad hoc (`-`, which codesign(1) says "does not use
    an identity at all", so no certificate or key of the Mac's is named or looked up), by hand so that no team's provisioning
    profile is looked for, with no team and no profile named, and with no codesign flags of the project's. Xcode then embeds the
    app's simulated entitlements, its application-identifier at least. Without them the simulator's keychain refuses the app every
    item (-34018). Unsigned, as `CODE_SIGNING_ALLOWED=NO` built it from 0.13.0 to 0.13.2, an app embedded none: on 9 Dec a
    workspace's app could not keep its own device secret, so its sign-in failed before it asked its server anything.
    A setting on xcodebuild's command line overrides the project's own, conditional `[sdk=…]` variants included, which is why
    each signing setting is named here. `OTHER_CODE_SIGN_FLAGS=` is one of them: on the Xcode tried (27.2) a project's own flags are
    appended after Xcode's `--sign -`, and codesign takes the last `--sign`, so a project naming an identity there had Xcode sign with it (a trial of 9
    Dec, with an identity that does not exist: `--sign - --sign <it>`, and the build failed looking for it). With the flag
    emptied here the same project built ad hoc, as did one setting `EXPANDED_CODE_SIGN_IDENTITY` and one setting the identity,
    the style and the flags for the simulator alone. A build phase of the project's still runs as the person and could sign with
    whatever the person can, which is the once-per-workspace question's, as before. */
export const SIGN_LOCALLY = ["CODE_SIGN_STYLE=Manual", "CODE_SIGN_IDENTITY=-", "DEVELOPMENT_TEAM=", "PROVISIONING_PROFILE_SPECIFIER=", "PROVISIONING_PROFILE=", "OTHER_CODE_SIGN_FLAGS="] as const;

export interface BuildRan { code: number | null; out: string; stdout: string }
/** Runs xcodebuild: its output and errors together (`out`), and its output alone (`stdout`, where `-list -json` writes its JSON and
    nothing else does), bounded (32 MB; `-quiet` prints warnings and errors alone). `signal` stops it, as its time running out or
    its output passing the bound does: code null. */
export type BuildRunner = (file: string, args: readonly string[], timeoutMs: number, signal?: AbortSignal) => Promise<BuildRan>;
const MAX_OUT = 32_000_000;
const KILL_AFTER_MS = 5000;
const PIPES_MS = 1000;
/** Each build running, by the stop that ends its group at once: this app quitting ends them (`stopBuilds`). */
const running = new Set<() => void>();
/** xcodebuild in a process group of its own, so that a stop reaches every process the build started that stayed in it (the
    compilers, the build service, a build phase's script and what it ran): SIGTERM, then SIGKILL five seconds on. A process that put
    itself in a new session on purpose leaves the group, and runs on as anything the build started may (the yes is the guard). It is
    settled when xcodebuild itself has gone, its output read for a second more, not when every pipe has closed: a process that
    outlived it holding one open would otherwise hold the press, and Forget, which waits for it, for ever. */
export const realBuildRunner: BuildRunner = (file, args, timeoutMs, signal) => new Promise((resolve) => {
  const child = spawn(file, [...args], { detached: true, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let bytes = 0;
  let stopped = false;
  let settled = false;
  const group = (sig: NodeJS.Signals): void => { try { if (child.pid !== undefined) process.kill(-child.pid, sig); } catch { /* gone */ } };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    group("SIGTERM");
    setTimeout(() => group("SIGKILL"), KILL_AFTER_MS).unref();
  };
  const kill = (): void => { stopped = true; group("SIGKILL"); };
  running.add(kill);
  const take = (into: Buffer[]) => (b: Buffer): void => { bytes += b.length; if (bytes > MAX_OUT) stop(); else into.push(b); };
  child.stdout.on("data", take(out));
  child.stderr.on("data", take(err));
  const timer = setTimeout(stop, timeoutMs);
  const onAbort = (): void => stop();
  if (signal?.aborted) stop(); else signal?.addEventListener("abort", onAbort, { once: true });
  const finish = (code: number | null): void => {
    if (settled) return;
    settled = true;
    running.delete(kill);
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    child.stdout.destroy();
    child.stderr.destroy();
    const o = Buffer.concat(out).toString("utf8");
    resolve({ code: stopped ? null : code, out: `${o}\n${Buffer.concat(err).toString("utf8")}`, stdout: o });
  };
  child.on("error", () => finish(null));
  child.on("exit", (code) => { setTimeout(() => finish(code), PIPES_MS).unref(); });
  child.on("close", (code) => finish(code));
});

/** Every build running ended, its whole group at once (SIGKILL): this app is quitting, and a build it started does not run on. */
export function stopBuilds(): void {
  for (const kill of [...running]) kill();
}

/** A small file of this app's own, read only if the disk shows a regular file of at most `max` bytes, opened without waiting and
    following no link: the build runs as the person and could put a FIFO, a link or a huge file at the place, and a read that
    waited for ever would hold the press, and Forget with it. Null otherwise. */
export async function readSmall(file: string, max: number): Promise<string | null> {
  const st = await lstat(file).catch(() => null);
  if (!st?.isFile() || st.size > max) return null;
  const h = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(() => null);
  if (h === null) return null;
  try {
    const now = await h.stat();
    if (!now.isFile() || now.size > max) return null;
    const buf = Buffer.alloc(now.size);
    const { bytesRead } = await h.read(buf, 0, now.size, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    await h.close().catch(() => undefined);
  }
}

/** How xcodebuild is run. The self-test puts a stand-in here; the app never does. */
export const swiftTools: { build: BuildRunner } = { build: realBuildRunner };

/** A workspace's folder under the app's data: its owner and name, already held to On-Demand's plain pattern by the caller. */
export const swiftFolder = (base: string, owner: string, name: string): string => path.join(base, "swift", `${owner.toLowerCase()}--${name.toLowerCase()}`);

type Record_ = Map<string, { kept: string; size: number; mtimeMs: number }>;

/** The record's most: 20,000 entries of a 768-byte path and a few numbers. */
const MAX_RECORD_BYTES = 32_000_000;

async function readRecord(file: string): Promise<Record_> {
  const out: Record_ = new Map();
  try {
    const parsed: unknown = JSON.parse((await readSmall(file, MAX_RECORD_BYTES)) ?? "{}");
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

/** Takes from `src` everything the list does not name, as the disk shows it: a file, link or anything else at a path the list has
    not, and a folder none of its files is in, whole. A folder is gone down into only when the disk says it is one, not a link, and a
    link is removed itself, never followed. How many were taken. */
async function prune(src: string, list: SwiftList): Promise<number> {
  const files = new Set(list.files.map((f) => f.path));
  const keep = folders(list);
  let removed = 0;
  const walk = async (at: string, rel: string): Promise<void> => {
    for (const e of await readdir(at, { withFileTypes: true }).catch(() => [])) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      const there = path.join(at, e.name);
      if (e.isDirectory() && keep.has(r)) { await walk(there, r); continue; }
      if (e.isFile() && files.has(r)) continue;
      await rm(there, { recursive: true, force: true }).catch(() => undefined);
      removed++;
    }
  };
  await walk(src, "");
  return removed;
}

/** A Mac's PATH_MAX, counting the end; and the bytes a file's name grows by while it is first written (`.oerba-` and 12 hex). */
const PATH_MAX = 1024;
const PART_SUFFIX = 19;

/** The folders from `root` down to `rel`'s parent, each a real folder. */
async function foldersTo(root: string, rel: string): Promise<void> {
  const parts = rel.split("/").slice(0, -1);
  let at = root;
  for (const p of parts) { at = path.join(at, p); await folderAt(at); }
}

export type Copied = { ok: true; fetched: number; removed: number } | { ok: false; why: string; again: boolean; stopped?: true };

/** Makes `<dir>/src` the list. `fetch` gives a file's bytes from the workspace, or null. A file that could not be fetched, or whose
    bytes are not what the list says (changed while it was copied), stops the copy, to be made again (`again`). `go` is asked before each
    file: false (Forget pressed, the panel turned elsewhere, the copy's time up) stops it there (`stopped`). */
export async function copyFiles(dir: string, list: SwiftList, fetch: (f: SwiftFile) => Promise<Buffer | null>, progress: (done: number, of: number) => void = () => undefined, go: () => boolean = () => true): Promise<Copied> {
  await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
  await folderAt(dir);
  const src = path.join(dir, "src");
  await folderAt(src);
  // Each path, under this Mac's folder and while it is first written, within PATH_MAX: else nothing is copied, and the person is
  // told which, rather than half a copy written.
  for (const f of list.files) {
    if (Buffer.byteLength(path.join(src, ...f.path.split("/")), "utf8") + PART_SUFFIX >= PATH_MAX) return { ok: false, why: `${f.path} is too long a path for this Mac, under the folder it is copied into`, again: false };
  }
  const recordFile = path.join(dir, "files.json");
  const record = await readRecord(recordFile);
  // First, the folder made to hold nothing the list does not name, so that a file becoming a folder ("a" to "a/b") has its place.
  const removed = await prune(src, list);
  // A file the record has is taken as kept only while the disk still shows what was written: a regular file of that size and time.
  const had = new Map<string, string>();
  const next: Record_ = new Map();
  for (const f of list.files) {
    const r = record.get(f.path);
    if (!r) continue;
    const st = await lstat(path.join(src, ...f.path.split("/"))).catch(() => null);
    if (st?.isFile() && st.size === r.size && st.mtimeMs === r.mtimeMs) { had.set(f.path, r.kept); next.set(f.path, r); }
  }
  const todo = plan(had, list);
  let fetched = 0;
  let bad: { path: string; fetched: boolean } | null = null;
  let stopped = false;
  let failed = false;
  const queue = [...todo.fetch];
  // Each worker settles, whatever it meets: the first that cannot write stops the others at their next file, and the record is
  // written once all have stopped, so that no worker goes on writing after the copy has said it ended.
  const worker = async (): Promise<void> => {
    try {
      for (let f = queue.shift(); f !== undefined && bad === null && !stopped && !failed; f = queue.shift()) {
        if (!go()) { stopped = true; return; }
        const bytes = await fetch(f);
        if (bytes === null || bytes.length !== f.size || sha256(bytes) !== f.sha256) { bad = { path: f.path, fetched: bytes !== null }; return; }
        await foldersTo(src, f.path);
        const at = path.join(src, ...f.path.split("/"));
        const part = `${at}.oerba-${randomBytes(6).toString("hex")}`;
        try {
          await writeFile(part, bytes, { flag: "wx", mode: 0o644 });
          if (f.exec) await chmod(part, 0o755);
          const there = await lstat(at).catch(() => null);
          if (there?.isDirectory()) await rm(at, { recursive: true, force: true });
          await rename(part, at);
        } catch (e) {
          await unlink(part).catch(() => undefined);
          throw e;
        }
        const st = await lstat(at);
        next.set(f.path, { kept: kept(f), size: st.size, mtimeMs: st.mtimeMs });
        fetched++;
        progress(fetched, todo.fetch.length);
      }
    } catch {
      failed = true;
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const part = `${recordFile}.oerba-${randomBytes(6).toString("hex")}`;
  await writeFile(part, JSON.stringify(Object.fromEntries(next)), { flag: "wx", mode: 0o600 });
  await rename(part, recordFile);
  if (stopped) return { ok: false, why: "the copy was stopped", again: false, stopped: true };
  if (bad !== null) {
    const b: { path: string; fetched: boolean } = bad;
    return { ok: false, why: b.fetched ? `${b.path} changed while it was copied` : `${b.path} could not be fetched`, again: true };
  }
  if (failed) return { ok: false, why: "its files could not be written on this Mac", again: false };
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
  // The Mac's own folders named only `~` in what is sent back: the build's, this app's, the temporary one (its own name, and the one
  // it is a link to), and the person's home.
  const tmp = tmpdir();
  const hide = [dd, opts.dir, tmp, await realpath(tmp).catch(() => tmp), opts.home];
  // Before -list too, which fetches the project's packages from wherever it names.
  if (!go.start()) return { ok: false, why: "the build was stopped", lines: [], stopped: "before-build" };
  const chosen = await chooseScheme(build, kind, project, opts.scheme, src, hide, go.keep);
  if ("stopped" in chosen) return { ok: false, why: chosen.why, lines: [], stopped: "during-build" };
  if ("why" in chosen) return { ok: false, why: chosen.why, lines: chosen.lines };
  if (!go.start()) return { ok: false, why: "the build was stopped", lines: [], stopped: "before-build" };
  const r = await stoppable(build, ["xcodebuild", kind, project, "-scheme", chosen.scheme, "-destination", `id=${opts.udid}`, "-derivedDataPath", dd, "-configuration", "Debug", "-quiet", ...SIGN_LOCALLY, "build"], BUILD_MS, go.keep);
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
  if (!go.install()) return { ok: false, why: "the build was stopped before it was launched", lines: [], stopped: "before-install" };
  if ((await run(XCRUN, ["simctl", "launch", "--terminate-running-process", opts.udid, bundleId], QUICK)).code !== 0) return { ok: false, why: "the simulator would not launch the app", lines: [] };
  return { ok: true, app, bundleId };
}

/** Forget's stop for Swift apps: each launched by this app quit on its simulator, as Expo Go is (presence.ts). */
export async function quitSwiftApps(run: Runner, launched: Iterable<{ udid: string; bundleId: string }>): Promise<void> {
  for (const l of launched) {
    if (isUdid(l.udid) && /^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/.test(l.bundleId)) await run(XCRUN, ["simctl", "terminate", l.udid, l.bundleId], QUICK).catch(() => undefined);
  }
}
