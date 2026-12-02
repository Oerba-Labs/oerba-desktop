/* The dev panel's device setup (0.9.0): what each platform needs before an app can run on it, in order, who does each step, and the
   command or the page for it, from what the checks read (src/devsetup/probe.ts). Pure: nothing here runs a program or reads a file,
   so a test reads every decision.

   Oerba only checks. Every step is done by the person, or by their own agent in a terminal on this Mac, from the words given here;
   Oerba installs nothing on the Mac. The one thing it puts in is Expo Go, into a simulator, at the person's first Open (src/sim/
   expogo.ts), which is the last row of each list and is not counted.

   Every word of a command is this file's own, or a value the checks read and held to a strict shape here (an Xcode's name, a
   simulator's type and runtime, the SDK's folder, an Android API level); anything else leaves the step with no command, and its
   words say where in Xcode or Android Studio it is done instead. So a command copied from here is one the person can read whole. */

export type Platform = "ios" | "android";
/** Who does a step: the person alone (an Apple ID, a password, a licence, Android Studio's first run), the person or their agent,
    or Oerba. */
export type Who = "you" | "either" | "oerba";
/** done: the check passed. next: the first step not done. waiting: after it. oerba: Oerba's own, shown and not counted. */
export type Status = "done" | "next" | "waiting" | "oerba";
/** What a step's button opens, by a name of this file's: the main process maps each to its own fixed address or app. */
export type OpenTarget = "app-store-xcode" | "xcode" | "android-download" | "android-studio";

export const STEP_IDS = ["xcode", "xcode-ready", "ios-platform", "iphone", "ios-expo-go", "studio", "sdk", "image", "emulator", "android-expo-go"] as const;
export type StepId = (typeof STEP_IDS)[number];
export const isStepId = (v: unknown): v is StepId => typeof v === "string" && (STEP_IDS as readonly string[]).includes(v);

/** The bar's words for Set up a device: a screen, Back, Check now, Start, the agent's prompt copied; or a step's command copied or its
    page or app opened, by the step's id. The main process takes no other. */
export const SETUP_ACTIONS = ["setup-ios", "setup-android", "setup-agent", "setup-cards", "setup-close", "setup-check", "setup-copy-agent", "setup-start"] as const;
export const isSetupAction = (v: unknown): v is string =>
  typeof v === "string" && ((SETUP_ACTIONS as readonly string[]).includes(v) || ((v.startsWith("copy:") || v.startsWith("open:")) && isStepId(v.slice(5))));

/** What the checks read. Every value that reaches a command is checked again here, so a stand-in cannot slip one past. */
export interface Facts {
  ios: {
    /** An Xcode in Applications, by its folder's name ("Xcode.app", "Xcode-beta.app"), or null. */
    xcode: string | null;
    /** The command line uses an Xcode (not the Command Line Tools alone), its licence is accepted and its first launch done. */
    ready: boolean;
    /** The newest available iOS runtime's identifier, or null. */
    runtime: string | null;
    /** An available iPhone simulator on this Mac. */
    iphone: boolean;
    /** The newest iPhone that runtime supports, to make one by: its type's identifier and name; null if none was read. */
    iphoneType: { id: string; name: string } | null;
  };
  android: {
    /** Android Studio in Applications. */
    studio: boolean;
    /** The SDK's folder, where one is: as the person would type it (~/Library/Android/sdk), or absolute. */
    sdk: string | null;
    /** adb and the emulator, in the SDK. */
    tools: boolean;
    /** Google's SDK licence, accepted (the SDK's licences folder holds it). */
    licences: boolean;
    /** The newest Android platform in the SDK (36 for android-36), or null. */
    api: number | null;
    /** An arm64 system image in the SDK. */
    image: boolean;
    /** An Android virtual device (an emulator) made. */
    avd: boolean;
    /** The SDK's command-line tools (sdkmanager, avdmanager). */
    cmdline: boolean;
    /** Homebrew, at its usual place. */
    brew: boolean;
  };
}

export interface Step {
  id: StepId;
  title: string;
  detail: string;
  who: Who;
  status: Status;
  /** One command for a terminal on this Mac, or null where the step is done in an app. */
  command: string | null;
  open: OpenTarget | null;
  /** The open button's words. */
  openLabel: string;
  /** What ticks it, said under the next step. */
  ticks: string;
}

export interface PlatformView {
  platform: Platform;
  title: string;
  steps: Step[];
  /** The steps done, and of how many: Oerba's own is not counted. */
  done: number;
  total: number;
  /** Every step but Oerba's done: the platform can be used. */
  ready: boolean;
  /** The next step's title, or null when ready. */
  next: string | null;
}

