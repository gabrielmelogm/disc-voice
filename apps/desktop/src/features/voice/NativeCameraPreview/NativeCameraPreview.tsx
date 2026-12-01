import { useT } from "@/i18n";
import { nativeCamera } from "@/lib/nativeCamera";
import { devices } from "@/locales/devices";
import { NativeFramePreview } from "@/features/voice/NativeFramePreview";

/** Live preview of the native camera (Linux). */
export function NativeCameraPreview({ active, mirrored, onError }: {
  active: boolean;
  mirrored: boolean;
  onError: (message?: string) => void;
}) {
  const t = useT(devices);
  return (
    <NativeFramePreview
      active={active}
      pull={nativeCamera.frame}
      label={t("webcamPreview")}
      mirrored={mirrored}
      onError={onError}
    />
  );
}
