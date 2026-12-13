/* A look at the emulator, made small enough to send (0.14.0; src/present/drive.ts): serve-emu's screenshot is a PNG of the device's own
   size (a tall phone is over two thousand pixels), and its own scaling and JPEG want `sharp`, which is not carried. So the app scales
   it here, with Electron's nativeImage, to at most LOOK_WIDTH pixels wide (never larger than it was) and encodes it as a JPEG, and says
   the size of what it made: the workspace turns a tap at a pixel of this picture into a fraction of the screen. */

import { nativeImage } from "electron";
import { isPng, LOOK_QUALITY, LOOK_WIDTH } from "../present/drive";

export function scaleShot(png: Uint8Array): { jpeg: Uint8Array; width: number; height: number } | null {
  if (!isPng(png)) return null;
  const image = nativeImage.createFromBuffer(Buffer.from(png));
  if (image.isEmpty()) return null;
  const from = image.getSize();
  if (from.width < 1 || from.height < 1) return null;
  const small = from.width > LOOK_WIDTH ? image.resize({ width: LOOK_WIDTH, quality: "best" }) : image;
  const size = small.getSize();
  const jpeg = small.toJPEG(LOOK_QUALITY);
  return jpeg.length > 0 && size.width > 0 && size.height > 0 ? { jpeg, width: size.width, height: size.height } : null;
}
