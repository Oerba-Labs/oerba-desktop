/* A look at the emulator, made small enough to send (0.14.0; src/present/drive.ts): serve-emu's screenshot is a PNG of the device's own
   size (a tall phone is over two thousand pixels), and its own scaling and JPEG want `sharp`, which is not carried. So the app scales
   it here, with Electron's nativeImage, to at most 540 pixels wide (never larger than it was) and encodes it as a JPEG, and if that is
   over what the workspace takes (MAX_LOOK_BYTES) encodes it again at a lower quality, then narrower, until it is under. It says the size
   of what it made: the workspace turns a tap at a pixel of this picture into a fraction of the screen. Null where no step is small
   enough, or the bytes are no picture. */

import { nativeImage } from "electron";
import { isPng, LOOK_LADDER, MAX_LOOK_BYTES } from "../present/drive";

export function scaleShot(png: Uint8Array, limit = MAX_LOOK_BYTES): { jpeg: Uint8Array; width: number; height: number } | null {
  if (!isPng(png)) return null;
  const image = nativeImage.createFromBuffer(Buffer.from(png));
  if (image.isEmpty()) return null;
  const from = image.getSize();
  if (from.width < 1 || from.height < 1) return null;
  for (const [width, quality] of LOOK_LADDER) {
    const small = from.width > width ? image.resize({ width, quality: "best" }) : image;
    const size = small.getSize();
    const jpeg = small.toJPEG(quality);
    if (jpeg.length > 0 && jpeg.length <= limit && size.width > 0 && size.height > 0) return { jpeg, width: size.width, height: size.height };
  }
  return null;
}
