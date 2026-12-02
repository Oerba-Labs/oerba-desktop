/* Expo Go put into a simulator by Oerba (0.9.0; the owner's decision of 1 Dec 2026), and into an Android emulator since 0.10.0. On a laptop Expo's own command puts the right
   Expo Go in at the first open, but here that command runs in the workspace, so nothing on the Mac would; by hand it is Expo's
   simulator build for the exact SDK, found, unpacked and installed, and again at every SDK upgrade.

   So this release carries, for each Expo SDK it knows, Expo's own builds: their addresses at Expo's releases on GitHub, their sizes
   and their SHA-256, as GitHub states them. A workspace names only its SDK number (read from its Metro's manifest, through the app's
   own forward): never a file, an address or a version. A build is downloaded into the app's own folder and refused unless its
   size and digest are the ones carried here, before anything unpacks it; it is checked again each time it is used. An SDK this
   release does not know is left to the person, who is told so.

   The iOS Simulator is no wall: its apps are the Mac's own processes and read what the person can (28 Nov 2026). Expo Go runs
   there whoever installs it; the digest makes this install no less sure than one by hand, which has none. */

/** One of Expo's builds of Expo Go. */
export interface Build { version: string; url: string; size: number; sha256: string }

/** Expo Go's builds by Expo SDK, as Expo's own list (api.expo.dev/v2/versions) names them, the sizes and digests from GitHub's
    releases (expo/expo-go-releases), read on 1 Dec 2026. Only SDK 58 is carried: the app's forward reaches an older SDK's app but its
    bundle cannot load (decide.ts, expoHint). A new SDK is a release of this app adding its line. */
export const EXPO_GO_BUILDS: Readonly<Record<number, { ios: Build; android: Build }>> = {
  58: {
    ios: { version: "58.0.7", url: "https://github.com/expo/expo-go-releases/releases/download/Expo-Go-58.0.7/Expo-Go-58.0.7.tar.gz", size: 155_676_562, sha256: "17ab20f856c72690a750e79826ab5c90550a1441b1d1d67db6cd252af979b903" },
    android: { version: "58.0.6", url: "https://github.com/expo/expo-go-releases/releases/download/Expo-Go-58.0.6/Expo-Go-58.0.6.apk", size: 224_216_011, sha256: "d15a4e02fc97ac4d86b8bfa4bde9dad377359fa26a42f40ff84a1f718bd70fb8" },
  },
};

/** The most a manifest may be: Expo's is a few kilobytes. */
export const MAX_MANIFEST = 1_000_000;

/** The Expo SDK a manifest says, as a whole number (58), or null. Expo's manifest names it as `runtimeVersion: "exposdk:58.0.0"`, and
    as `extra.expoClient.sdkVersion: "58.0.0"`; both are read and must agree where both are there. Anything else is null. */
export function manifestSdk(text: string): number | null {
  if (text.length > MAX_MANIFEST) return null;
  let root: unknown;
  try { root = JSON.parse(text); } catch { return null; }
  if (typeof root !== "object" || root === null || Array.isArray(root)) return null;
  const o = root as Record<string, unknown>;
  const fromRuntime = typeof o["runtimeVersion"] === "string" ? /^exposdk:([0-9]{2,3})\.0\.0$/.exec(o["runtimeVersion"])?.[1] ?? null : null;
  const extra = typeof o["extra"] === "object" && o["extra"] !== null ? (o["extra"] as Record<string, unknown>)["expoClient"] : null;
  const sdkVersion = typeof extra === "object" && extra !== null ? (extra as Record<string, unknown>)["sdkVersion"] : null;
  const fromClient = typeof sdkVersion === "string" ? /^([0-9]{2,3})\.0\.0$/.exec(sdkVersion)?.[1] ?? null : null;
  if (fromRuntime !== null && fromClient !== null && fromRuntime !== fromClient) return null;
  const n = Number(fromRuntime ?? fromClient ?? NaN);
  return Number.isInteger(n) && n >= 40 && n <= 999 ? n : null;
}

