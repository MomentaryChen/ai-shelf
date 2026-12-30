import { z } from "zod";
import { normalizeProfileRemote } from "../runtime/profile-remote.js";

export const SavedCommandSnippetSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(64),
  command: z.string().min(1).max(4096),
  broadcast: z.boolean().optional().default(false),
});

export type SavedCommandSnippet = z.infer<typeof SavedCommandSnippetSchema>;

/** Most panes one saved layout holds; the desktop app allows as many on screen (`MAX_GROUP_PANES`). */
export const MAX_LAYOUT_PANES = 8;

export const SavedPaneSlotSchema = z.object({
  tool: z.string().min(1),
  cwd: z.string(),
  title: z.string().max(64).optional(),
  /** AI agent conversation id (desktop resumes it on restore); validated at launch. */
  agentSessionId: z.string().max(128).optional(),
  /** Task (Tasks mode) the pane was opened for. */
  taskId: z.string().max(80).optional(),
});

/** Outer `.optional()` keeps the key optional; undefined skips the transform. */
const ProfileRemoteSchema = z
  .unknown()
  .transform((value) => normalizeProfileRemote(value))
  .optional();

export type SerializedLayoutNode =
  | { kind: "pane"; index: number }
  | {
      kind: "split";
      id: string;
      direction: "horizontal" | "vertical";
      ratio: number;
      first: SerializedLayoutNode;
      second: SerializedLayoutNode;
    };

export const GroupLayoutSnapshotSchema = z.object({
  defaultCwd: z.string(),
  defaultTool: z.string().min(1).optional().default("claude"),
  panes: z.array(SavedPaneSlotSchema).max(MAX_LAYOUT_PANES),
  layout: z.custom<SerializedLayoutNode | null>().nullable(),
  broadcastInput: z.boolean().optional().default(false),
  accentColor: z.string().nullable().optional(),
  savedCommands: z.array(SavedCommandSnippetSchema).optional(),
  /**
   * WSL distro or SSH remote for every pane of the profile. `undefined` = "not provided"
   * (writers keep the stored value); `null` = local profile. Invalid → null.
   */
  remote: ProfileRemoteSchema,
  updatedAt: z.string(),
});

export type SavedPaneSlot = z.infer<typeof SavedPaneSlotSchema>;
export type GroupLayoutSnapshot = z.infer<typeof GroupLayoutSnapshotSchema>;

export const GroupLayoutMetaSchema = z.object({
  paneCount: z.number().int().min(0).max(MAX_LAYOUT_PANES),
  defaultCwd: z.string(),
  defaultTool: z.string().optional().default("claude"),
  broadcastInput: z.boolean().optional().default(false),
  accentColor: z.string().nullable().optional(),
  updatedAt: z.string(),
});

export type GroupLayoutMeta = z.infer<typeof GroupLayoutMetaSchema>;
