import { describe, expect, it } from "vitest";
import { heicAsJpeg, photoName } from "./photoName.ts";

describe("naming a phone's photo by what it is", () => {
  it.each([
    ["image", "image/jpeg", "image.jpg"],
    ["IMG_0042.HEIC", "image/jpeg", "IMG_0042.jpg"],
    ["IMG_0042.heif", "image/png", "IMG_0042.png"],
    ["IMG_0042.JPG", "image/jpeg", "IMG_0042.JPG"],
    ["shot.webp", "image/webp", "shot.webp"],
    ["image", "image/heic", "image"],
    ["notes.txt", "text/plain", "notes.txt"],
    ["report", "application/pdf", "report"],
    [".HEIC", "image/jpeg", "photo.jpg"],
  ])("%s (%s) → %s", (name, type, named) => expect(photoName(name, type)).toBe(named));

  it("leaves a file that is not HEIC alone, and a HEIC this browser can't read as it is", async () => {
    const jpeg = new File(["x"], "a.jpg", { type: "image/jpeg" });
    expect(await heicAsJpeg(jpeg)).toBe(jpeg);
    // no createImageBitmap here (or it fails): the original goes up
    const heic = new File(["x"], "IMG_1.HEIC", { type: "image/heic" });
    expect(await heicAsJpeg(heic)).toBe(heic);
  });
});
