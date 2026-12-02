// Stages the Android dev panel's helper (0.10.0) beside app.asar (electron-builder's extraResources puts the folder at
// Contents/Resources/serve-emu), from what npm ci installed at the versions package.json pins and the lockfile holds by integrity:
//
//   dist/serve-emu.mjs  Expo's serve-emu router (Apache-2.0, carried in expo-device-hub 0.26.1, MIT), with ws (MIT) and what the router
//                       loads (mediabunny 1.55.3, MPL-2.0, for recordings; @fastify/busboy, MIT, for uploads), bundled unchanged by
//                       esbuild from scripts/serve-emu-entry.mjs. sharp and node-datachannel are not carried: serve-emu loads the first
//                       only to resize a screenshot and the second only for WebRTC, neither of which the panel asks for.
//   client/             the hub's page, which draws the emulator: its index.html, stylesheets, script and icon. Its 3D models of
//                       phones are not carried (15 MB; the panel's device list names none).
//   vendor/             scrcpy's server (Apache-2.0, Genymobile), which serve-emu pushes to the device and would otherwise fetch from
//                       GitHub on first use with no check: fetched here once into build/cache, kept only at its pinned size and
//                       SHA-256, as GitHub states them for the v4.0 release.
//   licences/           each one's licence, and NOTICE.md, which says what is carried and where each's source is.
//   oerba/front.mjs     Oerba's own front (src/sim/emu-front.ts), built here so that it sits beside what it serves. It is the app's
//                       code, reviewed with it, and is left out of the digest below.
//
// PINNED.all is a digest of everything staged but oerba/: what was reviewed. A new version of any of it is a new review, and a new
// digest written here by hand (node scripts/stage-serve-emu.mjs --digest prints it).
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export const PINNED = {
  hub: "0.26.1",
  all: "580f3ad442af456395f4f1e30722d160e8443beb37487976a5a8a6211943f9bd",
};

export const SCRCPY = {
  file: "scrcpy-server-v4.0",
  url: "https://github.com/Genymobile/scrcpy/releases/download/v4.0/scrcpy-server-v4.0",
  size: 732_226,
  sha256: "84924bd564a1eb6089c872c7521f968058977f91f5ff02514a8c74aff3210f3a",
};

/** A digest of a staged (or packed) serve-emu folder: each file's path and SHA-256, in order, oerba/ left out. */
export function digest(dir) {
  const files = [];
  const walk = (d) => {
    for (const f of readdirSync(path.join(dir, d)).sort()) {
      const rel = d ? `${d}/${f}` : f;
      if (rel === "oerba") continue;
      if (statSync(path.join(dir, rel)).isDirectory()) walk(rel);
      else files.push(rel);
    }
  };
  walk("");
  const h = createHash("sha256");
  for (const f of files) h.update(`${f}\0${createHash("sha256").update(readFileSync(path.join(dir, f))).digest("hex")}\n`);
  return h.digest("hex");
}

const sha = (b) => createHash("sha256").update(b).digest("hex");

