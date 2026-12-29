import { REMOTE_MAX_INPUT_CHARS } from "../../shared/remote-protocol.js";

/**
 * Cut `data` into frames the server accepts (a paste can exceed one frame).
 * A cut never lands between the two halves of a surrogate pair.
 */
export function splitInput(data: string, maxChars: number = REMOTE_MAX_INPUT_CHARS): string[] {
  const limit = Math.max(2, Math.floor(maxChars));
  const frames: string[] = [];
  let start = 0;
  while (start < data.length) {
    let end = Math.min(data.length, start + limit);
    if (end < data.length) {
      const last = data.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    }
    frames.push(data.slice(start, end));
    start = end;
  }
  return frames;
}

// Each alternative is one complete report as xterm.js emits it through onData.
const TERMINAL_REPLY_PATTERNS: readonly RegExp[] = [
  /^\x1b\[[?>]?[\d;]*c$/, // device attributes
  /^\x1b\[\??\d+;\d+R$/, // cursor position
  /^\x1b\[\??\d*n$/, // device status
  /^\x1b\[\??[\d;]*\$y$/, // mode report
  /^\x1b\[[\d;]*t$/, // window size
  /^\x1b\[[IO]$/, // focus in / out
  /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)$/, // colour and other OSC answers
  /^\x1bP[\s\S]*\x1b\\$/, // DCS answers
];

/**
 * True when `data` is xterm.js answering a query from the program rather than
 * something the user typed. The desktop terminal already answers every query;
 * a second answer from the phone would land in the program as stray input,
 * and replaying a snapshot would answer queries that are long gone.
 */
export function isTerminalReply(data: string): boolean {
  if (data.length < 3 || data.charCodeAt(0) !== 0x1b) return false;
  return TERMINAL_REPLY_PATTERNS.some((pattern) => pattern.test(data));
}
