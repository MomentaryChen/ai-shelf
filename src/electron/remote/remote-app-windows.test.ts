import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appPageWindows } from "./remote-app-windows.js";

function fakeWindow(url: string, state: { destroyed?: boolean; contentsDestroyed?: boolean } = {}) {
  return {
    url,
    isDestroyed: () => state.destroyed === true,
    webContents: {
      isDestroyed: () => state.contentsDestroyed === true,
      getURL: () => {
        if (state.destroyed || state.contentsDestroyed)
          throw new Error("Object has been destroyed");
        return url;
      },
    },
  };
}

describe("appPageWindows", () => {
  const isAppPage = (url: string) => url.startsWith("file:///app/index.html");

  it("does not broadcast remote access state to a sign-in popup", () => {
    const main = fakeWindow("file:///app/index.html#/settings");
    const popup = fakeWindow("https://accounts.example.com/signin");
    const lookalike = fakeWindow("https://evil.example/?file:///app/index.html");
    const blank = fakeWindow("");
    assert.deepEqual(appPageWindows([main, popup, lookalike, blank], isAppPage), [main]);
  });

  it("skips destroyed windows without asking for their URL", () => {
    const main = fakeWindow("file:///app/index.html");
    const gone = fakeWindow("file:///app/index.html", { destroyed: true });
    const closing = fakeWindow("file:///app/index.html", { contentsDestroyed: true });
    assert.deepEqual(appPageWindows([gone, main, closing], isAppPage), [main]);
  });
});
