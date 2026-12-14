/* How the setup screen runs Tailscale's program: no shell, a time limit, a size limit, and the variables the probe names added
   to the app's own environment. Apart from main.ts so that a test can run it. */

import { execFile } from "node:child_process";
import type { RunStatus } from "./probes";

export const runStatus: RunStatus = (file, args, env) => new Promise((resolve) => {
  execFile(file, [...args], { timeout: 5000, maxBuffer: 4_000_000, windowsHide: true, env: { ...process.env, ...env } },
    (_err, stdout) => resolve(stdout ? String(stdout) : null));
});
