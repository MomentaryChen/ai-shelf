import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { streamTranscript } from "./transcript-stream.js";

const root = mkdtempSync(join(tmpdir(), "aishelf-transcript-stream-"));
after(() => {
  rmSync(root, { recursive: true, force: true });
});

async function read(
  content: string,
  maxBytes?: number,
): Promise<{ any: boolean; calls: string[] }> {
  const path = join(root, "t.jsonl");
  writeFileSync(path, content);
  const calls: string[] = [];
  const any = await streamTranscript(path, (text) => calls.push(text), maxBytes);
  return { any, calls };
}

describe("streamTranscript", () => {
  it("never splits a line or a character across calls", async () => {
    const lines = Array.from({ length: 9000 }, (_, i) => `${String(i)}:${"天氣🙂".repeat(i % 40)}`);
    // Longer than several chunks, with multi-byte characters over every boundary.
    lines[4000] = "長".repeat(400_000);
    const { any, calls } = await read(lines.join("\n"));
    assert.equal(any, true);
    assert.ok(calls.length > 2);
    assert.ok(calls.slice(0, -1).every((text) => text.endsWith("\n")));
    assert.ok(calls.join("") === lines.join("\n"));
  });

  it("starts at the first whole line when only the tail is read", async () => {
    assert.equal((await read("aaaa\nbbbb\ncccc\n", 12)).calls.join(""), "bbbb\ncccc\n");
    assert.equal((await read("aaaabbbbcccc", 6)).calls.join(""), "bbcccc");
  });

  it("reports an empty file and rejects a missing one", async () => {
    assert.deepEqual(await read(""), { any: false, calls: [] });
    await assert.rejects(streamTranscript(join(root, "gone.jsonl"), () => undefined));
  });
});
