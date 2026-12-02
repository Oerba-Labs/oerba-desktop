// What Oerba Desktop carries of Expo's serve-emu (Apache-2.0, in Expo's expo-device-hub 0.26.1): its router, the adapter from a ws
// socket, and ws's server, bundled by scripts/stage-serve-emu.mjs into Resources/serve-emu/dist/serve-emu.mjs, unchanged.
// serve-emu's own command and server (Bun's), its page and the hub's server (which also mounts serve-sim) are not carried.
export { createRouter, fromWsSocket } from "../node_modules/expo-device-hub/vendor/serve-emu/dist/middleware.js";
export { WebSocketServer } from "ws";
