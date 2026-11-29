/* Where the app sends Oerba's page: a hash route on app.oerba.dev, built from checked parts only. Pure. */

import { plainName } from "./text";
import { workspaceKey } from "../sim/remember";

export const HOME = "#/";
export const CHAT = "#/chat";

/** A workspace's page at Oerba's own route, `#/ws/<owner>/<name>`, or null for a name that is not plain. */
export function workspaceRoute(owner: unknown, name: unknown): string | null {
  const o = plainName(owner);
  const n = plainName(name);
  return o === null || n === null ? null : `#/ws/${encodeURIComponent(o)}/${encodeURIComponent(n)}`;
}

const SAFE_ROUTE = /^#\/[A-Za-z0-9._@%~/-]{0,300}(?![\s\S])/;

/** Only a route this module could have made is ever put in a page's address. */
export const safeRoute = (route: unknown): route is string => typeof route === "string" && SAFE_ROUTE.test(route) && !route.includes("..");

/** The workspace room a page's address is at, as `owner/name` in lower case (src/sim/remember.ts, workspaceKey), or null: Oerba's
    `#/ws/<owner>/<name>`, with or without a door after it (`/editor`): the only two shapes Oerba makes for a room (fburl's order.ts,
    workspaceHref, and palette.ts), the second put back to the first at once. The dev panel belongs to a room and steps aside
    elsewhere (0.6.4). Pure; that the page is Oerba's is the caller's to check. */
export function roomOf(url: string): string | null {
  let hash: string;
  try { hash = new URL(url).hash; } catch { return null; }
  const m = /^#\/ws\/([^/?#]{1,200})\/([^/?#]{1,200})(?:\/[a-z]{1,12})?\/?$/.exec(hash);
  if (!m) return null;
  try { return workspaceKey(decodeURIComponent(m[1]!), decodeURIComponent(m[2]!)); } catch { return null; }
}
