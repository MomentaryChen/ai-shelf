import type { Messages } from "../lib/i18n.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { Icon } from "./Icons.js";
import { ThemePicker } from "./ThemePicker.js";

export interface SettingsSheetProps {
  messages: Messages;
  /** The name this phone was paired under, when known. */
  deviceName: string | null;
  onUnpair: () => void;
  onClose: () => void;
}

/** Everything about this phone rather than about a terminal: its theme and its pairing. */
export function SettingsSheet(props: SettingsSheetProps) {
  const { messages } = props;
  return (
    <div className="sheet-layer">
      <button
        type="button"
        className="sheet-scrim"
        aria-label={messages.close}
        onClick={props.onClose}
      />
      <div className="sheet" role="dialog" aria-modal="true" aria-label={messages.settings}>
        <header className="sheet-head">
          <div className="sheet-titles">
            <h2 className="sheet-title">{messages.settings}</h2>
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
        <div className="sheet-body settings-body">
          <ThemePicker messages={messages} />
          <section className="settings-pairing" aria-label={messages.settingsPairing}>
            <h3 className="settings-label">{messages.settingsPairing}</h3>
            {props.deviceName && (
              <p className="settings-note">{messages.pairedAs(props.deviceName)}</p>
            )}
            <ConfirmButton
              label={messages.unpair}
              confirmLabel={messages.unpairConfirm}
              onConfirm={props.onUnpair}
            />
          </section>
        </div>
      </div>
    </div>
  );
}
