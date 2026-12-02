/* What Set up a device touches on this Mac (0.9.0): the disk its checks read, a command put on the clipboard, and a page or an app
   opened, each by a name of steps.ts's own mapped here to a fixed address or bundle id. The self-test replaces all three, so that a run
   reads none of the Mac's files, neither writes the person's clipboard nor opens the App Store. */

import { clipboard, shell } from "electron";
import { simulator } from "../sim/run";
import { realDisk, type Disk } from "./probe";
import type { OpenTarget } from "./steps";

/** Xcode in the App Store, and Google's page for Android Studio. */
export const SETUP_LINKS: Readonly<Record<string, string>> = {
  "app-store-xcode": "macappstore://apps.apple.com/app/id497799835",
  "android-download": "https://developer.android.com/studio",
};
/** Xcode and Android Studio, opened by bundle id: never by name or path. */
export const SETUP_APPS: Readonly<Record<string, string>> = {
  xcode: "com.apple.dt.Xcode",
  "android-studio": "com.google.android.studio",
};

export const mac: { disk: Disk; copy(text: string): void; open(target: OpenTarget): void } = {
  disk: realDisk,
  copy(text: string): void { clipboard.writeText(text); },
  open(target: OpenTarget): void {
    const link = Object.prototype.hasOwnProperty.call(SETUP_LINKS, target) ? SETUP_LINKS[target] : undefined;
    const bundle = Object.prototype.hasOwnProperty.call(SETUP_APPS, target) ? SETUP_APPS[target] : undefined;
    // Straight to the system's opener, not through the link-out gate (external.open): the gate is for addresses a page named, held to a
    // press and a rate; these are two constants of this file, chosen by a step's name, so there is nothing for it to judge.
    if (link) void shell.openExternal(link).catch(() => undefined);
    else if (bundle) void simulator.run("/usr/bin/open", ["-b", bundle], 15_000).catch(() => undefined);
  },
};
