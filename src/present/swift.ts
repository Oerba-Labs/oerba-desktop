/* A workspace's native Swift app (0.13.0; the lab's plan, "Swift's source door, version 1"). `lab ios` in the workspace serves one
   Xcode project's files on the Swift port inside it; this app, which already reads which ports each of the person's running
   workspaces listens on, sees that port, and on the person's press reads the project's list and files at that port's own door, as
   the person, copies them into a folder of its own and builds them with Xcode for the dev panel's iPhone (src/sim/swiftbuild.ts).
   So the app dials the workspace, as its forwards do, and the workspace never reaches the Mac.

   Pure: the shapes of what is read, held exactly, the addresses, which files to fetch and which folders to keep, and the words sent back.
   Nothing here fetches, writes or runs anything, so a test can read every decision. */

import { createHash } from "node:crypto";
import { upstreamName } from "../relay/rules";
import { SWIFT_PORT } from "../sim/decide";
import { COMMON_PORTS } from "../relay/manager";

/** The contract's limits: files, each file's bytes, all of them, and the list's files part, whose body carries a few bytes more
    around it; a path's UTF-8 bytes (768: a Mac holds a whole path to 1,024, PATH_MAX, and the copy's own folder and the name a
    file is first written under take the rest, which src/sim/swiftbuild.ts checks for each path), each part's (APFS takes 255, and
    a file is written beside its place under a name 19 bytes longer), and its parts, so that no check of a path's folders grows
    with the square of its length. */
export const MAX_FILES = 20_000;
export const MAX_FILE_BYTES = 50_000_000;
export const MAX_TOTAL_BYTES = 500_000_000;
export const MAX_LIST_BYTES = 4_000_000 + 256;
export const MAX_PATH_BYTES = 768;
export const MAX_PART_BYTES = 200;
export const MAX_PARTS = 64;
/** The names `lab ios` leaves out, file or folder, at any depth; and `.git` in any case, which a Mac's disk does not tell apart. A
    list naming one is not the contract's, and carries what git or Xcode would read as their own. */
const LEFT_OUT = new Set(["DerivedData", "build", ".build", ".swiftpm", "xcuserdata"]);
const leftOut = (part: string): boolean => LEFT_OUT.has(part) || part.normalize("NFC").toLowerCase() === ".git";
/** Half of a UTF-16 pair on its own, which no file name can hold: written, it would become U+FFFD, and two such paths one file. */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** The characters no path holds and no line sent back keeps: C0 and C1 controls, and the two that a terminal or a reader takes for
    a new line (U+2028, U+2029), so that one line can never pass for two. */
const CONTROLS = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const CONTROLS_ALL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;

/** What `GET /swift` says: the project (its .xcodeproj or .xcworkspace, relative to the folder served), its scheme if `lab ios` was
    given one, and the files' count, bytes and digest. */
export interface SwiftSummary { project: string; scheme: string | null; files: number; bytes: number; digest: string }
export interface SwiftFile { path: string; size: number; sha256: string; exec: boolean }
export interface SwiftList { digest: string; files: SwiftFile[] }

const HEX64 = /^[0-9a-f]{64}(?![\s\S])/;
const isCount = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const k = Object.keys(o).sort();
  return k.length === keys.length && k.every((x, i) => x === keys[i]);
};

/** A path the folder may hold: relative, `/` between its parts, none empty, `.` or `..`, no control character (CONTROLS) and no
    half of a UTF-16 pair, at most 768 UTF-8 bytes, at most 64 parts of at most 200 bytes each. Anything else is refused, never
    cleaned into something else. */
export function relPath(v: unknown): v is string {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_PATH_BYTES || CONTROLS.test(v) || LONE.test(v)) return false;
  if (Buffer.byteLength(v, "utf8") > MAX_PATH_BYTES) return false;
  const parts = v.split("/");
  return parts.length <= MAX_PARTS && parts.every((p) => p !== "" && p !== "." && p !== ".." && Buffer.byteLength(p, "utf8") <= MAX_PART_BYTES);
}

/** A scheme's name as it may be handed to xcodebuild: a letter or digit first, so that it can never be read as an option, then
    letters, digits, spaces and `._+-`, at most 100 characters. */
export function schemeName(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,99}(?![\s\S])/.test(v);
}

/** The project, as `lab ios` names it: a relative path ending in .xcodeproj or .xcworkspace. */
export function projectPath(v: unknown): v is string {
  return relPath(v) && /\.(xcodeproj|xcworkspace)$/.test(v) && v.split("/").every((p) => !p.startsWith("-"));
}

export function parseSummary(body: Record<string, unknown> | null): SwiftSummary | null {
  if (body === null || !exactKeys(body, ["bytes", "digest", "files", "project", "scheme", "v"])) return null;
  const { v, project, scheme, files, bytes, digest } = body;
  if (v !== 1 || !projectPath(project) || !(scheme === null || schemeName(scheme))) return null;
  if (!isCount(files, MAX_FILES) || !isCount(bytes, MAX_TOTAL_BYTES) || typeof digest !== "string" || !HEX64.test(digest)) return null;
  return { project, scheme, files, bytes, digest };
}

