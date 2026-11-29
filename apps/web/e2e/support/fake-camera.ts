import { resolve } from "node:path";

/** Chromium and Edge support a native file-backed fake camera. */
export function fakeCameraArgs(): string[] {
  const video = process.env.PLAYWRIGHT_CAMERA_VIDEO;
  const args = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"];
  if (video) args.push(`--use-file-for-fake-video-capture=${resolve(video)}`);
  return args;
}
