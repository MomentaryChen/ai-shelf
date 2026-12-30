import { test, expect } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { prepareDocsSession } from "./helpers/docs-demo-workspace.js";
import { launchDocsElectron } from "./helpers/launch-docs-electron.js";
import { waitForTerminalPane } from "./helpers/docs-locale.js";

test.setTimeout(300_000);

const NAMES = ["Alpha", "Bravo", "Charlie"];

async function waitForAppReady(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("tab", { name: /Inventory|清單/i })).toBeEnabled({
    timeout: 120_000,
  });
}

const shownOrder = async (page: Page) =>
  (await page.locator("[data-profile-header] .font-medium").allTextContents()).filter((n) =>
    NAMES.includes(n),
  );

const storedOrder = (page: Page) =>
  page.evaluate(async (names) => {
    const r = await window.api.profileGroupGetForest();
    return (r.forest?.groups.find((g) => g.name === "Demo")?.profiles ?? [])
      .map((p) => p.name)
      .filter((n) => names.includes(n));
  }, NAMES);

/** Drag with real mouse input, releasing in the upper or lower half of the target row. */
async function dragProfile(page: Page, from: string, to: string, half: "above" | "below") {
  const row = (name: string) => page.locator("[data-profile-header]").filter({ hasText: name });
  const a = (await row(from).boundingBox())!;
  const b = (await row(to).boundingBox())!;
  const y = b.y + b.height * (half === "above" ? 0.2 : 0.8);
  await page.mouse.move(a.x + 40, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 45, a.y + a.height / 2 + 6, { steps: 3 });
  await page.mouse.move(b.x + 40, y, { steps: 8 });
  await page.mouse.move(b.x + 41, y);
  await page.mouse.up();
}

test("dragging a profile in the sidebar reorders it and persists", async () => {
  let app: ElectronApplication | undefined;
  try {
    app = await launchDocsElectron();
    const page = await app.firstWindow();
    await prepareDocsSession(page, waitForAppReady);
    await page.getByRole("tab", { name: /Terminal|終端/i }).click();
    await waitForTerminalPane(page, 120_000);
    await page.evaluate(async (names) => {
      const groupId = (await window.api.profileGroupGetForest()).forest!.groups[0]!.id;
      for (const name of names) await window.api.profileCreate(name, { groupId });
      // Extra workspaces make the "move to workspace" drop panel appear while dragging.
      for (const g of ["Other 1", "Other 2", "Other 3"]) await window.api.profileGroupCreate(g);
      window.dispatchEvent(new Event("ai-shelf-profiles-changed"));
    }, NAMES);
    await expect.poll(() => shownOrder(page)).toEqual(["Alpha", "Bravo", "Charlie"]);

    const steps = [
      { from: "Alpha", to: "Charlie", half: "below", want: ["Bravo", "Charlie", "Alpha"] },
      { from: "Alpha", to: "Bravo", half: "above", want: ["Alpha", "Bravo", "Charlie"] },
      { from: "Alpha", to: "Charlie", half: "above", want: ["Bravo", "Alpha", "Charlie"] },
    ] as const;
    for (const s of steps) {
      await dragProfile(page, s.from, s.to, s.half);
      await expect.poll(() => shownOrder(page)).toEqual(s.want);
      await expect.poll(() => storedOrder(page)).toEqual(s.want);
    }

    // The "move to workspace" panel still accepts a dragged profile.
    const row = (await page
      .locator("[data-profile-header]")
      .filter({ hasText: "Bravo" })
      .boundingBox())!;
    await page.mouse.move(row.x + 40, row.y + row.height / 2);
    await page.mouse.down();
    await page.mouse.move(row.x + 45, row.y + row.height / 2 + 6, { steps: 3 });
    const target = page.locator("aside").getByText("Other 2", { exact: true });
    await expect(target).toBeVisible();
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + 10, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => storedOrder(page)).toEqual(["Alpha", "Charlie"]);
  } finally {
    if (app) await app.close().catch(() => undefined);
  }
});