/** The key two paths share on a Mac's disk, which by default does not tell case or Unicode's two spellings of an accent apart: two
    of the list's paths with one key would be one file here, so such a list is refused. Folded down, up and down again, so that
    letters whose lower case alone differs (the long s, ſ, and s) meet; a fold wider than the disk's refuses a list it need not,
    never the reverse. */
const diskKey = (p: string): string => p.normalize("NFC").toLowerCase().toUpperCase().toLowerCase();

/** Paths in the order `lab ios` sorts them, Python's: by code point, which is UTF-8's byte order (JavaScript's `<` compares UTF-16
    units, which put a character beyond U+FFFF before one from U+E000). */
const before = (a: string, b: string): boolean => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")) < 0;

/** The list, held to the contract exactly: version 1, a digest, and its files sorted by path, each once (by the disk's own rule
    too), within every limit, and no file inside another's path. Null for anything else. */
export function parseList(body: Record<string, unknown> | null): SwiftList | null {
  if (body === null || !exactKeys(body, ["digest", "files", "v"])) return null;
  const { v, digest, files } = body;
  if (v !== 1 || typeof digest !== "string" || !HEX64.test(digest) || !Array.isArray(files) || files.length > MAX_FILES) return null;
  const out: SwiftFile[] = [];
  const keys = new Set<string>();
  let total = 0;
  for (const f of files) {
    if (typeof f !== "object" || f === null || Array.isArray(f) || !exactKeys(f as Record<string, unknown>, ["exec", "path", "sha256", "size"])) return null;
    const { path, size, sha256, exec } = f as Record<string, unknown>;
    if (!relPath(path) || !isCount(size, MAX_FILE_BYTES) || typeof sha256 !== "string" || !HEX64.test(sha256) || typeof exec !== "boolean") return null;
    if (path.split("/").some(leftOut)) return null;
    const prev = out.at(-1);
    if (prev && !before(prev.path, path)) return null;
    const key = diskKey(path);
    if (keys.has(key)) return null;
    keys.add(key);
    total += size;
    if (total > MAX_TOTAL_BYTES) return null;
    out.push({ path, size, sha256, exec });
  }
  // A file whose path is a folder of another's ("a" and "a/b") could not both be written. Each folder is made once, climbing from a
  // file's own until one already met, so the work is the folders' own length, not each path's square.
  const folders = new Set<string>();
  for (const key of keys) {
    for (let end = key.lastIndexOf("/"); end > 0; end = key.lastIndexOf("/", end - 1)) {
      const folder = key.slice(0, end);
      if (folders.has(folder)) break;
      folders.add(folder);
    }
  }
  for (const key of keys) if (folders.has(key)) return null;
  return { digest, files: out };
}

/** The address of a route of the Swift port's door in a workspace, built by the forwards' own rule, or null for a name it refuses. */
export function swiftUrl(owner: string, name: string, route: "swift" | "swift/list" | "swift/result" | { file: string }): string | null {
  const host = upstreamName(SWIFT_PORT, name, owner);
  if (host === null) return null;
  if (typeof route === "string") return `https://${host}/${route}`;
  return relPath(route.file) ? `https://${host}/swift/file?path=${encodeURIComponent(route.file)}` : null;
}

/** What a copy must fetch to make the folder the list: the files whose bytes or execute bit it has not, as they stand (`had`, by
    the record of what it wrote, `<sha256>` or `<sha256>+x`). What the list no longer has is found on the disk, not in the record
    (src/sim/swiftbuild.ts), so that a record lost or cut short never leaves a removed file to be built. */
export const kept = (f: SwiftFile): string => `${f.sha256}${f.exec ? "+x" : ""}`;
export function plan(had: ReadonlyMap<string, string>, list: SwiftList): { fetch: SwiftFile[] } {
  return { fetch: list.files.filter((f) => had.get(f.path) !== kept(f)) };
}

/** The folders the list's files are in, every level: what the copy keeps of the folders it finds. Each file's folders are climbed
    only until one already known, so the work grows with the folders, not with their square. */
export function folders(list: SwiftList): Set<string> {
  const out = new Set<string>();
  for (const f of list.files) {
    for (let k = f.path, i = k.lastIndexOf("/"); i > 0; i = k.lastIndexOf("/")) {
      k = k.slice(0, i);
      if (out.has(k)) break;
      out.add(k);
    }
  }
  return out;
}

