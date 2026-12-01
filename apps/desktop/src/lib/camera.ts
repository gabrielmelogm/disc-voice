import { voice } from "@/locales/voice";

export function cameraError(error: unknown): string {
  // DOMException is not an Error in every WebView/realm.
  const name = typeof error === "object" && error !== null && "name" in error
    ? String(error.name)
    : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return voice.t("cameraDenied");
    case "NotFoundError":
      return voice.t("webcamNotFound");
    case "NotReadableError":
      return voice.t("webcamUnreadable");
    case "OverconstrainedError":
      return voice.t("selectedCameraUnavailable");
    default:
      return error instanceof Error ? error.message : String(error);
  }
}

export function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

/**
 * getUserMedia cannot be aborted. An epoch makes late permission responses
 * release their tracks instead of reactivating a stopped/unmounted camera.
 */
export class CameraSession {
  private epoch = 0;
  private stream: MediaStream | null = null;

  constructor(private media: Pick<MediaDevices, "getUserMedia">) {}

  async start(deviceId: string): Promise<MediaStream | null> {
    this.stop();
    const epoch = this.epoch;
    const stream = await this.media.getUserMedia({
      audio: false,
      video: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    if (epoch !== this.epoch) {
      stopStream(stream);
      return null;
    }
    this.stream = stream;
    return stream;
  }

  stop() {
    this.epoch += 1;
    stopStream(this.stream);
    this.stream = null;
  }
}
