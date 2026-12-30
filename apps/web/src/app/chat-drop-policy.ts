/** Drop only files through the exact same ChatAttachmentPicker pipeline as the paperclip. */
export function droppedComposerFiles(
  transfer: Pick<DataTransfer, "types" | "files"> | null,
  { disabled, reading }: { disabled: boolean; reading: boolean }
): File[] {
  if (!transfer || disabled || reading || !Array.from(transfer.types).includes("Files")) return [];
  // Keep the batch intact so dropped and selected files share validation and errors.
  return Array.from(transfer.files);
}
