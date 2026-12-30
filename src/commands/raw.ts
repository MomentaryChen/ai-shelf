import { spawn } from "node:child_process";

export function runRaw(args: string[]) {
  const [tool, ...rest] = args;
  if (tool === undefined) {
    console.error("Usage: ai raw <tool> [args...]");
    console.error("Example: ai raw copilot --version");
    process.exit(1);
  }

  const child = spawn(tool, rest, {
    stdio: "inherit",
    shell: true,
    windowsHide: false,
  });

  child.on("error", (err) => {
    console.error(`Failed to run ${tool}: ${err.message}`);
    process.exit(1);
  });

  child.on("exit", (code) => {
    process.exit(code ?? 0);
  });
}
