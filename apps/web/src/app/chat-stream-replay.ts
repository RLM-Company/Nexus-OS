/** Each reopened event stream starts with a persisted prefix at sequence zero. */
export function createChatStreamReplay() {
  let activeMessage: string | null = null;
  let nextSequence = 0;
  let text = "";
  return {
    reopen() {
      activeMessage = null;
      nextSequence = 0;
      text = "";
    },
    accept(messageId: string, sequence: number, delta: string): string | null {
      if (!Number.isSafeInteger(sequence) || sequence < 0) return null;
      if (activeMessage !== messageId) {
        if (sequence !== 0 || activeMessage !== null) return null;
        activeMessage = messageId;
      }
      // Appending an out-of-order suffix would permanently corrupt the preview.
      if (sequence !== nextSequence) return null;
      nextSequence++;
      text += delta;
      return text;
    }
  };
}
