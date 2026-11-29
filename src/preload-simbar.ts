/* The preload of the dev panel's bar, and of nothing else: three calls through contextBridge, and nothing at all unless the page
   is the bundled bar in its own top frame. The main process checks the sender again on every message. */

import { contextBridge, ipcRenderer } from "electron";

type Action = "devices" | "close" | "tab-device" | "tab-browser" | "ports" | "reload" | "devtools" | "size-phone" | "size-tablet" | "size-desktop";
const ACTIONS: readonly string[] = ["devices", "close", "tab-device", "tab-browser", "ports", "reload", "devtools", "size-phone", "size-tablet", "size-desktop", "open-link"];

const bundled = location.protocol === "oerba-app:" && location.host === "app" && location.pathname === "/simbar/simbar.html" && window.top === window;

if (bundled) {
  contextBridge.exposeInMainWorld("oerbaSimbar", {
    getState: (): Promise<unknown> => ipcRenderer.invoke("simbar:get"),
    onState: (cb: (state: unknown) => void): void => { ipcRenderer.on("simbar:state", (_event, state: unknown) => cb(state)); },
    // The bar's own words alone, and the main process acts on nothing else (src/sim/panel.ts): no device and no port is named here.
    act: (action: Action): Promise<void> => ipcRenderer.invoke("simbar:act", ACTIONS.includes(action) ? action : ""),
  });
}
