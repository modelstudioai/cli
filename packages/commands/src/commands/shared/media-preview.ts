import { imageFileToDataUri, isDataUri, redactDataUri, type Client } from "bailian-cli-core";
import { isHttpUrl } from "./translation.ts";

/** Options for dry-run local media that would otherwise temporary-upload. */
type PreviewMediaOptions = {
  /** Token Plan local images preview as Data URIs (real path skips temporary upload). */
  inlineLocalImageAsDataUri?: boolean;
  /** Offline temporary-upload gate matching a real uploadFile call. */
  temporaryUpload?: () => void;
};

/** Build temporary-upload preview options from the active client connection. */
export function temporaryUploadPreviewOptions(
  client: Client,
): PreviewMediaOptions["temporaryUpload"] {
  return () => client.assertTemporaryUploadSupported();
}

/** Dry-run media preview without network I/O; redact Data URIs before local-file markers. */
export function previewMediaUrl(value: string, options?: PreviewMediaOptions): string {
  if (isHttpUrl(value) || value.startsWith("oss://")) return value;
  if (isDataUri(value)) return redactDataUri(value);
  if (options?.inlineLocalImageAsDataUri) {
    return redactDataUri(imageFileToDataUri(value));
  }
  options?.temporaryUpload?.();
  return `<local-file:${value};pending-upload>`;
}