/** An Xcode's folder in Applications: Xcode.app, Xcode-beta.app, Xcode 27.app, nothing with a quote, a slash or a shell's word in it. */
export const isXcodeName = (v: unknown): v is string => typeof v === "string" && /^Xcode[A-Za-z0-9 ._-]{0,40}\.app(?![\s\S])/.test(v);
export const isRuntimeId = (v: unknown): v is string => typeof v === "string" && /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9]{1,3}(?:-[0-9]{1,3}){0,2}(?![\s\S])/.test(v);
export const isIphoneTypeId = (v: unknown): v is string => typeof v === "string" && /^com\.apple\.CoreSimulator\.SimDeviceType\.iPhone-[A-Za-z0-9-]{1,40}(?![\s\S])/.test(v);
/** A simulator's name, as a command gives it in double quotes: letters, digits, spaces and ().- alone. */
export const isDeviceName = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9 ().-]{1,40}(?![\s\S])/.test(v);
/** The SDK's folder as a command may name it: ~/ or / then letters, digits, spaces and ._/- alone, never "..". */
export const isSdkPath = (v: unknown): v is string => typeof v === "string" && /^(?:~\/|\/)[A-Za-z0-9 ._/-]{1,300}(?![\s\S])/.test(v) && !v.split("/").includes("..");
export const isApi = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 21 && v <= 99;

/** The longest command the bar shows whole; every command here is shorter, whatever the Mac said (the steps' tests hold it). */
export const COMMAND_MAX = 400;
/** The longest SDK path put into a command: the emulator's, the longest, is then under COMMAND_MAX. */
const SDK_IN_COMMAND = 200;

/** The SDK's folder in a command: ~/… bare, so the shell makes it the home; an absolute one in single quotes when it has a space. */
const sdkWord = (sdk: string): string => (sdk.includes(" ") ? (sdk.startsWith("~/") ? `~/'${sdk.slice(2)}'` : `'${sdk}'`) : sdk);

/** The system image an emulator is made from: the newest platform's, with Google Play, for Apple silicon. */
export const imagePackage = (api: number): string => `system-images;android-${api};google_apis_playstore;arm64-v8a`;
/** The emulator's name, as Oerba suggests it. */
export const AVD_NAME = "Oerba_Pixel";
/** Android 36 when the SDK has no platform yet to say which is newest. */
export const DEFAULT_API = 36;

/** The steps for iOS, in order, from what was read. */
export function iosSteps(f: Facts["ios"]): Step[] {
  const xcode = isXcodeName(f.xcode) ? f.xcode : null;
  const app = `/Applications/${xcode ?? "Xcode.app"}`;
  const type = f.iphoneType && isIphoneTypeId(f.iphoneType.id) && isDeviceName(f.iphoneType.name) ? f.iphoneType : null;
  const runtime = isRuntimeId(f.runtime) ? f.runtime : null;
  const steps: Omit<Step, "status">[] = [
    { id: "xcode", title: "Xcode", detail: "Apple's tools for iPhone apps, free in the App Store, signed in with your Apple ID. About 3 GB.", who: "you", command: null, open: "app-store-xcode", openLabel: "Open the App Store", ticks: "Ticks when Xcode is in Applications." },
    { id: "xcode-ready", title: "Xcode chosen, its licence accepted", detail: "The command line uses this Xcode, and its first run is done. Needs your password.", who: "you", command: `sudo xcode-select -s ${app.includes(" ") ? `'${app}'` : app} && sudo xcodebuild -license accept && sudo xcodebuild -runFirstLaunch`, open: "xcode", openLabel: "Open Xcode", ticks: "Ticks when the licence is accepted and the first run done." },
    { id: "ios-platform", title: "The iOS platform", detail: "The system an iPhone simulator runs, about 8 GB. In Xcode, Settings › Components, or by one command:", who: "either", command: "xcodebuild -downloadPlatform iOS", open: "xcode", openLabel: "Open Xcode", ticks: "Ticks when Xcode lists an iOS runtime." },
    { id: "iphone", title: "An iPhone simulator", detail: type && runtime ? "Usually made with the platform. If not, one command makes it:" : "Usually made with the platform. If not, in Xcode: Window › Devices and Simulators, then +.", who: "either", command: type && runtime ? `xcrun simctl create "${type.name}" ${type.id} ${runtime}` : null, open: type && runtime ? null : "xcode", openLabel: "Open Xcode", ticks: "Ticks when an iPhone simulator is listed." },
  ];
  const done = [xcode !== null || f.ready, f.ready, runtime !== null, f.iphone];
  return [...withStatus(steps, done), oerbaStep("ios-expo-go", "Expo Go in the simulator", "Put in by Oerba the first time you open an app, the build for its Expo SDK, checked before it goes in.")];
}

