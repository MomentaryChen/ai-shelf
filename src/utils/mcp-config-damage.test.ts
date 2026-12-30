import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

/**
 * Edits must never damage the user's config files. Every home folder points
 * to a temporary one before the code under test is loaded.
 */
const root = mkdtempSync(join(tmpdir(), "aishelf-mcp-damage-"));
Object.assign(process.env, {
  HOME: root,
  USERPROFILE: root,
  CLAUDE_CONFIG_DIR: root,
  CODEX_HOME: root,
  COPILOT_HOME: root,
  XDG_CONFIG_HOME: root,
});
const { getMcpConfigPath, isReadableConfig, parseJsonLoose } = await import("./config.js");
const { deleteMcpServer, listMcpServersDetailed, setMcpServerEnabled, upsertMcpServer } =
  await import("./mcp-edit.js");
const { writeMcpServers } = await import("./mcp-sync.js");
const { readCodexMcpServers, setCodexModel } = await import("./mcp-codex-toml.js");

const claudePath = getMcpConfigPath("claude");
const openCodePath = join(root, "opencode", "opencode.json");
const codexPath = getMcpConfigPath("codex");
const GOOD_BACKUP = "good backup";

function put(path: string, text: string | Buffer): void {
  writeFileSync(path, text);
  writeFileSync(`${path}.bak`, GOOD_BACKUP);
}

