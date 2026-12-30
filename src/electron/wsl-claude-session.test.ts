import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { planAgentSessionLaunch } from "../shared/agent-session-resume.js";
import type { WslRunResult } from "./wsl-exec.js";
import {
  createSessionLaunchClaims,
  createWslIdentityLookup,
  findNewestSessionTranscript,
  wslSessionTranscriptExists,
  type SessionFs,
} from "./wsl-claude-session.js";

const OLD_ID = "11111111-2222-4333-8444-555555555555";
const NEW_ID = "22222222-2222-4333-8444-555555555555";
const IDENTITY = { home: "/home/me", distro: "Ubuntu" };
const HOME = "\\\\wsl$\\Ubuntu\\home\\me";
const PROJECTS = `${HOME}\\.claude\\projects`;
const OK: WslRunResult = { ok: true, stdout: "/home/me\nUbuntu\n" };
const FAILED: WslRunResult = { ok: false, error: "timed out" };

function fail(code: string): Promise<never> {
  return Promise.reject(Object.assign(new Error(code), { code }));
}

/** `dirs`: folder → names. `files`: path → mtime. Everything else is ENOENT. */
function fakeFs(dirs: Record<string, string[]>, files: Record<string, number>): SessionFs {
  return {
    readdir: async (path) => dirs[path] ?? fail("ENOENT"),
    stat: async (path) => {
      const mtimeMs = files[path];
      return mtimeMs === undefined ? fail("ENOENT") : { mtimeMs };
    },
  };
}

/** The launch the pty-spawn handler would make for this lookup result. */
function launchArgs(transcript: boolean | "unknown") {
  return planAgentSessionLaunch({
    tool: "claude",
    resumeId: OLD_ID,
    transcriptExists: () => transcript,
    newId: () => NEW_ID,
  });
}

describe("createWslIdentityLookup", () => {
  it("shares one process between concurrent calls and caches the answer", async () => {
    const calls: string[][] = [];
    let release: (result: WslRunResult) => void = () => {};
    const lookup = createWslIdentityLookup({
      hostPlatform: "win32",
      run: (args) => {
        calls.push(args);
        return new Promise((resolve) => (release = resolve));
      },
    });
    const both = [lookup("Ubuntu"), lookup(" Ubuntu ")];
    release(OK);
    assert.deepEqual(await Promise.all(both), [IDENTITY, IDENTITY]);
    assert.deepEqual(await lookup("Ubuntu"), IDENTITY);
    assert.deepEqual(calls, [["-d", "Ubuntu", "-e", "printenv", "HOME", "WSL_DISTRO_NAME"]]);
  });

  it("looks up each distro on its own, and the default one without -d", async () => {
    const calls: string[][] = [];
    const lookup = createWslIdentityLookup({
      hostPlatform: "win32",
      run: async (args) => {
        calls.push(args);
        return OK;
      },
    });
    await Promise.all([lookup(""), lookup("Debian")]);
    assert.deepEqual(
      calls.map((args) => args[0]),
      ["-e", "-d"],
    );
  });

  it("does not cache a failure: it pauses briefly, then asks again", async () => {
    let now = 1_000;
    const results = [FAILED, OK];
    let calls = 0;
    const lookup = createWslIdentityLookup({
      hostPlatform: "win32",
      now: () => now,
      run: async () => results[calls++]!,
    });
    assert.equal(await lookup("Ubuntu"), null);
    now += 9_000;
    assert.equal(await lookup("Ubuntu"), null);
    assert.equal(calls, 1);
    now += 1_000;
    assert.deepEqual(await lookup("Ubuntu"), IDENTITY);
    assert.equal(calls, 2);
  });

  it("treats output without a home and a distro name as a failure", async () => {
    const lookup = createWslIdentityLookup({
      hostPlatform: "win32",
      run: async () => ({ ok: true, stdout: "/home/me\n" }),
    });
    assert.equal(await lookup("Ubuntu"), null);
  });

  it("gives up on a process that never ends", async () => {
    const lookup = createWslIdentityLookup({
      hostPlatform: "win32",
      // The lookup adds a second of grace on top, so this waits 10 ms.
      timeoutMs: -990,
      run: () => new Promise(() => {}),
    });
    assert.equal(await lookup("Ubuntu"), null);
  });

  it("never runs wsl.exe off Windows", async () => {
    for (const hostPlatform of ["linux", "darwin"]) {
      const lookup = createWslIdentityLookup({
        hostPlatform,
        run: () => assert.fail("wsl.exe must not run"),
      });
      assert.equal(await lookup("Ubuntu"), null);
    }
  });
});

