import type { ReactNode } from "react";
import type { RemoteLaunchProfile } from "../../shared/remote-protocol.js";
import type { Messages } from "../lib/i18n.js";
import {
  findLaunchProfile,
  findLauncher,
  groupLaunchProfiles,
  newTerminalErrorText,
  orderLaunchers,
  type NewTerminalState,
} from "../lib/new-terminal.js";
import { Icon } from "./Icons.js";

/** The colour comes from the desktop's profile settings; only use it if CSS accepts it. */
function safeColor(color: string | null): string | undefined {
  if (!color) return undefined;
  return typeof CSS !== "undefined" && CSS.supports("color", color) ? color : undefined;
}

export interface NewTerminalSheetProps {
  state: Exclude<NewTerminalState, { step: "closed" }>;
  /** What the desktop offers right now. Every row here is one of its entries. */
  profiles: readonly RemoteLaunchProfile[];
  messages: Messages;
  onPickProfile: (profileId: string) => void;
  onPickLauncher: (launcherId: string) => void;
  onBack: () => void;
  onClose: () => void;
}

/**
 * Two steps over the wall: which profile, then what to start in it. The
 * choices are the desktop's; tapping one sends its id and nothing else.
 */
export function NewTerminalSheet(props: NewTerminalSheetProps) {
  const { state, profiles, messages } = props;
  const profile = "profileId" in state ? findLaunchProfile(profiles, state.profileId) : null;

  let title = messages.newTerminal;
  let body: ReactNode;

  if (state.step === "profile") {
    title = messages.newTerminalPickProfile;
    body =
      profiles.length === 0 ? (
        <p className="sheet-note">{messages.newTerminalNoChoices}</p>
      ) : (
        groupLaunchProfiles(profiles).map((group) => (
          <section key={group.name} className="sheet-group" aria-label={group.name || undefined}>
            {group.name && <h3 className="sheet-group-name">{group.name}</h3>}
            {group.profiles.map((item) => (
              <button
                key={item.id}
                type="button"
                className="sheet-row"
                onClick={() => props.onPickProfile(item.id)}
              >
                <span
                  className="sheet-accent"
                  style={{ background: safeColor(item.accentColor) }}
                  aria-hidden="true"
                />
                <span className="sheet-row-name">{item.name}</span>
                <Icon name="chevRight" size={18} />
              </button>
            ))}
          </section>
        ))
      );
  } else if (state.step === "launcher") {
    title = messages.newTerminalPickLauncher;
    body = profile ? (
      <>
        {orderLaunchers(profile.launchers).map((launcher) => (
          <button
            key={launcher.id}
            type="button"
            className="sheet-row"
            onClick={() => props.onPickLauncher(launcher.id)}
          >
            <span className="sheet-row-name">{launcher.label}</span>
            {launcher.isDefault && <span className="sheet-tag">{messages.newTerminalDefault}</span>}
          </button>
        ))}
        {!state.direct && (
          <button type="button" className="sheet-link" onClick={props.onBack}>
            <Icon name="chevLeft" size={16} />
            {messages.newTerminalOtherProfile}
          </button>
        )}
      </>
    ) : (
      // The desktop stopped offering this profile while the sheet was open.
      <>
        <p className="sheet-note">{messages.newTerminalErrUnknown}</p>
        <button type="button" className="outline-button" onClick={props.onClose}>
          {messages.close}
        </button>
      </>
    );
  } else if (state.step === "sending") {
    const launcher = findLauncher(profile, state.launcherId);
    body = (
      <p className="sheet-progress" role="status">
        <span className="sheet-spinner" aria-hidden="true" />
        {messages.newTerminalStarting(launcher?.label ?? "", profile?.name ?? "")}
      </p>
    );
  } else if (state.step === "opening") {
    body = (
      <p className="sheet-progress" role="status">
        <span className="sheet-spinner" aria-hidden="true" />
        {messages.newTerminalOpening}
      </p>
    );
  } else {
    body = (
      <>
        <p className="sheet-error" role="alert">
          <Icon name="alert" size={18} />
          <span>{newTerminalErrorText(state.code, messages)}</span>
        </p>
        <div className="sheet-actions">
          <button type="button" className="outline-button" onClick={props.onClose}>
            {messages.close}
          </button>
          <button type="button" className="primary-button" onClick={props.onBack}>
            {messages.newTerminalPickAgain}
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="sheet-layer">
      <button
        type="button"
        className="sheet-scrim"
        aria-label={messages.close}
        onClick={props.onClose}
      />
      <div className="sheet" role="dialog" aria-modal="true" aria-label={messages.newTerminal}>
        <header className="sheet-head">
          <div className="sheet-titles">
            <h2 className="sheet-title">{title}</h2>
            {profile && state.step !== "profile" && (
              <p className="sheet-sub">
                {profile.group ? `${profile.group} · ${profile.name}` : profile.name}
              </p>
            )}
          </div>
          <button
            type="button"
            className="sheet-close"
            aria-label={messages.close}
            onClick={props.onClose}
          >
            <Icon name="close" size={18} />
          </button>
        </header>
        <div className="sheet-body">{body}</div>
      </div>
    </div>
  );
}
