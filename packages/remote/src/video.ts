/**
 * The box's picture, which arrives as an ordinary USB camera: finding it among the cameras, its size,
 * frame rate and delay, and a JPEG of what's on screen.
 */

/** MacroSilicon capture chips: MS2130 (NanoKVM-USB, Bubble Pocket), MS2130S and the USB 2 MS2109. */
export const CAPTURE_USB_IDS = ["345f:2130", "345f:2132", "534d:2109"];

/** What agents look through: the app gives one made from the video (see `screenshot`). */
export interface PictureSource {
  /** the box's current picture, the whole of the other screen, already scaled to a sensible size */
  grab(): Promise<{ jpeg: Uint8Array; width: number; height: number }>;
  /** the size `grab` would give now, if it can tell cheaply */
  size?(): { width: number; height: number } | null;
}

export interface CameraInfo {
  deviceId: string;
  kind: string;
  /** Chrome appends the USB ids, as in "USB3 Video (345f:2130)"; empty until camera access is allowed */
  label: string;
}

const usbId = (label: string) => /\(([0-9a-f]{4}:[0-9a-f]{4})\)\s*$/i.exec(label)?.[1].toLowerCase() ?? null;

export function looksLikeCaptureBox(label: string): boolean {
  const id = usbId(label);
  if (id) return CAPTURE_USB_IDS.includes(id);
  return /^(usb[23]?(\.0)? video|nanokvm)/i.test(label.trim());
}

/**
 * The camera to show. Only the one remembered or one that looks like the box is picked by itself:
 * picking any camera could put the person's own webcam on screen, where an agent may be looking.
 */
export function chooseCaptureDevice(devices: readonly CameraInfo[], rememberedId?: string): { chosen: CameraInfo | null; choices: CameraInfo[] } {
  const choices = devices.filter((d) => d.kind === "videoinput");
  const chosen = choices.find((d) => d.deviceId === rememberedId) ?? choices.find((d) => looksLikeCaptureBox(d.label)) ?? null;
  return { chosen, choices };
}

export function fitSize(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The parts of requestVideoFrameCallback's metadata used (https://wicg.github.io/video-rvfc/). */
export interface FrameMeta {
  width: number;
  height: number;
  presentedFrames: number;
  expectedDisplayTime: number;
  /** when the frame reached this computer; cameras have it, files don't */
  captureTime?: number;
}

export interface PictureStats {
  width: number;
  height: number;
  /** frames per second over the last second or so */
  fps: number | null;
  /**
   * From the frame arriving here over USB to it being shown, in ms. It leaves out the other computer
   * and the box itself, which nothing on this side can measure. Null if the browser doesn't say.
   */
  delayMs: number | null;
}

export class PictureMeter {
  private samples: FrameMeta[] = [];

  add(meta: FrameMeta): PictureStats {
    this.samples.push(meta);
    while (this.samples.length > 2 && meta.expectedDisplayTime - this.samples[1].expectedDisplayTime >= 1000) this.samples.shift();
    const first = this.samples[0];
    const ms = meta.expectedDisplayTime - first.expectedDisplayTime;
    const delays = this.samples.flatMap((s) => (s.captureTime === undefined ? [] : [s.expectedDisplayTime - s.captureTime]));
    return {
      width: meta.width,
      height: meta.height,
      fps: ms > 0 ? Math.round(((meta.presentedFrames - first.presentedFrames) * 1000) / ms) : null,
      delayMs: delays.length ? Math.max(0, Math.round(delays.reduce((a, b) => a + b, 0) / delays.length)) : null,
    };
  }
}

export interface VideoLike {
  videoWidth: number;
  videoHeight: number;
  requestVideoFrameCallback(cb: (now: number, meta: FrameMeta) => void): number;
  cancelVideoFrameCallback(handle: number): void;
}

export function watchPicture(video: VideoLike, onStats: (s: PictureStats) => void): () => void {
  const meter = new PictureMeter();
  let handle = 0;
  const frame = (_now: number, meta: FrameMeta) => {
    handle = video.requestVideoFrameCallback(frame);
    onStats(meter.add(meta));
  };
  handle = video.requestVideoFrameCallback(frame);
  return () => video.cancelVideoFrameCallback(handle);
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext(kind: "2d"): { drawImage(image: never, x: number, y: number, w: number, h: number): void } | null;
  toBlob(cb: (blob: Blob | null) => void, type: string, quality: number): void;
}

/** A JPEG of the current frame. Also the picture agents get, so it is scaled to `maxEdge`. */
export async function screenshot(
  video: { videoWidth: number; videoHeight: number },
  opts: { maxEdge?: number; quality?: number; canvas?: () => CanvasLike } = {},
): Promise<{ jpeg: Uint8Array; width: number; height: number }> {
  if (!video.videoWidth || !video.videoHeight) throw new Error("There's no picture yet. Check that the other computer is on and the cable is in.");
  const size = fitSize(video.videoWidth, video.videoHeight, opts.maxEdge ?? 1920);
  const canvas = opts.canvas?.() ?? (document.createElement("canvas") as unknown as CanvasLike);
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This computer couldn't draw the screenshot.");
  ctx.drawImage(video as never, 0, 0, size.width, size.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", opts.quality ?? 0.8));
  if (!blob) throw new Error("This computer couldn't save the screenshot.");
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), ...size };
}
