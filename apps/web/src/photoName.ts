const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/bmp": "bmp" };

/**
 * A phone's photo, named by what it is. Phones hand over photos called "image" (no extension) or
 * ".HEIC" holding a JPEG, and chat decides whether to show a picture from the file's name, so
 * those stayed grey file chips that downloaded instead of opening.
 */
export function photoName(name: string, type: string): string {
  const ext = EXTENSION[type];
  if (!ext || /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name)) return name;
  return `${name.replace(/\.(heic|heif)$/i, "") || "photo"}.${ext}`;
}

/**
 * A HEIC photo as a JPEG, where this browser can read one (Safari can; Chrome can't, and then it
 * goes up as it is). Every other browser and app shows a JPEG.
 */
export async function heicAsJpeg(file: File): Promise<File> {
  if (!/^image\/hei[cf]$/i.test(file.type) && !/\.hei[cf]$/i.test(file.name)) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.9));
    return blob ? new File([blob], photoName(file.name, "image/jpeg"), { type: "image/jpeg" }) : file;
  } catch {
    return file;
  }
}
