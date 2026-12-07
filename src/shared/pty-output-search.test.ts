import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { OUTPUT_SEARCH_MATCH_CAP, searchPtySessions } from "./pty-output-search.js";

describe("searchPtySessions", () => {
  const sessions = [
    { sessionId: "a", buffer: "hello from alpha\nkeep going\n" },
    { sessionId: "b", buffer: "nothing here\nHELLO from beta\n" },
    { sessionId: "c", buffer: "" },
  ];

  it("returns hits from every session that has the text, in session order", () => {
    const result = searchPtySessions(sessions, "hello");
    assert.equal(result.capped, false);
    assert.deepEqual(
      result.hits.map((h) => [h.sessionId, h.line, h.col, h.lineCount]),
      [
        ["a", 0, 0, 3],
        ["b", 1, 0, 3],
      ],
    );
    assert.equal(result.hits[0]?.before, "");
    assert.equal(result.hits[0]?.after, " from alpha");
    assert.equal(result.hits[1]?.lineText, "HELLO from beta");
  });

  it("honors case, whole word, and an invalid regex", () => {
    assert.equal(searchPtySessions(sessions, "hello", { caseSensitive: true }).hits.length, 1);
    assert.equal(searchPtySessions(sessions, "hel", { wholeWord: true }).hits.length, 0);
    assert.deepEqual(searchPtySessions(sessions, "(", { regex: true }), {
      hits: [],
      capped: false,
    });
  });

  it("stops at the match cap and marks the result capped", () => {
    const noisy = [
      { sessionId: "a", buffer: "hit\nhit\nhit\n" },
      { sessionId: "b", buffer: "hit\n" },
    ];
    const result = searchPtySessions(noisy, "hit", { maxMatches: 2 });
    assert.equal(result.hits.length, 2);
    assert.equal(result.capped, true);
    assert.deepEqual(
      result.hits.map((h) => h.sessionId),
      ["a", "a"],
    );
    const exact = searchPtySessions([{ sessionId: "a", buffer: "hit\nhit\n" }], "hit", {
      maxMatches: 2,
    });
    assert.equal(exact.hits.length, 2);
    assert.equal(exact.capped, false);
  });

  it("uses the shared default cap", () => {
    assert.equal(OUTPUT_SEARCH_MATCH_CAP, 80);
    assert.deepEqual(searchPtySessions(sessions, ""), { hits: [], capped: false });
  });
});