export const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** The lines worth sending back from xcodebuild's output: its errors (`file:line:col: error: …`, `error: …`, `xcodebuild: error:
    …`), at most 40, each path in the copy made relative to the project's folder and every other of the Mac's folders named only
    `~` (the build's own folder, the person's home), so the workspace learns where its own files went wrong and nothing of where
    they were built or whose Mac it was. */
export function errorLines(output: string, src: string, hide: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of output.split(/\r?\n/)) {
    if (!/(^|\s|:)(fatal )?error: /.test(raw)) continue;
    let line = src ? raw.split(`${src}/`).join("").split(src).join(".") : raw;
    for (const h of [...hide].filter((x) => x.length > 1).sort((a, b) => b.length - a.length)) line = line.split(h).join("~");
    line = line.replace(CONTROLS_ALL, " ").trim().slice(0, 300);
    if (line && !out.includes(line)) out.push(line);
    if (out.length >= 40) break;
  }
  return out;
}

/** The body of `POST /swift/result`: version 1, the digest built, whether it built, and its lines, cut to the contract's limits and
    held under 64 KB. */
export function resultBody(digest: string, ok: boolean, lines: readonly string[]): string {
  const clean = lines.map((l) => l.replace(CONTROLS_ALL, " ").slice(0, 300)).slice(0, 40);
  let body = JSON.stringify({ v: 1, digest, ok, lines: clean });
  while (body.length > 60_000 && clean.length > 0) { clean.pop(); body = JSON.stringify({ v: 1, digest, ok, lines: clean }); }
  return body;
}

/** At most this many of a workspace's forwards are started by a Swift build by itself (0.13.1): a workspace listening on many
    ports cannot take the relay's every place. */
export const SWIFT_FORWARDS = 6;
/** And never the relay's last few places, which stay the person's, for the menu's Open on localhost. */
export const FORWARD_HEADROOM = 4;

/** The ports a Swift build forwards to this Mac's localhost (0.13.1), so that its app in the simulator, which shares this Mac's
    loopback, reaches the workspace's server at the number the server listens on (Orpheus's simulator build asks 127.0.0.1:8000).
    Only the ports On-Demand said the workspace listens on, never the usual ones guessed for a workspace that has said nothing; not
    one already forwarded for it; and, unless the person pressed Build in Dev Panel, not one this watch already tried, so that a
    forward the person stopped from the menu stays stopped until their next press. A dev server's usual ports first (3000, 5173,
    8000, 8080, Metro's and Expo's), then the rest in On-Demand's order, each once, as many as `room` allows; `left` counts those
    that did not fit, which are not tried, so that a later read forwards them once a place is free. */
export function swiftForwardPorts(listening: readonly number[] | undefined, running: readonly number[], tried: ReadonlySet<number>, press: boolean, room: number): { start: number[]; left: number } {
  if (!listening) return { start: [], left: 0 };
  const want: number[] = [];
  for (const p of listening) {
    if (p === SWIFT_PORT || running.includes(p) || want.includes(p) || (!press && tried.has(p))) continue;
    want.push(p);
  }
  const usual = (p: number): number => { const i = COMMON_PORTS.indexOf(p); return i < 0 ? COMMON_PORTS.length : i; };
  const ordered = want.map((p, i) => ({ p, i })).sort((a, b) => usual(a.p) - usual(b.p) || a.i - b.i).map((x) => x.p);
  const n = Math.max(0, Math.min(room, ordered.length));
  return { start: ordered.slice(0, n), left: ordered.length - n };
}

export type ForwardOutcome = { remote: number; local: number } | { remote: number; why: string };

const numbers = (ns: readonly number[]): string => (ns.length <= 4 ? ns.slice(0, -1).join(", ") + (ns.length > 1 ? " and " : "") + String(ns.at(-1)) : `${ns.slice(0, 3).join(", ")} and ${ns.length - 3} more`);

/** What the bar says of the forwards a Swift build has just started, in one line: first one that had to take another number here
    (the app, asking its own, will not reach it) or could not start, since that is what the person must act on; else the numbers
    now on this Mac's localhost, and how many more ports the build left to the menu (`left`). Null with nothing new to say. */
export function forwardNote(name: string, out: readonly ForwardOutcome[], left = 0): string | null {
  const odd = out.filter((o) => "why" in o || o.local !== o.remote);
  if (odd.length > 0) {
    const o = odd[0]!;
    const more = odd.length > 1 ? ` (${odd.length - 1} more in the menu)` : "";
    return "why" in o
      ? `${name}'s ${o.remote} is not on this Mac: ${o.why}${more}.`
      : `${o.remote} is in use on this Mac, so ${name}'s ${o.remote} is at localhost:${o.local}${more}.`;
  }
  const rest = left > 0 ? `${left} more ${left === 1 ? "is" : "are"} in the menu` : "";
  if (out.length === 0) return left > 0 ? `${name}'s ${left === 1 ? "port is" : `${left} ports are`} not forwarded while so many are open: Open on localhost is in the menu.` : null;
  const ns = out.map((o) => o.remote);
  return `${name}'s ${numbers(ns)} ${ns.length === 1 ? "is" : "are"} on this Mac's localhost${rest ? `; ${rest}` : ""}.`;
}
