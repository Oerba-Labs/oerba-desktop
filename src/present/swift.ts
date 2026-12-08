/* A workspace's native Swift app (0.13.0; the lab's plan, "Swift's source door, version 1"). `lab ios` in the workspace serves one
   Xcode project's files on the Swift port inside it; this app, which already reads which ports each of the person's running
   workspaces listens on, sees that port, and on the person's press reads the project's list and files at that port's own door, as
   the person, copies them into a folder of its own and builds them with Xcode for the dev panel's iPhone (src/sim/swiftbuild.ts).
   So the app dials the workspace, as its forwards do, and the workspace never reaches the Mac.

   Pure: the shapes of what is read, held exactly, the addresses, which files to fetch and which to remove, and the words sent back.
   Nothing here fetches, writes or runs anything, so a test can read every decision. */

import { createHash } from "node:crypto";
import { upstreamName } from "../relay/rules";
import { SWIFT_PORT } from "../sim/decide";

/** The contract's limits: files, each file's bytes, all of them, the list's bytes, and a path's characters. */
export const MAX_FILES = 20_000;
export const MAX_FILE_BYTES = 50_000_000;
export const MAX_TOTAL_BYTES = 500_000_000;
export const MAX_LIST_BYTES = 4_000_000;
export const MAX_PATH = 1024;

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

/** A path the folder may hold: relative, `/` between its parts, none empty, `.` or `..`, no control character, at most 1,024
    characters. Anything else is refused, never cleaned into something else. */
export function relPath(v: unknown): v is string {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_PATH || /[\x00-\x1f\x7f]/.test(v)) return false;
  return v.split("/").every((p) => p !== "" && p !== "." && p !== "..");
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
    of the list's paths with one key would be one file here, so such a list is refused. */
const diskKey = (p: string): string => p.normalize("NFC").toLowerCase();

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
    const prev = out.at(-1);
    if (prev && !before(prev.path, path)) return null;
    const key = diskKey(path);
    if (keys.has(key)) return null;
    keys.add(key);
    total += size;
    if (total > MAX_TOTAL_BYTES) return null;
    out.push({ path, size, sha256, exec });
  }
  // A file whose path is a folder of another's ("a" and "a/b") could not both be written.
  for (const f of out) {
    const parts = diskKey(f.path).split("/");
    for (let i = 1; i < parts.length; i++) if (keys.has(parts.slice(0, i).join("/"))) return null;
  }
  return { digest, files: out };
}

/** The address of a route of the Swift port's door in a workspace, built by the forwards' own rule, or null for a name it refuses. */
export function swiftUrl(owner: string, name: string, route: "swift" | "swift/list" | "swift/result" | { file: string }): string | null {
  const host = upstreamName(SWIFT_PORT, name, owner);
  if (host === null) return null;
  if (typeof route === "string") return `https://${host}/${route}`;
  return relPath(route.file) ? `https://${host}/swift/file?path=${encodeURIComponent(route.file)}` : null;
}

/** What a copy must do to make the folder the list: the files whose bytes or execute bit it has not (by the record of what it
    wrote, `<sha256>` or `<sha256>+x`), and the files it wrote that the list no longer has. */
export const kept = (f: SwiftFile): string => `${f.sha256}${f.exec ? "+x" : ""}`;
export function plan(had: ReadonlyMap<string, string>, list: SwiftList): { fetch: SwiftFile[]; remove: string[] } {
  const want = new Set(list.files.map((f) => f.path));
  return {
    fetch: list.files.filter((f) => had.get(f.path) !== kept(f)),
    remove: [...had.keys()].filter((p) => !want.has(p)).sort(),
  };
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
    line = line.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 300);
    if (line && !out.includes(line)) out.push(line);
    if (out.length >= 40) break;
  }
  return out;
}

/** The body of `POST /swift/result`: version 1, the digest built, whether it built, and its lines, cut to the contract's limits and
    held under 64 KB. */
export function resultBody(digest: string, ok: boolean, lines: readonly string[]): string {
  const clean = lines.map((l) => l.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 300)).slice(0, 40);
  let body = JSON.stringify({ v: 1, digest, ok, lines: clean });
  while (body.length > 60_000 && clean.length > 0) { clean.pop(); body = JSON.stringify({ v: 1, digest, ok, lines: clean }); }
  return body;
}
