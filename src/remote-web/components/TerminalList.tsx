import { useEffect, useMemo, useRef, useState } from "react";
import type { ConnectionStatus } from "../connection.js";
import type { RemoteLaunchProfile, RemoteTerminalState } from "../../shared/remote-protocol.js";
import {
  ALL_WORKSPACES,
  buildHomeSections,
  waitingElsewhere,
  type HomeRow,
  type HomeSection,
  type HomeWorkspace,
  type WorkspaceSelection,
} from "../lib/home.js";
import type { Messages } from "../lib/i18n.js";
import { launchProfileForShelf } from "../lib/new-terminal.js";
import type { TerminalStatusKind } from "../lib/terminals.js";
import { Icon, StateGlyph } from "./Icons.js";
import { BrandRow } from "./Shelf.js";
import { StatusBadge } from "./StatusBadge.js";
import { SettingsSheet } from "./SettingsSheet.js";

export function statusLabel(kind: TerminalStatusKind, messages: Messages): string {
  switch (kind) {
    case "waiting":
      return messages.stateWaiting;
    case "running":
      return messages.stateRunning;
    case "stalled":
      return messages.stateStalled;
    case "exited":
      return messages.stateExited;
    case "idle":
      return messages.stateIdle;
  }
}

/** The colour comes from the desktop's profile settings; only use it if CSS accepts it. */
function safeColor(color: string | null): string | undefined {
  if (!color) return undefined;
  return typeof CSS !== "undefined" && CSS.supports("color", color) ? color : undefined;
}

function Row(props: {
  row: HomeRow;
  messages: Messages;
  canClose: boolean;
  onOpen: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
}) {
  const { row, messages } = props;
  const { terminal, kind } = row;
  const name = terminal.label || terminal.tool;
  const state = statusLabel(kind, messages);
  const detail =
    !terminal.alive && terminal.exitCode !== null ? messages.exitCodeShort(terminal.exitCode) : "";
  const tool =
    terminal.tool && terminal.tool.toLowerCase() !== name.toLowerCase() ? terminal.tool : "";

  return (
    <li className={`row row-${kind}`}>
      <button
        type="button"
        className="row-open"
        aria-label={[name, state, detail, tool].filter(Boolean).join(", ")}
        onClick={() => props.onOpen(terminal.sessionId)}
      >
        <span className="row-glyph">
          <StateGlyph kind={kind} size={14} />
        </span>
        <span className="row-main">
          <span className="row-name">{name}</span>
          <span className="row-meta">
            <span className={`row-state state-${kind}`}>{state}</span>
            {detail && <span>{detail}</span>}
            {tool && <span className="row-tool">{tool}</span>}
          </span>
          {row.secondary && <span className="row-line">{row.secondary}</span>}
        </span>
      </button>
      <button
        type="button"
        className="row-close"
        aria-label={messages.closeTerminalNamed(name)}
        disabled={!props.canClose}
        onClick={() => props.onClose(terminal.sessionId)}
      >
        <Icon name="close" size={18} />
      </button>
    </li>
  );
}

function Section(props: {
  section: HomeSection;
  /** Name the workspace next to the profile: several are listed together. */
  showWorkspace: boolean;
  messages: Messages;
  /** The desktop's offer for this profile, when it lets a phone start a terminal here. */
  launch: RemoteLaunchProfile | null;
  canClose: boolean;
  onOpen: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  onNewTerminal: (profileId: string) => void;
}) {
  const { section, messages, launch } = props;
  const accent = safeColor(section.accentColor);
  return (
    <section className="group" aria-label={section.profileName}>
      <div className="group-head">
        <span className="group-accent" style={{ background: accent }} aria-hidden="true" />
        <h2 className="group-name">{section.profileName}</h2>
        {props.showWorkspace && section.workspaceName && (
          <span className="group-where">{section.workspaceName}</span>
        )}
        {launch && (
          <button
            type="button"
            className="group-add"
            aria-label={messages.newTerminalIn(section.profileName)}
            onClick={() => props.onNewTerminal(launch.id)}
          >
            <Icon name="plus" size={18} />
          </button>
        )}
      </div>
      {section.rows.length === 0 && <p className="group-empty">{messages.profileEmpty}</p>}
      <ul className="rows">
        {section.rows.map((row) => (
          <Row
            key={row.terminal.sessionId}
            row={row}
            messages={messages}
            canClose={props.canClose}
            onOpen={props.onOpen}
            onClose={props.onClose}
          />
        ))}
      </ul>
    </section>
  );
}

