/* The preload of the dev panel's bar, and of nothing else: four calls through contextBridge, and nothing at all unless the page
   is the bundled bar in its own top frame. The main process checks the sender again on every message. */

import { contextBridge, ipcRenderer } from "electron";
import { isSetupAction } from "./devsetup/steps";

type Action = "devices" | "close" | "tab-ios" | "tab-android" | "tab-browser" | "ports" | "reload" | "devtools" | "size-phone" | "size-tablet" | "size-desktop" | "size-fill" | "open-link" | "split" | "expand" | "stop-drive";
const ACTIONS: readonly string[] = ["devices", "close", "tab-ios", "tab-android", "tab-browser", "ports", "reload", "devtools", "size-phone", "size-tablet", "size-desktop", "size-fill", "open-link", "split", "expand", "stop-drive"];
// The grip's drag (0.7.1): where in the grip it was taken, the pointer's place on the screen as it moves and where it was let go; or
// an arrow key's step. A number alone goes with each.
const PHASES: readonly string[] = ["start", "move", "end", "nudge"];

const bundled = location.protocol === "oerba-app:" && location.host === "app" && location.pathname === "/simbar/simbar.html" && window.top === window;

if (bundled) {
  contextBridge.exposeInMainWorld("oerbaSimbar", {
    getState: (): Promise<unknown> => ipcRenderer.invoke("simbar:get"),
    onState: (cb: (state: unknown) => void): void => { ipcRenderer.on("simbar:state", (_event, state: unknown) => cb(state)); },
    // The bar's own words alone, and the main process acts on nothing else (src/sim/panel.ts): no device and no port is named here.
    // Set up a device's (0.9.0) are a screen's name, or a step's id after copy: or open: (src/devsetup/steps.ts, isSetupAction).
    act: (action: Action | string): Promise<void> => ipcRenderer.invoke("simbar:act", ACTIONS.includes(action) || isSetupAction(action) ? action : ""),
    resize: (phase: string, x: number): void => {
      if (PHASES.includes(phase) && typeof x === "number" && Number.isFinite(x)) ipcRenderer.send("simbar:resize", phase, x);
    },
  });
}
