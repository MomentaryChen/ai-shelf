import { ipcMain } from "electron";
import { buildGroupWeekSheet } from "./week-sheet-service.js";

/** Profile-group week sheet. The renderer passes a group id; paths stay here. */
export function registerWeekSheetHandlers(): void {
  ipcMain.handle("week-sheet-get", async (_event, groupId: unknown) => {
    if (typeof groupId !== "string" || !groupId.trim()) {
      return { success: false, error: "Not found" };
    }
    try {
      const sheet = await buildGroupWeekSheet(groupId.trim());
      return sheet ? { success: true, sheet } : { success: false, error: "Not found" };
    } catch {
      return { success: false, error: "Could not build this week." };
    }
  });
}