function Switcher(props: {
  workspaces: readonly HomeWorkspace[];
  selection: WorkspaceSelection;
  messages: Messages;
  onSelect: (selection: WorkspaceSelection) => void;
}) {
  const { workspaces, selection, messages } = props;
  // The chosen workspace may be one that the row has to scroll to.
  const bar = useRef<HTMLElement>(null);
  const selectedKey = selection.kind === "all" ? "all" : `id:${selection.id}`;
  useEffect(() => {
    bar.current
      ?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [selectedKey, workspaces.length]);
  const chip = (
    key: string,
    label: string,
    on: boolean,
    waiting: number,
    target: WorkspaceSelection,
  ) => (
    <button
      key={key}
      type="button"
      className={`ws-chip${on ? " ws-chip-on" : ""}`}
      aria-pressed={on}
      onClick={() => props.onSelect(target)}
    >
      <span className="ws-chip-name">{label}</span>
      {waiting > 0 && (
        <span className="ws-chip-count" aria-label={messages.workspaceWaiting(waiting)}>
          {waiting}
        </span>
      )}
    </button>
  );
  return (
    <nav className="ws-bar" ref={bar} aria-label={messages.workspaceSwitcher}>
      {/* First, so it is on screen however many workspaces follow. The total is in the headline. */}
      {chip("all", messages.workspaceAll, selection.kind === "all", 0, ALL_WORKSPACES)}
      {workspaces.map((workspace) =>
        chip(
          `id:${workspace.id}`,
          workspace.name || messages.workspaceUnnamed,
          selection.kind === "one" && selection.id === workspace.id,
          workspace.waiting,
          { kind: "one", id: workspace.id },
        ),
      )}
    </nav>
  );
}

export interface TerminalListProps {
  terminals: readonly RemoteTerminalState[];
  /** False until the first list has arrived, so "no terminals" is not shown too early. */
  listKnown: boolean;
  status: ConnectionStatus;
  deviceName: string;
  /** The page was opened over plain HTTP: say what the encryption does not cover. */
  insecureContext: boolean;
  messages: Messages;
  /** What the desktop lets this phone start. Empty hides every "new terminal" control. */
  launchProfiles: readonly RemoteLaunchProfile[];
  /** Every workspace the desktop mentions; one or none hides the switcher. */
  workspaces: readonly HomeWorkspace[];
  /** The workspace on screen. A view filter on this phone; the desktop is not told. */
  selection: WorkspaceSelection;
  onSelectWorkspace: (selection: WorkspaceSelection) => void;
  onOpen: (sessionId: string) => void;
  /** Ask to close a terminal; the question comes before anything is sent. */
  onClose: (sessionId: string) => void;
  /** With a profile id: straight to that profile's launchers. Without: choose the profile first. */
  onNewTerminal: (profileId?: string) => void;
  /** The user asked, twice, to unpair this phone. */
  onUnpair: () => void;
}

/** Home: the open terminals of one workspace as a list, under their profiles. */
export function TerminalList(props: TerminalListProps) {
  const { terminals, messages, launchProfiles, workspaces, selection } = props;
  const connected = props.status === "connected";
  const [settingsOpen, setSettingsOpen] = useState(false);
  const sections = useMemo(
    () => buildHomeSections(terminals, selection, launchProfiles),
    [terminals, selection, launchProfiles],
  );
  const waiting = sections.reduce((sum, section) => sum + section.waiting, 0);
  const elsewhere = waitingElsewhere(workspaces, selection);
  const several = workspaces.length > 1;
  const selected =
    selection.kind === "one" ? workspaces.find((w) => w.id === selection.id) : undefined;

  return (
    <div className="screen">
      <main className="home">
        <header className="home-head">
          <BrandRow messages={messages} sub={location.hostname}>
            <StatusBadge status={props.status} messages={messages} />
            <button
              type="button"
              className="head-button"
              aria-label={messages.settings}
              aria-haspopup="dialog"
              onClick={() => setSettingsOpen(true)}
            >
              <Icon name="sliders" size={20} />
            </button>
          </BrandRow>
          {props.insecureContext && (
            <p className="context-note">
              <Icon name="unlock" size={14} />
              <span>{messages.insecureContextNote}</span>
            </p>
          )}
        </header>

        {several && (
          <Switcher
            workspaces={workspaces}
            selection={selection}
            messages={messages}
            onSelect={props.onSelectWorkspace}
          />
        )}

        <div className="home-status">
          {sections.length > 0 && (
            <h1 className={`headline${waiting > 0 ? " headline-waiting" : ""}`} role="status">
              {waiting > 0 ? messages.listWaiting(waiting) : messages.listNoneWaiting}
            </h1>
          )}
          {elsewhere > 0 && (
            <p className="elsewhere" role="status">
              <StateGlyph kind="waiting" size={12} />
              <span>{messages.waitingElsewhere(elsewhere)}</span>
            </p>
          )}
        </div>

        {sections.length === 0 ? (
          props.listKnown ? (
            <div className="home-empty">
              <h1>
                {selected
                  ? messages.workspaceEmptyTitle(selected.name || messages.workspaceUnnamed)
                  : messages.listEmptyTitle}
              </h1>
              <p>{selected ? messages.workspaceEmptyBody : messages.listEmptyBody}</p>
            </div>
          ) : (
            <p className="home-loading">{messages.loading}</p>
          )
        ) : (
          <div className="groups">
            {sections.map((section) => (
              <Section
                key={section.profileKey}
                section={section}
                showWorkspace={several && selection.kind === "all"}
                messages={messages}
                launch={
                  connected ? launchProfileForShelf(launchProfiles, section.profileKey) : null
                }
                canClose={connected}
                onOpen={props.onOpen}
                onClose={props.onClose}
                onNewTerminal={props.onNewTerminal}
              />
            ))}
          </div>
        )}

        {launchProfiles.length > 0 && (
          <div className="home-new">
            <button
              type="button"
              className="outline-button outline-button-accent"
              disabled={!connected}
              onClick={() => props.onNewTerminal()}
            >
              <Icon name="plus" size={18} />
              {messages.newTerminal}
            </button>
          </div>
        )}
      </main>
      {settingsOpen && (
        <SettingsSheet
          messages={messages}
          deviceName={props.deviceName || null}
          onUnpair={props.onUnpair}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
