import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  findProcess,
  groupProcesses,
  parseProcessKillRequest,
  parsePsProcesses,
  parseWindowsProcesses,
} from "./host-processes.js";
import { isProtectedProcessName } from "./process-guard.js";

describe("parseWindowsProcesses", () => {
  it("reads rows, keeps unknown cpu/start as null and drops the idle process", () => {
    const rows = parseWindowsProcesses(
      '\uFEFF[{"i":0,"n":"Idle","m":8192,"c":90,"s":null},{"i":28752,"n":"vmmemWSL","m":9269448704,"c":null,"s":null},{"i":5500,"n":"zen","m":992620544,"c":5.8,"s":"134430758825526464"}]',
    );
    assert.deepEqual(
      rows.map((r) => [r.pid, r.cpuPercent, r.startedAt]),
      [
        [28752, null, null],
        [5500, 5.8, "134430758825526464"],
      ],
    );
  });

  it("accepts a single object and survives junk", () => {
    assert.equal(parseWindowsProcesses('{"i":9,"n":"a","m":1,"c":0,"s":"1"}').length, 1);
    assert.deepEqual(parseWindowsProcesses("not json"), []);
  });
});

describe("parsePsProcesses", () => {
  it("reads names with spaces and paths, and scales cpu to the whole machine", () => {
    const rows = parsePsProcesses(
      [
        "  812 40.0 204800 Wed Dec 30 09:01:02 2026 node",
        "  900  0.0   1024 Fri Dec  4 09:01:02 2026 /Applications/My App.app/Contents/MacOS/My App",
      ].join("\n"),
      8,
    );
    assert.equal(rows[0]?.cpuPercent, 5);
    assert.equal(rows[0]?.memoryBytes, 204800 * 1024);
    assert.equal(rows[1]?.name, "My App");
    assert.equal(rows[1]?.startedAt, "Fri Dec 4 09:01:02 2026");
  });
});

describe("groupProcesses", () => {
  const base = { startedAt: "1", canKill: true };
  const rows = [
    { ...base, pid: 1, name: "zen", cpuPercent: 1, memoryBytes: 60 },
    { ...base, pid: 2, name: "zen", cpuPercent: null, memoryBytes: 70 },
    { ...base, pid: 3, name: "node", cpuPercent: 9, memoryBytes: 100 },
  ];
  it("sums per name and sorts by the chosen column", () => {
    const byMemory = groupProcesses(rows, "memory");
    assert.deepEqual(
      byMemory.map((g) => [g.name, g.memoryBytes, g.cpuPercent]),
      [
        ["zen", 130, 1],
        ["node", 100, 9],
      ],
    );
    assert.deepEqual(
      byMemory[0]?.processes.map((p) => p.pid),
      [2, 1],
    );
    assert.equal(groupProcesses(rows, "cpu")[0]?.name, "node");
  });
});

describe("process kill requests", () => {
  it("needs a start stamp, so a reused pid never matches", () => {
    const target = parseProcessKillRequest({ pid: 50, name: "node", startedAt: "A" });
    assert.ok(target);
    const row = { pid: 50, name: "node", cpuPercent: 0, memoryBytes: 1, startedAt: "A" };
    assert.equal(findProcess([row], target), row);
    assert.equal(findProcess([{ ...row, startedAt: "B" }], target), undefined);
    assert.equal(parseProcessKillRequest({ pid: 50, name: "node", startedAt: null }), null);
    assert.equal(parseProcessKillRequest({ pid: 1, name: "init", startedAt: "A" }), null);
  });
});

describe("isProtectedProcessName", () => {
  it("covers system, WSL, Docker and AI Shelf itself, with or without .exe", () => {
    for (const name of ["svchost.exe", "LSASS", "wslrelay.exe", "vmmemWSL", "systemd-resolved"]) {
      assert.equal(isProtectedProcessName(name), true, name);
    }
    assert.equal(isProtectedProcessName("AI Shelf", "AI Shelf.exe"), true);
    assert.equal(isProtectedProcessName("node.exe", "AI Shelf.exe"), false);
    assert.equal(isProtectedProcessName(""), true);
  });
});
