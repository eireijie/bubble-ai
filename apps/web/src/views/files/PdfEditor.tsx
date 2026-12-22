import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";

/**
 * One PDF, open for filling in and marking up. FilesView shows it in place of the file list and
 * column; `onBack` returns to the folder it was opened from.
 */
export function PdfEditor({ entry, onBack }: { entry: DriveEntry; onBack: () => void }) {
  return null;
}