describe("wslSessionTranscriptExists", () => {
  const base = { hostPlatform: "win32", identity: async () => IDENTITY };

  it("resumes when the transcript is there", async () => {
    const fs = fakeFs(
      { [PROJECTS]: ["-other", "-repo"] },
      { [join(PROJECTS, "-repo", `${OLD_ID}.jsonl`)]: 5 },
    );
    const state = await wslSessionTranscriptExists("Ubuntu", OLD_ID, { ...base, fs });
    assert.equal(state, true);
    assert.equal(launchArgs(state).extraArgs, `--resume ${OLD_ID}`);
  });

  it("starts fresh when the transcript is confirmed missing", async () => {
    const stores = [
      fakeFs({ [PROJECTS]: ["-repo"] }, {}),
      // Claude never ran in this distro: no projects folder, but home answers.
      fakeFs({}, { [HOME]: 1 }),
    ];
    for (const fs of stores) {
      const state = await wslSessionTranscriptExists("Ubuntu", OLD_ID, { ...base, fs });
      assert.equal(state, false);
      assert.equal(launchArgs(state).sessionId, NEW_ID);
    }
  });

  it("keeps the saved id when wsl.exe times out", async () => {
    const identity = createWslIdentityLookup({ hostPlatform: "win32", run: async () => FAILED });
    const state = await wslSessionTranscriptExists("Ubuntu", OLD_ID, {
      ...base,
      identity,
      fs: { readdir: () => assert.fail("no path to read"), stat: () => assert.fail() },
    });
    assert.equal(state, "unknown");
    assert.equal(launchArgs(state).sessionId, OLD_ID);
  });

  it("is unknown when the share hangs, is unreachable, or cannot be read", async () => {
    const stores: SessionFs[] = [
      { readdir: () => new Promise(() => {}), stat: () => fail("ENOENT") },
      // The projects folder and home both "not found": the share is not up.
      fakeFs({}, {}),
      { readdir: () => fail("UNKNOWN"), stat: () => fail("UNKNOWN") },
      { readdir: async () => ["-repo"], stat: () => fail("EIO") },
    ];
    for (const fs of stores) {
      const state = await wslSessionTranscriptExists("Ubuntu", OLD_ID, {
        ...base,
        fs,
        timeoutMs: 20,
      });
      assert.equal(state, "unknown");
    }
  });

  it("is plainly false off Windows, without touching WSL", async () => {
    const state = await wslSessionTranscriptExists("Ubuntu", OLD_ID, {
      hostPlatform: "linux",
      identity: () => assert.fail("wsl.exe must not run"),
    });
    assert.equal(state, false);
  });
});

describe("findNewestSessionTranscript", () => {
  it("picks the copy written last, even beside an unreadable folder", async () => {
    const files: Record<string, number> = {
      [join("/p", "a", `${OLD_ID}.jsonl`)]: 10,
      [join("/p", "b", `${OLD_ID}.jsonl`)]: 20,
    };
    const found = await findNewestSessionTranscript("/p", OLD_ID, {
      readdir: async () => ["b", "a", "locked"],
      stat: async (path) => {
        const mtimeMs = files[path];
        return mtimeMs === undefined ? fail("EACCES") : { mtimeMs };
      },
    });
    assert.deepEqual(found, { state: "found", path: join("/p", "b", `${OLD_ID}.jsonl`) });
  });
});

describe("createSessionLaunchClaims", () => {
  it("lets only the newest launch of a conversation go on", () => {
    const claim = createSessionLaunchClaims();
    const older = claim(OLD_ID);
    const other = claim(NEW_ID);
    const newer = claim(OLD_ID.toUpperCase());
    assert.equal(older.settle(), false);
    assert.equal(newer.settle(), true);
    assert.equal(other.settle(), true);
    // A restart after the first launch finished is a normal launch.
    assert.equal(claim(OLD_ID).settle(), true);
  });

  it("does not tie launches without a conversation together", () => {
    const claim = createSessionLaunchClaims();
    const first = claim(undefined);
    const second = claim(undefined);
    assert.equal(first.settle(), true);
    assert.equal(second.settle(), true);
  });
});