/** An Expo Go's version as its Info.plist gives it, "58.0.7", as numbers; null for anything else. */
export function parseVersion(v: string): number[] | null {
  const m = /^([0-9]{1,4})\.([0-9]{1,4})\.([0-9]{1,4})\s*$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** What to do before the address is opened, from the Expo Go in the device (its version, "unknown" where it is there but could not be
    read, or null where it is not) and the project's SDK (null where its manifest could not be read).
    - open: Expo Go is there for this SDK, or it is there and the SDK is not known (as before 0.9.0).
    - install: Oerba puts the build in (a first time, or over an Expo Go of another SDK).
    - unknown-sdk: the SDK is one this release has no build for, and the Expo Go there is not for it: the person's to do.
    - missing: no Expo Go and no SDK read: Oerba cannot know which to put in. */
export type ExpoPlan =
  | { kind: "open" }
  | { kind: "install"; sdk: number; build: Build; replacing: boolean }
  | { kind: "unknown-sdk"; sdk: number }
  | { kind: "missing" };

export function planExpoGo(installed: string | "unknown" | null, sdkRead: number | null, builds: Readonly<Record<number, { ios: Build; android?: Build }>> = EXPO_GO_BUILDS, platform: "ios" | "android" = "ios"): ExpoPlan {
  const have = installed === null ? null : installed === "unknown" ? "unknown" : parseVersion(installed);
  // Only a whole number is an SDK; anything else is as if none was read.
  const sdk = typeof sdkRead === "number" && Number.isInteger(sdkRead) && sdkRead > 0 ? sdkRead : null;
  if (sdk === null) return have === null ? { kind: "missing" } : { kind: "open" };
  // Expo Go's major version is the SDK it runs (58.0.7 runs SDK 58). One whose version could not be read is let be: it is not
  // replaced on a guess.
  if (have === "unknown" || (have !== null && have[0] === sdk)) return { kind: "open" };
  const entry = Object.prototype.hasOwnProperty.call(builds, sdk) ? builds[sdk] : undefined;
  const build = entry ? (platform === "android" ? entry.android : entry.ios) : undefined;
  if (!build) return { kind: "unknown-sdk", sdk };
  return { kind: "install", sdk, build, replacing: have !== null };
}

/** The path `simctl get_app_container <udid> host.exp.Exponent` printed, if it is an app inside that device's own folder under the
    person's home, and nothing else (no "..", no newline); else null. Only then is its Info.plist read. */
export function appContainer(stdout: string, home: string, udid: string): string | null {
  const p = stdout.replace(/\n$/, "");
  const root = `${home.replace(/\/+$/, "")}/Library/Developer/CoreSimulator/Devices/`;
  if (p.length > 1000 || /[\n\r\0]/.test(p) || !p.startsWith(root) || !p.endsWith(".app") || p.split("/").includes("..")) return null;
  const rest = p.slice(root.length);
  return rest.slice(0, udid.length).toUpperCase() === udid.toUpperCase() && rest[udid.length] === "/" ? p : null;
}

/** Whether a build is Android's, an APK, rather than the iOS Simulator's archive. */
export const isApk = (b: Build): boolean => b.url.endsWith(".apk");

/** The name a build is kept by in the app's folder, from its version and kind alone: the iOS build and the APK are kept side by side. */
export const keptName = (b: Build): string => `Expo-Go-${b.version}.${isApk(b) ? "apk" : "tar.gz"}`;

/** A build is one of the carried ones: an https address at Expo's releases, a version of three numbers, a size and a 64-hex digest. */
export function isCarried(b: Build): boolean {
  return /^https:\/\/github\.com\/expo\/expo-go-releases\/releases\/download\/Expo-Go-[0-9]+\.[0-9]+\.[0-9]+\/Expo-Go-[0-9]+\.[0-9]+\.[0-9]+\.(tar\.gz|apk)$/.test(b.url) &&
    parseVersion(b.version) !== null && b.url.includes(`/Expo-Go-${b.version}/`) && Number.isInteger(b.size) && b.size > 0 && b.size < 1_000_000_000 && /^[0-9a-f]{64}$/.test(b.sha256);
}

/** How far a download has got, 0 to 100. */
export type Progress = (percent: number) => void;