/** The edit fails, names the file, and touches neither it nor its backup. */
function assertRefused(path: string, edit: () => { error?: string }): void {
  const before = readFileSync(path);
  const { error } = edit();
  assert.ok(error?.includes(path), `expected an error naming ${path}, got: ${String(error)}`);
  assert.deepEqual(readFileSync(path), before);
  assert.equal(readFileSync(`${path}.bak`, "utf-8"), GOOD_BACKUP);
}

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "opencode"), { recursive: true });
});
after(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("a broken JSON config", () => {
  const broken: [string, string | Buffer][] = [
    ["a syntax error", '{ "projects": { "/p": {} } "mcpServers": {} }'],
    ["a cut-off file", '{ "projects": {'],
    ["an array", "[]"],
    ["null", "null"],
    ["only a comment", "// todo"],
    ["servers that are not an object", '{ "mcpServers": ["x"] }'],
    ["text that is not UTF-8", Buffer.from([0x7b, 0x22, 0xa4, 0xa4, 0x22, 0x3a, 0x31, 0x7d])],
  ];
  for (const [label, text] of broken) {
    it(`is never written: ${label}`, () => {
      for (const [tool, path] of [
        ["claude", claudePath],
        ["opencode", openCodePath],
      ] as const) {
        put(path, text);
        assertRefused(path, () => upsertMcpServer(tool, "new", { command: "x" }));
        assertRefused(path, () => writeMcpServers(tool, ["new"], { new: { command: "x" } }));
        assertRefused(path, () => listMcpServersDetailed(tool));
      }
    });
  }

  it("still starts from nothing when the file is missing or blank", () => {
    for (const text of [null, "", " \r\n\t"]) {
      rmSync(claudePath, { force: true });
      if (text !== null) writeFileSync(claudePath, text);
      assert.deepEqual(upsertMcpServer("claude", "new", { command: "x" }), { success: true });
      assert.deepEqual(JSON.parse(readFileSync(claudePath, "utf-8")), {
        mcpServers: { new: { command: "x" } },
      });
    }
  });
});

describe("JSON with comments", () => {
  it("drops trailing commas, but not those inside strings", () => {
    const text = '\uFEFF{ "a": "x,}", "b": ["y, ]", 1, /* c */ ], // d\n "c": {"d": 1,\n}, }';
    assert.deepEqual(parseJsonLoose(text), { a: "x,}", b: ["y, ]", 1], c: { d: 1 } });
    assert.throws(() => parseJsonLoose('{ "a": 1, , }'));
  });
});

describe("Codex config.toml", () => {
  const before = '# my notes\nmodel = "gpt"   # keep\n\n\n\nnotes = """\n[mcp_servers.fake]\n"""\n';
  const server = [
    "[mcp_servers.win] # server",
    'command = "node"',
    String.raw`args = ["C:\\dir\\f", 'D:\new']  # paths`,
    "",
  ].join("\n");
  const rest =
    '\n# about the next one\n[mcp_servers.other]\ncommand = "x"\nargs = [\n  "a", # one\n]\n';

  it("changes only the enabled flag when a server is turned off and on", () => {
    put(codexPath, before + server + rest);
    const values = readCodexMcpServers(codexPath);
    assert.deepEqual(values["win"], { command: "node", args: ["C:\\dir\\f", "D:\\new"] });
    assert.deepEqual(Object.keys(values), ["win", "other"]);

    const withFlag = (flag: string) =>
      before + server.replace("# server\n", `# server\nenabled = ${flag}\n`) + rest;
    assert.deepEqual(setMcpServerEnabled("codex", "win", false), { success: true });
    assert.equal(readFileSync(codexPath, "utf-8"), withFlag("false"));
    assert.deepEqual(setMcpServerEnabled("codex", "win", true), { success: true });
    assert.equal(readFileSync(codexPath, "utf-8"), withFlag("true"));
  });

  it("replaces or deletes one server and keeps the rest byte for byte", () => {
    for (const eol of ["\n", "\r\n"]) {
      const [head = "", own = "", tail = ""] = [before, server, rest].map((s) =>
        s.replaceAll("\n", eol),
      );
      put(codexPath, `${head}${own}${tail}`);
      const entry = { command: "n", env: { "a b": "C:\\x\n\u007f", K: "中" }, "x.y": [{ z: 1 }] };
      assert.deepEqual(upsertMcpServer("codex", "win", entry), { success: true });
      const text = readFileSync(codexPath, "utf-8");
      assert.ok(text.startsWith(head) && text.endsWith(tail));
      assert.deepEqual(readCodexMcpServers(codexPath)["win"], { ...entry, enabled: true });

      assert.deepEqual(deleteMcpServer("codex", "win"), { success: true });
      assert.equal(readFileSync(codexPath, "utf-8"), head + tail.slice(eol.length));
    }
  });

  it("keeps sub-tables other than env apart", () => {
    put(
      codexPath,
      '[mcp_servers.d]\nurl = "u"\n[mcp_servers.d.tools.search]\napproval_mode = "approve"\n',
    );
    assert.deepEqual(readCodexMcpServers(codexPath)["d"], {
      url: "u",
      tools: { search: { approval_mode: "approve" } },
    });
  });

  it("quotes server names that need it", () => {
    for (const name of ["Magic MCP", "a.b", "__proto__", 'q"q']) {
      assert.deepEqual(upsertMcpServer("codex", name, { command: "x" }), { success: true });
      assert.deepEqual(setMcpServerEnabled("codex", name, false), { success: true });
    }
    const listed = listMcpServersDetailed("codex").servers.map((s) => [s.name, s.enabled]);
    assert.deepEqual(listed, [
      ["Magic MCP", false],
      ["a.b", false],
      ["__proto__", false],
      ['q"q', false],
    ]);
    assert.deepEqual(deleteMcpServer("codex", "a.b"), { success: true });
    assert.equal(listMcpServersDetailed("codex").servers.length, 3);
  });

  it("refuses a file it cannot read, and leaves the backup alone", () => {
    const own = '[mcp_servers.win]\ncommand = "node"\n';
    const brokenFiles = [
      `${own}args = ["a"\n[other]\nx = 1\n`,
      `${own}[mcp_servers.Magic MCP]\ncommand = "x"\n`,
      `${own}${own}`,
      Buffer.concat([Buffer.from(own), Buffer.from([0x23, 0xa4, 0xa4])]),
    ];
    for (const text of brokenFiles) {
      put(codexPath, text);
      assertRefused(codexPath, () => setMcpServerEnabled("codex", "win", false));
      assertRefused(codexPath, () => upsertMcpServer("codex", "win", { command: "y" }));
      assertRefused(codexPath, () => deleteMcpServer("codex", "win"));
      assertRefused(codexPath, () => writeMcpServers("codex", ["n"], { n: { command: "y" } }));
    }
  });

  it("refuses an edit it cannot make without losing something", () => {
    const refused = (text: string, edit: () => { success: boolean }) => {
      put(codexPath, text);
      assert.equal(edit().success, false);
      assert.equal(readFileSync(codexPath, "utf-8"), text);
      assert.equal(readFileSync(`${codexPath}.bak`, "utf-8"), GOOD_BACKUP);
    };
    const inline = 'mcp_servers = { a = { command = "x" } }\n';
    refused(inline, () => setMcpServerEnabled("codex", "a", false));
    refused(inline, () => upsertMcpServer("codex", "b", { command: "y" }));
    refused(inline, () => deleteMcpServer("codex", "a"));
    const dated = "[mcp_servers.a]\nsince = 2024-01-02\n";
    refused(dated, () => upsertMcpServer("codex", "a", { since: "2024-01-02" }));
    refused(dated, () => deleteMcpServer("codex", "missing"));

    // Turning it off does not touch the date.
    put(codexPath, dated);
    assert.deepEqual(setMcpServerEnabled("codex", "a", false), { success: true });
    assert.ok(readFileSync(codexPath, "utf-8").includes("since = 2024-01-02\n"));
  });

  it("sets the top-level model, not one inside a profile", () => {
    const profile = '[profiles.fast]\nmodel = "mini" # keep\n';
    put(codexPath, profile);
    setCodexModel(codexPath, "a$&b");
    assert.equal(readFileSync(codexPath, "utf-8"), `model = "a$&b"\n${profile}`);
    put(codexPath, "x = [");
    assert.throws(() => {
      setCodexModel(codexPath, "m");
    });
    assert.equal(readFileSync(codexPath, "utf-8"), "x = [");
  });

  it("keeps the values of generated servers through off, on and an edit", () => {
    // A fixed seed, so a failure can be repeated.
    let seed = 7;
    const pick = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const parts = [
      "\\",
      '"',
      "'",
      "#",
      ",",
      "]",
      "}",
      "=",
      " ",
      "\n",
      "\t",
      "中",
      "🙂",
      "a",
      "[x]",
    ];
    const word = () => Array.from({ length: pick(8) }, () => parts[pick(parts.length)]).join("");
    // JSON strings are valid TOML strings; use literal ones where possible.
    const quote = (s: string) => (/['\n]/.test(s) || pick(2) ? JSON.stringify(s) : `'${s}'`);

    for (let round = 0; round < 200; round++) {
      const servers: Record<string, unknown> = {};
      let text = "# top\n";
      for (const name of ["one", "two", "three"]) {
        const args = Array.from({ length: pick(5) }, word);
        const env = Object.fromEntries(Array.from({ length: pick(4) }, () => [word(), word()]));
        const lines = args.map((a) => `  ${quote(a)}, # ${word().replaceAll("\n", "")}\n`);
        text += `\n[mcp_servers.${name}]\nargs = [${pick(2) ? "\n" : " # c ]\n"}${lines.join("")}]\n`;
        const pairs = Object.entries(env).map(([k, v]) => `${JSON.stringify(k)} = ${quote(v)}`);
        text += pick(2)
          ? `env = { ${pairs.join(", ")} }\n`
          : `[mcp_servers.${name}.env]\n${pairs.map((p) => `${p}\n`).join("")}`;
        servers[name] = { args, env };
      }
      writeFileSync(codexPath, text);
      assert.deepEqual(readCodexMcpServers(codexPath), servers);
      assert.deepEqual(setMcpServerEnabled("codex", "two", false), { success: true });
      assert.deepEqual(setMcpServerEnabled("codex", "two", true), { success: true });
      assert.equal(readFileSync(codexPath, "utf-8").replace("enabled = true\n", ""), text);

      const entry = listMcpServersDetailed("codex").servers.find((s) => s.name === "two")?.entry;
      assert.deepEqual(upsertMcpServer("codex", "two", entry ?? {}), { success: true });
      const two = { ...(servers["two"] as object), enabled: true };
      assert.deepEqual(readCodexMcpServers(codexPath), { ...servers, two });
    }
    assert.ok(existsSync(`${codexPath}.bak`));
  });
});

describe("other OpenCode servers", () => {
  const servers = {
    a: { type: "local", command: ["run"], enabled: true, note: "mine" },
    b: { type: "remote", url: "https://b", oauth: { scope: "x" } },
    c: "not a server",
  };
  const read = () =>
    (JSON.parse(readFileSync(openCodePath, "utf-8")) as { mcp: Record<string, unknown> }).mcp;

  beforeEach(() => {
    put(openCodePath, JSON.stringify({ mcp: servers }));
  });

  it("keep every field when one server is toggled, added or deleted", () => {
    assert.deepEqual(setMcpServerEnabled("opencode", "a", false), { success: true });
    assert.deepEqual(read(), { ...servers, a: { ...servers.a, enabled: false } });
    assert.deepEqual(upsertMcpServer("opencode", "d", { command: "new" }), { success: true });
    assert.deepEqual(read()["b"], servers.b);
    assert.deepEqual(deleteMcpServer("opencode", "a"), { success: true });
    assert.deepEqual(Object.keys(read()), ["b", "c", "d"]);
    assert.deepEqual(read()["b"], servers.b);
  });

  it("an edited server keeps the fields the editor does not show", () => {
    upsertMcpServer("opencode", "b", { url: "https://new" });
    assert.deepEqual(read()["b"], { ...servers.b, url: "https://new", enabled: true });
    upsertMcpServer("opencode", "b", { command: "local" });
    assert.deepEqual(read()["b"], { type: "local", command: ["local"], enabled: true });
  });
});

describe("isReadableConfig", () => {
  it("is false only for a JSON or TOML file with a syntax error", () => {
    const check = (name: string, text: string) => {
      const path = join(root, name);
      writeFileSync(path, text);
      return isReadableConfig(path);
    };
    assert.equal(check("a.json", '{ "a": 1 }'), true);
    assert.equal(check("a.json", '{ "a": '), false);
    assert.equal(check("a.jsonc", "{ // note\n}"), true);
    assert.equal(check("a.toml", "a = 1\n"), true);
    assert.equal(check("a.toml", "a = [\n"), false);
    assert.equal(check("a.md", "{"), true);
  });
});