/** The steps for Android, in order, from what was read. */
export function androidSteps(f: Facts["android"]): Step[] {
  const sdk = isSdkPath(f.sdk) ? f.sdk : null;
  const api = isApi(f.api) ? f.api : DEFAULT_API;
  // The commands want the SDK's command-line tools; without them, Android Studio's Device Manager does both steps. So does an SDK
  // whose path is long enough that a command would not be shown whole (COMMAND_MAX): what is copied is always what was read.
  const tool = (name: string): string | null => (sdk !== null && sdk.length <= SDK_IN_COMMAND && f.cmdline ? `${sdkWord(`${sdk}/cmdline-tools/latest/bin/${name}`)}` : null);
  const sdkmanager = tool("sdkmanager");
  const avdmanager = tool("avdmanager");
  const steps: Omit<Step, "status">[] = [
    { id: "studio", title: "Android Studio", detail: f.brew ? "Free, from Google, about 1.4 GB. Download it, or with Homebrew:" : "Free, from Google, about 1.4 GB.", who: "either", command: f.brew ? "brew install --cask android-studio" : null, open: "android-download", openLabel: "Open the download page", ticks: "Ticks when Android Studio is in Applications." },
    { id: "sdk", title: "The Android SDK and its licences", detail: "Open Android Studio once, choose Standard and accept Google's licences: it brings the SDK, adb and the emulator.", who: "you", command: null, open: "android-studio", openLabel: "Open Android Studio", ticks: "Ticks when the SDK holds adb, the emulator and the accepted licence." },
    { id: "image", title: "An Android system image", detail: sdkmanager ? `Android ${api} with Google Play, for Apple silicon, about 2 GB:` : "In Android Studio: Device Manager, then +, then a Pixel: it fetches the system image as it makes the emulator.", who: "either", command: sdkmanager ? `${sdkmanager} "${imagePackage(api)}"` : null, open: sdkmanager ? null : "android-studio", openLabel: "Open Android Studio", ticks: "Ticks when the SDK holds a system image." },
    { id: "emulator", title: "An emulator", detail: avdmanager ? "A Pixel for the app to run on:" : "In Android Studio: Device Manager, then +, then a Pixel.", who: "either", command: avdmanager ? `${avdmanager} create avd -n ${AVD_NAME} -d pixel_9 -k "${imagePackage(api)}"` : null, open: avdmanager ? null : "android-studio", openLabel: "Open Android Studio", ticks: "Ticks when an emulator is listed." },
  ];
  const done = [f.studio, sdk !== null && f.tools && f.licences, f.image, f.avd];
  return [...withStatus(steps, done), oerbaStep("android-expo-go", "Expo Go in the emulator", "Put in by Oerba once the dev panel runs Android apps, in a later version: the build for the app's Expo SDK, checked before it goes in.")];
}

function withStatus(steps: Omit<Step, "status">[], done: boolean[]): Step[] {
  let nextGiven = false;
  return steps.map((s, i) => {
    if (done[i]) return { ...s, status: "done" };
    const status: Status = nextGiven ? "waiting" : "next";
    nextGiven = true;
    return { ...s, status };
  });
}

const oerbaStep = (id: StepId, title: string, detail: string): Step => ({ id, title, detail, who: "oerba", status: "oerba", command: null, open: null, openLabel: "", ticks: "" });

export function platformView(platform: Platform, f: Facts): PlatformView {
  const steps = platform === "ios" ? iosSteps(f.ios) : androidSteps(f.android);
  const counted = steps.filter((s) => s.who !== "oerba");
  const done = counted.filter((s) => s.status === "done").length;
  const next = counted.find((s) => s.status === "next") ?? null;
  return { platform, title: platform === "ios" ? "iOS" : "Android", steps, done, total: counted.length, ready: done === counted.length, next: next?.title ?? null };
}

/** The step of this id, from what was read, or null. */
export function stepOf(id: StepId, f: Facts): Step | null {
  return [...iosSteps(f.ios), ...androidSteps(f.android)].find((s) => s.id === id) ?? null;
}

/** What is left, as a prompt for the person's own agent (Claude Code, OpenCode or another) in a terminal on this Mac: the platforms
    asked for, their steps not done, in order, each with its command; the person's own marked, for the agent to stop at. Oerba's own
    step is left out: Oerba does it. */
export function agentPrompt(f: Facts, platforms: readonly Platform[]): string {
  const lines: string[] = ["Set up this Mac to run apps in Oerba's dev panel. Check each step before doing it, and skip what is already done."];
  let n = 0;
  for (const p of platforms) {
    const left = platformView(p, f).steps.filter((s) => s.who !== "oerba" && s.status !== "done");
    if (left.length === 0) continue;
    lines.push("", p === "ios" ? "iOS" : "Android");
    for (const s of left) {
      n++;
      if (s.who === "you") lines.push(`${n}. MINE: ${s.title}. ${s.detail} I do this myself: stop here and tell me.`);
      else if (s.command) lines.push(`${n}. ${s.title}:`, `   ${s.command}`);
      else lines.push(`${n}. MINE: ${s.title}. ${s.detail} I do this myself: stop here and tell me.`);
    }
  }
  if (n === 0) return "Nothing is left to set up on this Mac for Oerba's dev panel.";
  lines.push("", "Never use sudo, and install nothing that is not on this list. Tell me what you ran.");
  return lines.join("\n");
}

/** How many steps the prompt leaves to the agent, and how many to the person. */
export function promptCounts(f: Facts, platforms: readonly Platform[]): { left: number; mine: number } {
  let left = 0;
  let mine = 0;
  for (const p of platforms) {
    for (const s of platformView(p, f).steps) {
      if (s.who === "oerba" || s.status === "done") continue;
      left++;
      if (s.who === "you" || !s.command) mine++;
    }
  }
  return { left, mine };
}
