import { open } from "node:fs/promises";

/** Only the end of a larger transcript is read. */
export const TRANSCRIPT_MAX_BYTES = 32 * 1024 * 1024;
/** Small enough that parsing one chunk does not hold the event loop for long. */
const CHUNK_BYTES = 256 * 1024;
const NEWLINE = 0x0a;

/**
 * Read a JSONL transcript in chunks and pass on whole lines. The last call may
 * hold a line with no newline yet. Resolves false when there was no text, and
 * rejects when the file cannot be read.
 */
export async function streamTranscript(
  path: string,
  onText: (text: string) => void,
  maxBytes = TRANSCRIPT_MAX_BYTES,
): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    let pos = Math.max(0, size - maxBytes);
    // Starting mid-file: the first line is cut off, unless it is the only one.
    let dropFirstLine = pos > 0;
    let carry: Buffer[] = [];
    let any = false;
    const emit = (parts: Buffer[]): void => {
      const text = Buffer.concat(parts).toString("utf8");
      if (!text) return;
      any = true;
      onText(text);
    };

    while (pos < size) {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - pos));
      const { bytesRead } = await file.read(buf, 0, buf.length, pos);
      if (bytesRead <= 0) break;
      pos += bytesRead;
      let data = buf.subarray(0, bytesRead);
      if (dropFirstLine) {
        const first = data.indexOf(NEWLINE);
        if (first >= 0) {
          dropFirstLine = false;
          carry = [];
          data = data.subarray(first + 1);
        }
      }
      const end = data.lastIndexOf(NEWLINE) + 1;
      if (end > 0) {
        emit([...carry, data.subarray(0, end)]);
        carry = [];
      }
      if (end < data.length) carry.push(data.subarray(end));
    }
    emit(carry);
    return any;
  } finally {
    await file.close();
  }
}
