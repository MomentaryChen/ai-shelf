import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Writable } from "node:stream";
import { createElement, type ComponentType } from "react";
import { renderToPipeableStream } from "react-dom/server";
import { isFailedImport, lazyView, renewFailedViews, retryImportUrl } from "./lazy-view.js";

/** Render to a string once every lazy component has loaded; rejects when one fails. */
function render(view: ComponentType<{ name: string }>): Promise<string> {
  return new Promise((resolve, reject) => {
    let html = "";
    const sink = new Writable({
      write(chunk, _encoding, done) {
        html += String(chunk);
        done();
      },
    });
    sink.on("finish", () => resolve(html));
    const stream = renderToPipeableStream(createElement(view, { name: "tab" }), {
      onAllReady: () => stream.pipe(sink),
      onShellError: reject,
      onError: () => {},
    });
  });
}

const Hello = ({ name }: { name: string }) => createElement("p", null, `hello ${name}`);

describe("lazyView", () => {
  it("imports again only after the failed views were renewed", async () => {
    let calls = 0;
    const View = lazyView(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("chunk missing");
        return Hello;
      },
      (view) => view,
    );

    await assert.rejects(render(View), /chunk missing/);
    await assert.rejects(render(View), /chunk missing/);
    assert.equal(calls, 1);

    renewFailedViews();
    assert.equal(await render(View), "<p>hello tab</p>");
    assert.equal(calls, 2);
  });

  it("can fail and be renewed more than once", async () => {
    let calls = 0;
    const View = lazyView(
      async (): Promise<typeof Hello> => {
        calls += 1;
        throw new Error(`failure ${String(calls)}`);
      },
      (view) => view,
    );
    await assert.rejects(render(View), /failure 1/);
    renewFailedViews();
    await assert.rejects(render(View), /failure 2/);
    renewFailedViews();
    await assert.rejects(render(View), /failure 3/);
  });

  it("does not load a working view again", async () => {
    let calls = 0;
    const View = lazyView(
      async () => {
        calls += 1;
        return Hello;
      },
      (view) => view,
    );
    await render(View);
    renewFailedViews();
    await render(View);
    assert.equal(calls, 1);
  });
});

describe("retryImportUrl", () => {
  const origin = "http://localhost:47832";
  const failure = (url: string) =>
    new TypeError(`Failed to fetch dynamically imported module: ${url}`);

  it("asks for the same file under a new URL each time", () => {
    const file = `${origin}/assets/UuidToolsTab-abc.js`;
    const first = retryImportUrl(failure(file), 1, origin);
    assert.equal(first, `${file}?retry=1`);
    assert.equal(retryImportUrl(failure(first!), 2, origin), `${file}?retry=2`);
  });

  it("ignores other errors and other origins", () => {
    assert.equal(retryImportUrl(new Error("x is undefined"), 1, origin), null);
    assert.equal(retryImportUrl("text", 1, origin), null);
    assert.equal(retryImportUrl(failure("not-a-url"), 1, origin), null);
    assert.equal(retryImportUrl(failure("https://example.com/a.js"), 1, origin), null);
  });

  it("tells a failed import from an error in the view", () => {
    assert.equal(isFailedImport(failure(`${origin}/a.js`)), true);
    assert.equal(isFailedImport(new Error("x is undefined")), false);
  });
});
