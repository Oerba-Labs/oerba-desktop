// A live run of the Android dev panel on this Mac: node scripts/emu-panel-live.mjs <AVD name> [out-dir], with EMU_LIVE_EXPOGO=1 to
// run the whole press too. It needs Android's SDK and that emulator; it boots it with no window if it is not running, and stops it at
// the end if it did. On the device it taps the Phone icon, types into the dial pad, presses Home and, with EMU_LIVE_EXPOGO=1, puts
// in Expo Go (the carried APK) and opens an address in it. It bundles scripts/live/emu-panel-main.ts with the app's own code into a
// temporary folder beside the bar's bundled files, and runs it with this repository's Electron, with the helper as the packed app
// carries it (scripts/stage-serve-emu.mjs). Run `npm run build` first.
import { build } from "esbuild";
import { stageServeEmu } from "./stage-serve-emu.mjs";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const [avd = "", outArg] = process.argv.slice(2);
if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(avd)) { console.error("usage: node scripts/emu-panel-live.mjs <AVD name> [out-dir]"); process.exit(2); }
const dir = mkdtempSync(path.join(tmpdir(), "emu-panel-live-"));
const out = path.resolve(outArg ?? dir);
await build({ entryPoints: ["scripts/live/emu-panel-main.ts"], outfile: path.join(dir, "main.js"), bundle: true, platform: "node", format: "cjs", target: "node24", external: ["electron"], logLevel: "warning" });
cpSync("dist/preload-simbar.js", path.join(dir, "preload-simbar.js"));
cpSync("dist/simbar", path.join(dir, "simbar"), { recursive: true });
writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "oerba-emu-panel-live", version: "0.0.0", main: "main.js" }));
// The helper is found beside the bundle in a development run (src/sim/emu-server.ts).
await stageServeEmu(path.join(dir, "resources", "serve-emu"));
const electron = path.resolve("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
try {
  execFileSync(electron, [dir], { stdio: "inherit", env: { ...process.env, EMU_LIVE_AVD: avd, EMU_LIVE_OUT: out } });
} catch { process.exit(1); }
