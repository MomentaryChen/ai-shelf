import { useEffect, useState } from "react";
import type { ProfileInfo, ProfileRemoteConfig, SavedCommandSnippet } from "../types";
import { ProfileRemoteSshSection } from "./ProfileRemoteSshSection";
import { ProfileDialogTabs, type ProfileDialogTab } from "./ProfileDialogTabs";
import {
  draftToRemote,
  invalidRemoteField,
  remoteToDraft,
  type RemoteSshDraft,
} from "../utils/remote-ssh";
import { ToolLogo } from "./ToolLogo";
import {
  PLAIN_SHELL_TOOL_ID,
  profileToolChoices,
  profileToolLabel,
} from "../utils/available-tools";
import { ProfileColorPicker } from "./ProfileColorPicker";
import { useLocale } from "../i18n/LocaleProvider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SavedCommandsEditor } from "./SavedCommandsEditor";

export interface ProfileSettingsPatch {
  name: string;
  defaultCwd: string;
  defaultTool: string;
  broadcastInput: boolean;
  accentColor: string | null;
  savedCommands: SavedCommandSnippet[];
  groupId: string;
  /** null = local profile. */
  remote: ProfileRemoteConfig | null;
}

interface Props {
  open: boolean;
  profile: ProfileInfo | null;
  profileGroups: { id: string; name: string }[];
  availableTools: string[];
  inventoryScanning?: boolean;
  busy?: boolean;
  onClose: () => void;
  onSave: (profileId: string, patch: ProfileSettingsPatch) => string | void | Promise<string | void>;
  onDelete: (profile: ProfileInfo) => void | Promise<void>;
}

