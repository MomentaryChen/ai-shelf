import { spawn } from "node:child_process";
import { parseCreateChatOutput } from "../shared/cursor-create-chat.js";

const CREATE_CHAT_TIMEOUT_MS = 12_000;

/**
 * Ask the Cursor agent CLI for a new chat id (`agent create-chat`).
 * Returns null when the CLI is missing, prints no UUID, or does not finish in time.
 * The command is fixed — nothing from the pane is interpolated into it.
 */
export function createCursorChat(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (id: string | null) => {
      if (settled) return;
      settled = true;
      resolve(id);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("agent create-chat", {
        cwd,
        shell: true,
        windowsHide: true,
        env: process.env,
      });
    } catch {
      finish(null);
      return;
    }

    let out = "";
    const take = (chunk: Buffer | string) => {
      if (out.length >= 8_000) return;
      out += String(chunk);
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);

    const timer = setTimeout(() => {
      const id = parseCreateChatOutput(out);
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      finish(id);
    }, CREATE_CHAT_TIMEOUT_MS);

    child.on("error", () => {
      clearTimeout(timer);
      finish(null);
    });
    child.on("close", () => {
      clearTimeout(timer);
      finish(parseCreateChatOutput(out));
    });
  });
}