/** scrcpy's server from build/cache, fetched once from GitHub; refused, and nothing kept, unless it is the pinned size and digest. */
async function scrcpyServer(cache) {
  const kept = path.join(cache, SCRCPY.file);
  if (existsSync(kept)) {
    const b = readFileSync(kept);
    if (b.length === SCRCPY.size && sha(b) === SCRCPY.sha256) return b;
    rmSync(kept, { force: true });
  }
  let b;
  try {
    const res = await fetch(SCRCPY.url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
    if (res.status !== 200) throw new Error(`GitHub answered ${res.status}`);
    b = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new Error(`scrcpy's server is not in ${cache} and could not be fetched (${e instanceof Error ? e.message : e}): build once with the network`);
  }
  if (b.length !== SCRCPY.size || sha(b) !== SCRCPY.sha256) throw new Error(`the scrcpy server GitHub gave is not the pinned one (${b.length} bytes, ${sha(b)})`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${kept}.part`, b, { mode: 0o644 });
  renameSync(`${kept}.part`, kept);
  return b;
}

const NOTICE = `# What Oerba Desktop carries for its Android dev panel

Each is carried unchanged, at the version given, as npm installed it from the lockfile (whose integrity sums npm checked) or, for
scrcpy's server, as GitHub's release gives it (its SHA-256 pinned in scripts/stage-serve-emu.mjs of Oerba-Labs/oerba-desktop).

- serve-emu, Expo's Android emulator streamer, as carried in expo-device-hub 0.26.1 (vendor/serve-emu): Apache License 2.0,
  licences/serve-emu.txt. Bundled into dist/serve-emu.mjs. Source: https://github.com/expo/expo-device-hub and the npm package.
- expo-device-hub 0.26.1, Expo's: MIT, licences/expo-device-hub.txt. Its page is client/. Source: https://github.com/expo/expo-device-hub
- ws: MIT, licences/ws.txt. Bundled into dist/serve-emu.mjs.
- mediabunny 1.55.3: Mozilla Public License 2.0, licences/mediabunny.txt. Bundled into dist/serve-emu.mjs, unchanged; its source
  form is at https://github.com/Vanilagy/mediabunny (tag v1.55.3) and in the npm package mediabunny@1.55.3.
- @fastify/busboy: MIT, licences/busboy.txt. Bundled into dist/serve-emu.mjs.
- scrcpy's server v4.0, Genymobile's (Copyright (C) 2018 Genymobile, Copyright (C) 2018-2026 Romain Vimont): Apache License 2.0, the
  same text as licences/serve-emu.txt. vendor/${SCRCPY.file}. Source: https://github.com/Genymobile/scrcpy (tag v4.0).
`;

export async function stageServeEmu(dest, { from = "node_modules", cache = path.join("build", "cache") } = {}) {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const want = pkg.devDependencies?.["expo-device-hub"];
  if (want !== PINNED.hub) throw new Error(`package.json pins expo-device-hub ${want}, but what was reviewed is ${PINNED.hub}`);
  const hub = path.join(from, "expo-device-hub");
  const have = JSON.parse(readFileSync(path.join(hub, "package.json"), "utf8")).version;
  if (have !== want) throw new Error(`node_modules holds expo-device-hub ${have}, package.json pins ${want}: run npm ci`);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });

  // serve-emu's router, ws and what the router loads, as one module. A module bundled from CommonJS (ws, busboy) asks require() for
  // Node's own modules, which an ES module lacks: the banner gives it Node's.
  await build({
    entryPoints: ["scripts/serve-emu-entry.mjs"], outfile: path.join(dest, "dist", "serve-emu.mjs"), bundle: true, platform: "node", format: "esm",
    target: "node22", external: ["sharp", "node-datachannel"], legalComments: "inline", logLevel: "warning",
    banner: { js: "// Expo's serve-emu (Apache-2.0) and what it loads, bundled unchanged for Oerba Desktop: licences/ and NOTICE.md beside this folder.\nimport { createRequire as __oerbaRequire } from \"node:module\";\nconst require = __oerbaRequire(import.meta.url);" },
  });

  // The hub's page.
  const client = path.join(hub, "dist", "client");
  const to = path.join(dest, "client");
  mkdirSync(path.join(to, "_expo", "static", "css"), { recursive: true });
  mkdirSync(path.join(to, "_expo", "static", "js", "web"), { recursive: true });
  for (const f of ["index.html", "favicon.ico"]) cpSync(path.join(client, f), path.join(to, f));
  for (const d of ["_expo/static/css", "_expo/static/js/web"]) {
    const files = readdirSync(path.join(client, d)).filter((f) => /\.(css|js)$/.test(f));
    if (files.length === 0) throw new Error(`expo-device-hub ${have} has nothing in dist/client/${d}`);
    for (const f of files) cpSync(path.join(client, d, f), path.join(to, d, f));
  }

  // scrcpy's server, where serve-emu looks for it (beside its dist/, in vendor/), so that it never fetches one.
  mkdirSync(path.join(dest, "vendor"), { recursive: true });
  writeFileSync(path.join(dest, "vendor", SCRCPY.file), await scrcpyServer(cache));

  // Licences.
  mkdirSync(path.join(dest, "licences"), { recursive: true });
  for (const [name, file] of [["serve-emu", path.join(hub, "vendor", "serve-emu", "LICENSE")], ["expo-device-hub", path.join(hub, "LICENSE")], ["ws", path.join(from, "ws", "LICENSE")], ["mediabunny", path.join(from, "mediabunny", "LICENSE")], ["busboy", path.join(from, "@fastify", "busboy", "LICENSE")]]) {
    cpSync(file, path.join(dest, "licences", `${name}.txt`));
  }
  writeFileSync(path.join(dest, "NOTICE.md"), NOTICE);

  const got = digest(dest);
  if (got !== PINNED.all && !process.env.STAGE_SERVE_EMU_DIGEST) {
    rmSync(dest, { recursive: true, force: true });
    throw new Error(`the staged serve-emu is not what was reviewed (digest ${got}, pinned ${PINNED.all}): run npm ci, or review the new copy`);
  }

  // Oerba's own front, beside what it serves.
  await build({ entryPoints: ["src/sim/emu-front.ts"], outfile: path.join(dest, "oerba", "front.mjs"), bundle: true, platform: "node", format: "esm", target: "node22", legalComments: "none", logLevel: "warning" });
  return { version: have, dir: dest };
}

// node scripts/stage-serve-emu.mjs --digest       stages into a scratch folder and prints the digest, to pin after a review;
// node scripts/stage-serve-emu.mjs --check <dir>  checks a packed Resources/serve-emu folder against it.
if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === "--digest") {
    process.env.STAGE_SERVE_EMU_DIGEST = "1";
    const dir = path.join("build", "serve-emu-digest");
    await stageServeEmu(dir);
    console.log(JSON.stringify({ all: digest(dir) }, null, 2));
    rmSync(dir, { recursive: true, force: true });
  } else if (process.argv[2] === "--check" && process.argv[3]) {
    const got = digest(process.argv[3]);
    if (got !== PINNED.all) { console.error(`the packed serve-emu is not what was reviewed (digest ${got}, pinned ${PINNED.all})`); process.exit(1); }
    if (!existsSync(path.join(process.argv[3], "oerba", "front.mjs"))) { console.error("the packed serve-emu has no front"); process.exit(1); }
    console.log("the packed serve-emu's files are what was reviewed");
  } else { console.error("usage: node scripts/stage-serve-emu.mjs --digest | --check <Resources/serve-emu>"); process.exit(2); }
}
