import { useEffect, useMemo, useRef, useState } from "react";
import type { ProfileInfo, ProfileRemoteConfig } from "../types";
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
import {
  profileCreateDefaults,
  type ProfileStartFrom,
} from "../utils/profile-templates";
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

interface Props {
  open: boolean;
  profiles: ProfileInfo[];
  profileGroups: { id: string; name: string }[];
  defaultGroupId: string;
  availableTools: string[];
  inventoryScanning?: boolean;
  onClose: () => void;
  onCreate: (opts: {
    groupId: string;
    name: string;
    defaultCwd: string;
    defaultTool: string;
    accentColor: string | null;
    broadcastInput: boolean;
    /** null = local profile. */
    remote: ProfileRemoteConfig | null;
    copyFromProfileId?: string;
  }) => string | void | Promise<string | void>;
  onQuickCreateGroup?: (name: string) => Promise<{ ok: boolean; groupId?: string; error?: string }>;
}

export function ProfileCreateDialog({
  open,
  profiles,
  profileGroups,
  defaultGroupId,
  availableTools,
  inventoryScanning = false,
  onClose,
  onCreate,
  onQuickCreateGroup,
}: Props) {
  const { t } = useLocale();
  const [name, setName] = useState("");
  const [cwd, setCwd] = useState("");
  const [tool, setTool] = useState("");
  const [accentColor, setAccentColor] = useState<string | null>(null);
  const [broadcastInput, setBroadcastInput] = useState(false);
  const [startFrom, setStartFrom] = useState<ProfileStartFrom>("blank");
  const [copyFromProfileId, setCopyFromProfileId] = useState<string | null>(null);
  const [groupId, setGroupId] = useState(defaultGroupId);
  const [newGroupName, setNewGroupName] = useState("");
  const [quickCreatingGroup, setQuickCreatingGroup] = useState(false);
  const [groupErr, setGroupErr] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [tab, setTab] = useState<ProfileDialogTab>("general");
  const [remoteDraft, setRemoteDraft] = useState<RemoteSshDraft>(() => remoteToDraft(null));
  const [remoteTouched, setRemoteTouched] = useState(false);

  const tools = useMemo(
    () => profileToolChoices(availableTools),
    [availableTools],
  );
  const wasOpenRef = useRef(false);
  const startKeyRef = useRef("blank:");
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open) return;

    if (justOpened) {
      setGroupId(defaultGroupId);
      setNewGroupName("");
      setGroupErr("");
      setStartFrom("blank");
      setCopyFromProfileId(null);
      setTab("general");
      setRemoteDraft(remoteToDraft(null));
      setRemoteTouched(false);
      setSubmitError("");
      setSubmitting(false);
      startKeyRef.current = "blank:";
      const defaults = profileCreateDefaults("blank", profiles, null, tools);
      setName("");
      setCwd(defaults.defaultCwd);
      setAccentColor(defaults.accentColor);
      setBroadcastInput(defaults.broadcastInput);
      setTool(defaults.defaultTool);
      return;
    }

    const startKey = `${startFrom}:${copyFromProfileId ?? ""}`;
    if (startKey === startKeyRef.current) return;
    startKeyRef.current = startKey;

    const defaults = profileCreateDefaults(
      startFrom,
      profiles,
      copyFromProfileId,
      tools,
    );
    setCwd(defaults.defaultCwd);
    setTool(defaults.defaultTool);
    setAccentColor(defaults.accentColor);
    setBroadcastInput(defaults.broadcastInput);
    // Copying a profile copies its SSH target too; templates / blank start local.
    const source =
      startFrom === "copy" ? profiles.find((p) => p.id === copyFromProfileId) : undefined;
    setRemoteDraft(remoteToDraft(source?.remote ?? null));
    setRemoteTouched(false);
    if (defaults.copyNameSource !== undefined) {
      setName(t("profile.dialog.copyNameDefault", { name: defaults.copyNameSource }));
    }
  }, [open, startFrom, copyFromProfileId, profiles, tools, t, defaultGroupId]);

  useEffect(() => {
    if (!open) return;
    setTool((prev) => {
      if (prev && tools.includes(prev)) return prev;
      return tools[0] ?? PLAIN_SHELL_TOOL_ID;
    });
  }, [open, tools]);

  const effectiveTool = tools.includes(tool) ? tool : (tools[0] ?? PLAIN_SHELL_TOOL_ID);
  const canCopy = profiles.length > 0;
  const remoteInvalid = invalidRemoteField(remoteDraft);

  function handleStartFromChange(next: ProfileStartFrom) {
    setStartFrom(next);
    if (next === "copy" && !copyFromProfileId && profiles[0]) {
      setCopyFromProfileId(profiles[0].id);
    }
    if (next !== "copy") {
      setCopyFromProfileId(null);
      if (next === "blank") setName("");
    }
  }

  async function handleBrowse() {
    const picked = await window.api.pickFolder(cwd || undefined);
    if (picked) setCwd(picked);
  }

  /** Missing General-tab fields: switch there and say why (the button stays enabled). */
  function showGeneralError(message: string, focusName: boolean) {
    setSubmitError(message);
    setTab("general");
    if (focusName) window.setTimeout(() => nameInputRef.current?.focus(), 0);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const trimmed = name.trim();
    if (!trimmed) {
      showGeneralError(t("profile.dialog.err.nameRequired"), true);
      return;
    }
    if (!groupId) {
      showGeneralError(t("profile.dialog.err.groupRequired"), false);
      return;
    }
    if (!effectiveTool) return;
    if (remoteInvalid) {
      setRemoteTouched(true);
      setTab("remote");
      return;
    }
    setSubmitError("");
    setSubmitting(true);
    const error = await onCreate({
      groupId,
      name: trimmed,
      defaultCwd: cwd.trim(),
      defaultTool: effectiveTool,
      accentColor,
      broadcastInput,
      remote: draftToRemote(remoteDraft),
      copyFromProfileId:
        startFrom === "copy" && copyFromProfileId ? copyFromProfileId : undefined,
    });
    setSubmitting(false);
    if (error) {
      // Keep the dialog (and everything typed) open so the user can fix it.
      setSubmitError(error);
      return;
    }
    setName("");
    setCwd("");
    setTool(tools[0] ?? PLAIN_SHELL_TOOL_ID);
    setAccentColor(null);
    setBroadcastInput(false);
    setStartFrom("blank");
    setCopyFromProfileId(null);
    setRemoteDraft(remoteToDraft(null));
    setRemoteTouched(false);
    setTab("general");
  }

  async function handleQuickCreateGroup() {
    const trimmed = newGroupName.trim();
    if (!trimmed || !onQuickCreateGroup) return;
    setQuickCreatingGroup(true);
    setGroupErr("");
    const r = await onQuickCreateGroup(trimmed);
    setQuickCreatingGroup(false);
    if (!r.ok || !r.groupId) {
      setGroupErr(r.error ?? t("profileGroup.failedCreate"));
      return;
    }
    setGroupId(r.groupId);
    setNewGroupName("");
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="flex max-h-[min(90vh,720px)] max-w-md flex-col overflow-hidden p-0"
        onOpenAutoFocus={(e) => {
          // Radix focuses the first tabbable (the "start from" select) by default;
          // land the caret in the name field instead, like the pre-shadcn dialog.
          e.preventDefault();
          nameInputRef.current?.focus();
        }}
      >
        <DialogHeader className="shrink-0 border-b border-chrome-border-subtle px-5 py-4">
          <DialogTitle className="text-[15px]">{t("profile.dialog.createTitle")}</DialogTitle>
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
        <fieldset className="mb-4">
          <legend className="mb-2 block text-[11px] text-chrome-text-subtle">
            {t("profile.dialog.startFromLegend")}
          </legend>
          <select
            value={startFrom}
            onChange={(e) => handleStartFromChange(e.target.value as ProfileStartFrom)}
            className="w-full rounded-md border border-chrome-border-subtle bg-chrome-bg px-3 py-2 text-[13px] text-chrome-text focus:border-chrome-border-hover focus:outline-none"
          >
            <option value="blank">{t("profile.dialog.startBlank")}</option>
            <option value="template-solo">{t("profile.dialog.templateSolo")}</option>
            <option value="template-multi">{t("profile.dialog.templateMulti")}</option>
            <option value="template-shell">{t("profile.dialog.templateShell")}</option>
            <option value="copy" disabled={!canCopy}>
              {t("profile.dialog.startCopy")}
            </option>
          </select>
          {startFrom === "copy" && canCopy && (
            <label className="mt-2 block">
              <span className="mb-1 block text-[10px] text-chrome-text-dim">
                {t("profile.dialog.copyFromProfile")}
              </span>
              <select
                value={copyFromProfileId ?? ""}
                onChange={(e) => setCopyFromProfileId(e.target.value || null)}
                className="w-full rounded-md border border-chrome-border-subtle bg-chrome-bg px-3 py-2 text-[13px] text-chrome-text focus:border-chrome-border-hover focus:outline-none"
              >
                {profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {startFrom !== "blank" && (
            <p className="mt-2 text-[10px] text-chrome-text-dim">
              {startFrom === "copy"
                ? t("profile.dialog.copyHint")
                : t("profile.dialog.templateHint")}
            </p>
          )}
        </fieldset>

        <label className="mb-3 block">
            <span className="mb-1 block text-[11px] text-chrome-text-subtle">
              {t("profile.dialog.group")}
            </span>
            {profileGroups.length > 0 ? (
            <select
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              className="w-full rounded-md border border-chrome-border-subtle bg-chrome-bg px-3 py-2 text-[13px] text-chrome-text focus:border-chrome-border-hover focus:outline-none"
            >
              {profileGroups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            ) : (
              <p className="rounded-md border border-warn/35 bg-warn/10 px-3 py-2 text-[12px] text-warn">
                {t("profileGroup.emptyHint")}
              </p>
            )}
            <div className="mt-2 flex gap-2">
              <Input
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder={t("profileGroup.quickCreatePlaceholder")}
                aria-label={t("profileGroup.quickCreatePlaceholder")}
                className="min-w-0 flex-1 border-chrome-border-subtle bg-chrome-bg text-[13px] text-chrome-text placeholder:text-chrome-text-dim focus-visible:border-chrome-border-hover"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleQuickCreateGroup();
                  }
                }}
              />
              <button
                type="button"
                onClick={() => void handleQuickCreateGroup()}
                disabled={quickCreatingGroup || !newGroupName.trim() || !onQuickCreateGroup}
                aria-label={t("profileGroup.create")}
                className="shrink-0 rounded-md border border-chrome-border-strong px-3 py-2 text-[12px] text-chrome-text-secondary hover:border-chrome-border-hover disabled:opacity-40"
              >
                {quickCreatingGroup ? t("profileGroup.creating") : t("profileGroup.create")}
              </button>
            </div>
            {groupErr && (
              <p className="mt-1 text-[11px] text-fail">{groupErr}</p>
            )}
          </label>

        <Label className="mb-3 block">
          <span className="mb-1 block text-[11px] font-normal text-chrome-text-subtle">
            {t("profile.dialog.name")}
          </span>
          <Input
            ref={nameInputRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("profile.dialog.namePlaceholder")}
            className="border-chrome-border-subtle bg-chrome-bg text-[13px] text-chrome-text placeholder:text-chrome-text-dim focus-visible:border-chrome-border-hover"
          />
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
              className="shrink-0 cursor-pointer rounded-md border border-chrome-border-strong px-3 py-2 text-[12px] text-chrome-text-secondary hover:border-chrome-border-hover"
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
          <p className="mb-2 text-[10px] text-chrome-text-dim">{t("profile.dialog.accentAuto")}</p>

          <ProfileColorPicker value={accentColor} onChange={setAccentColor} />
        </fieldset>

        <fieldset className="mb-4">
          <legend className="mb-2 flex items-center gap-2 text-[11px] text-chrome-text-subtle">
            {t("profile.dialog.defaultTool")}
            {inventoryScanning && tools.length > 0 && (
              <span className="text-[10px] text-chrome-text-dim">· {t("profile.dialog.detectingMore")}</span>
            )}
          </legend>
          <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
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
                  name="defaultTool"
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

        <Label className="mb-1 flex cursor-pointer items-center gap-2 rounded-md border border-chrome-border-subtle px-3 py-2.5 text-[13px] font-normal text-chrome-text-secondary">
          <Checkbox checked={broadcastInput} onCheckedChange={(v) => setBroadcastInput(v === true)} />
          {t("profile.syncBroadcast")}
        </Label>
        </div>
        ) : (
          <ProfileRemoteSshSection
            value={remoteDraft}
            onChange={(next) => {
              setRemoteDraft(next);
              setRemoteTouched(true);
            }}
            invalid={remoteTouched ? remoteInvalid : null}
          />
        )}
        </div>

        {submitError ? (
          <p role="alert" className="shrink-0 px-5 pb-3 text-[12px] text-fail">
            {submitError}
          </p>
        ) : null}
        <DialogFooter className="shrink-0 border-t border-chrome-border-subtle px-5 py-4">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t("profile.dialog.cancel")}
          </Button>
          {/* Never silently disabled: missing fields may sit on the other tab, so submit explains. */}
          <Button type="submit" size="sm" disabled={submitting}>
            {t("profile.dialog.create")}
          </Button>
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