export function ProfileSettingsDialog({
  open,
  profile,
  profileGroups,
  availableTools,
  inventoryScanning = false,
  busy = false,
  onClose,
  onSave,
  onDelete,
}: Props) {
  const { t } = useLocale();
  const [name, setName] = useState("");
  const [cwd, setCwd] = useState("");
  const [tool, setTool] = useState(PLAIN_SHELL_TOOL_ID);
  const [broadcastInput, setBroadcastInput] = useState(false);
  const [accentColor, setAccentColor] = useState<string | null>(null);
  const [savedCommands, setSavedCommands] = useState<SavedCommandSnippet[]>([]);
  const [groupId, setGroupId] = useState("");
  const [saveError, setSaveError] = useState("");
  const [remoteDraft, setRemoteDraft] = useState<RemoteSshDraft>(() => remoteToDraft(null));
  const [remoteTouched, setRemoteTouched] = useState(false);
  const [tab, setTab] = useState<ProfileDialogTab>("general");

  const tools = profileToolChoices(availableTools, profile?.defaultTool);

  useEffect(() => {
    if (!open || !profile) return;
    setName(profile.name);
    setCwd(profile.defaultCwd ?? "");
    setTool(profile.defaultTool || PLAIN_SHELL_TOOL_ID);
    setBroadcastInput(profile.broadcastInput ?? false);
    setAccentColor(profile.accentColor ?? null);
    setSavedCommands(profile.savedCommands ?? []);
    setGroupId(profile.workspaceId);
    setRemoteDraft(remoteToDraft(profile.remote));
    setRemoteTouched(false);
    setTab("general");
    setSaveError("");
  }, [open, profile]);

  if (!profile) return null;

  const effectiveTool = tools.includes(tool) ? tool : (tools[0] ?? PLAIN_SHELL_TOOL_ID);
  const remoteInvalid = invalidRemoteField(remoteDraft);

  async function handleBrowse() {
    const picked = await window.api.pickFolder(cwd || undefined);
    if (picked) setCwd(picked);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      // The name field may be on the other tab — switch there and say why.
      setSaveError(t("profile.dialog.err.nameRequired"));
      setTab("general");
      return;
    }
    if (remoteInvalid) {
      setRemoteTouched(true);
      setTab("remote");
      return;
    }
    setSaveError("");
    const error = await onSave(profile!.id, {
      name: trimmedName,
      defaultCwd: cwd.trim(),
      defaultTool: effectiveTool,
      broadcastInput,
      accentColor,
      groupId: groupId || profile!.workspaceId,
      remote: draftToRemote(remoteDraft),
      savedCommands: savedCommands
        .map((s) => ({
          ...s,
          name: s.name.trim(),
          command: s.command.trim(),
        }))
        .filter((s) => s.name && s.command),
    });
    if (error) setSaveError(error);
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[min(90vh,720px)] max-w-md flex-col overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-chrome-border-subtle px-5 py-4">
          <DialogTitle className="text-[15px]">{t("profile.dialog.settingsTitle")}</DialogTitle>
        </DialogHeader>
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={handleSubmit}>
        <div className="shrink-0 px-5 pt-3">
          <ProfileDialogTabs
            value={tab}
            onChange={setTab}
            remoteEnabled={remoteDraft.enabled || remoteDraft.wsl}
            remoteInvalid={remoteTouched && remoteInvalid !== null}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-5 pb-4">
        {tab === "general" ? (
        <div role="tabpanel" id="profile-tabpanel-general" aria-labelledby="profile-tab-general" className="ui-view-rise">
        <Label className="mb-3 block">
          <span className="mb-1 block text-[11px] font-normal text-chrome-text-subtle">
            {t("profile.dialog.name")}
          </span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            placeholder={t("profile.dialog.namePlaceholder")}
            className="border-chrome-border-subtle bg-chrome-bg text-[13px] text-chrome-text placeholder:text-chrome-text-dim focus-visible:border-chrome-border-hover"
          />
        </Label>

        <Label className="mb-3 block">
          <span className="mb-1 block text-[11px] font-normal text-chrome-text-subtle">
            {t("profile.dialog.group")}
          </span>
          <p className="mb-1.5 text-[10px] font-normal text-chrome-text-dim">
            {t("profile.dialog.groupHint")}
          </p>
          <select
            value={groupId}
            onChange={(e) => setGroupId(e.target.value)}
            disabled={busy || profileGroups.length === 0}
            className="w-full rounded-md border border-chrome-border-subtle bg-chrome-bg px-3 py-2 text-[13px] text-chrome-text focus:border-chrome-border-hover focus:outline-none disabled:opacity-40"
          >
            {profileGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </Label>

        {remoteDraft.enabled ? (
          <p className="mb-3 rounded-md border border-chrome-border-subtle px-3 py-2 text-[11px] text-chrome-text-dim">
            {t("profile.remote.cwdReplacesLocal")}
          </p>
        ) : (
        <Label className="mb-3 block">
          <span className="mb-1 block text-[11px] font-normal text-chrome-text-subtle">
            {t("profile.dialog.defaultDir")}
          </span>
          <p className="mb-1.5 text-[10px] font-normal text-chrome-text-dim">
            {t("profile.dialog.defaultDirHint")}
          </p>
          <div className="flex gap-2">
            <Input
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              placeholder={t("profile.dialog.cwdPlaceholder")}
              className="min-w-0 flex-1 border-chrome-border-subtle bg-chrome-bg text-[13px] text-chrome-text placeholder:text-chrome-text-dim focus-visible:border-chrome-border-hover"
            />
            <button
              type="button"
              onClick={() => void handleBrowse()}
              disabled={busy}
              className="shrink-0 cursor-pointer rounded-md border border-chrome-border-strong px-3 py-2 text-[12px] text-chrome-text-secondary hover:border-chrome-border-hover disabled:opacity-40"
            >
              {t("profile.dialog.browse")}
            </button>
          </div>
          {remoteDraft.wsl ? (
            <p className="mt-1.5 text-[10px] font-normal text-chrome-text-dim">{t("profile.wsl.cwdHint")}</p>
          ) : null}
        </Label>
        )}

        <fieldset className="mb-4">
          <legend className="mb-2 block text-[11px] text-chrome-text-subtle">{t("profile.dialog.accentLegend")}</legend>
          <ProfileColorPicker value={accentColor} onChange={setAccentColor} disabled={busy} />
        </fieldset>

        <fieldset className="mb-4 rounded-lg border border-chrome-border-subtle bg-chrome-surface/40 p-3">
          <legend className="mb-2 flex items-center gap-2 text-[11px] text-chrome-text-subtle">
            {t("profile.dialog.defaultTool")}
            {inventoryScanning && (
              <span className="text-[10px] text-chrome-text-dim">· {t("profile.dialog.detectingMore")}</span>

            )}
          </legend>
          <div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {tools.map((toolId) => (
              <label
                key={toolId}
                className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 transition-colors ${
                  effectiveTool === toolId
                    ? "border-accent/50 bg-accent/15 text-chrome-accent-text"
                    : "border-chrome-border-subtle text-chrome-text-secondary hover:border-chrome-border-hover"

                }`}
              >
                <input
                  type="radio"
                  name={`defaultTool-${profile.id}`}
                  value={toolId}
                  checked={effectiveTool === toolId}
                  onChange={() => setTool(toolId)}
                  className="sr-only"
                />
                <ToolLogo tool={toolId} size={16} />
                <span className="text-[13px]">{profileToolLabel(toolId)}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <Label className="mb-5 flex cursor-pointer items-center gap-2 rounded-md border border-chrome-border-subtle px-3 py-2.5 text-[13px] font-normal text-chrome-text-secondary">
          <Checkbox
            checked={broadcastInput}
            onCheckedChange={(v) => setBroadcastInput(v === true)}
            disabled={busy}
          />
          {t("profile.syncBroadcast")}
        </Label>

        <SavedCommandsEditor value={savedCommands} onChange={setSavedCommands} disabled={busy} />
        </div>
        ) : (
          <ProfileRemoteSshSection
            value={remoteDraft}
            onChange={(next) => {
              setRemoteDraft(next);
              setRemoteTouched(true);
            }}
            invalid={remoteTouched ? remoteInvalid : null}
            disabled={busy}
          />
        )}
        </div>

        <DialogFooter className="shrink-0 flex-col gap-2 border-t border-chrome-border-subtle px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          {saveError ? <p className="w-full text-[12px] text-fail sm:order-first sm:w-auto">{saveError}</p> : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void onDelete(profile)}
            className="mr-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            {t("profile.dialog.delete")}
          </Button>
          <div className="flex w-full gap-2 sm:w-auto">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>
              {t("profile.dialog.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {t("profile.dialog.save")}
            </Button>
          </div>
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
