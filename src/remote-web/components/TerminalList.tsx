import { useMemo } from "react";
import type { ConnectionStatus } from "../connection.js";
import type { RemoteLaunchProfile, RemoteTerminalState } from "../../shared/remote-protocol.js";
import type { Messages } from "../lib/i18n.js";
import { buildShelves, layoutShelfRows, type Shelf, type ShelfCard } from "../lib/shelves.js";
import { countWaiting, shortenCwd, type TerminalStatusKind } from "../lib/terminals.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { launchProfileForShelf } from "../lib/new-terminal.js";
import { Icon, StateGlyph } from "./Icons.js";
import { Preview } from "./Preview.js";
import { BrandRow, EmptyShelves, Plank } from "./Shelf.js";
import { StatusBadge } from "./StatusBadge.js";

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

function stateDetail(terminal: RemoteTerminalState, messages: Messages): string {
  return !terminal.alive && terminal.exitCode !== null
    ? messages.exitCodeShort(terminal.exitCode)
    : "";
}

/** What stands in for the picture while the desktop has not sent one. */
function Placeholder(props: { card: ShelfCard; messages: Messages }) {
  const { terminal, kind } = props.card;
  return (
    <span className="thumb thumb-none" aria-hidden="true">
      <span className="thumb-none-name">{terminal.label || terminal.tool}</span>
      {terminal.tool && terminal.tool !== terminal.label && (
        <span className="thumb-none-line">{terminal.tool}</span>
      )}
      <span className="thumb-none-line">{statusLabel(kind, props.messages)}</span>
      <span className="thumb-none-note">{props.messages.previewNone}</span>
    </span>
  );
}

function Card(props: {
  card: ShelfCard;
  /** The only card of a shelf that takes half a row. */
  half?: boolean;
  messages: Messages;
  onOpen: (sessionId: string) => void;
}) {
  const { card, messages } = props;
  const { terminal, kind } = card;
  const name = terminal.label || terminal.tool;
  const state = statusLabel(kind, messages);
  const detail = stateDetail(terminal, messages);
  const cwd = shortenCwd(terminal.cwd, 1);
  const wide = card.wide && !props.half;
  const waiting = kind === "waiting";

  return (
    <button
      type="button"
      className={`card card-${kind}${wide ? " card-wide" : ""}`}
      aria-label={[name, state, detail].filter(Boolean).join(", ")}
      onClick={() => props.onOpen(terminal.sessionId)}
    >
      {terminal.preview && terminal.preview.lines.length > 0 ? (
        <Preview
          preview={terminal.preview}
          variant={waiting ? "waiting" : wide ? "wide" : "half"}
          faded={kind === "exited"}
        />
      ) : (
        <Placeholder card={card} messages={messages} />
      )}
      {waiting ? (
        <span className="caption caption-waiting">
          <StateGlyph kind="waiting" size={16} />
          <span className="caption-main">
            <span className="caption-name">{name}</span>
            {cwd && <span className="caption-cwd">{cwd}</span>}
          </span>
          <span className="pill">{state}</span>
        </span>
      ) : (
        <span className="caption">
          <span className="caption-name">{name}</span>
          <span className={`caption-state state-${kind}`}>
            <StateGlyph kind={kind} size={12} />
            <span>{state}</span>
            {detail && <span className="caption-detail">{detail}</span>}
          </span>
          {cwd && <span className="caption-cwd">{cwd}</span>}
        </span>
      )}
    </button>
  );
}

function ShelfSection(props: {
  shelf: Shelf;
  half?: boolean;
  messages: Messages;
  /** The desktop's offer for this profile, when it lets a phone start a terminal here. */
  launch: RemoteLaunchProfile | null;
  onOpen: (sessionId: string) => void;
  onNewTerminal: (profileId: string) => void;
}) {
  const { shelf, messages, launch } = props;
  return (
    <section className={`shelf${props.half ? " shelf-half" : ""}`} aria-label={shelf.profileName}>
      <div className="shelf-cards">
        {shelf.cards.map((card) => (
          <Card
            key={card.terminal.sessionId}
            card={card}
            half={props.half}
            messages={messages}
            onOpen={props.onOpen}
          />
        ))}
      </div>
      <Plank
        label={shelf.profileName}
        accent={safeColor(shelf.accentColor)}
        count={props.half ? undefined : messages.shelfCount(shelf.cards.length)}
      >
        {launch && (
          <button
            type="button"
            className="plank-add"
            aria-label={messages.newTerminalIn(shelf.profileName)}
            onClick={() => props.onNewTerminal(launch.id)}
          >
            <Icon name="plus" size={16} />
          </button>
        )}
      </Plank>
    </section>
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
  onOpen: (sessionId: string) => void;
  /** With a profile id: straight to that profile's launchers. Without: choose the profile first. */
  onNewTerminal: (profileId?: string) => void;
  /** The user asked, twice, to unpair this phone. */
  onUnpair: () => void;
}

/** Home: every open terminal as a live thumbnail, one shelf per profile. */
export function TerminalList(props: TerminalListProps) {
  const { terminals, messages, launchProfiles } = props;
  const canStart = props.status === "connected";
  const shelfProps = (shelf: Shelf) => ({
    shelf,
    messages,
    launch: canStart ? launchProfileForShelf(launchProfiles, shelf.profileKey) : null,
    onOpen: props.onOpen,
    onNewTerminal: props.onNewTerminal,
  });
  const rows = useMemo(() => layoutShelfRows(buildShelves(terminals)), [terminals]);
  const waiting = useMemo(() => countWaiting(terminals), [terminals]);

  return (
    <div className="screen">
      <main className="wall">
        <header className="wall-head">
          <BrandRow messages={messages} sub={location.hostname}>
            <StatusBadge status={props.status} messages={messages} />
          </BrandRow>
          <h1 className={`headline${waiting > 0 ? " headline-waiting" : ""}`} role="status">
            {rows.length === 0
              ? messages.listTitle
              : waiting > 0
                ? messages.listWaiting(waiting)
                : messages.listNoneWaiting}
          </h1>
          {props.insecureContext && (
            <p className="context-note">
              <Icon name="unlock" size={14} />
              <span>{messages.insecureContextNote}</span>
            </p>
          )}
        </header>

        {rows.length === 0 ? (
          props.listKnown ? (
            <div className="wall-empty">
              <EmptyShelves label={messages.shelfEmpty} />
              <h2>{messages.listEmptyTitle}</h2>
              <p>{messages.listEmptyBody}</p>
            </div>
          ) : (
            <p className="wall-loading">{messages.loading}</p>
          )
        ) : (
          <div className="shelves">
            {rows.map((row) =>
              row.kind === "pair" ? (
                <div key={row.shelves[0].profileKey} className="shelf-pair">
                  {row.shelves.map((shelf) => (
                    <ShelfSection key={shelf.profileKey} half {...shelfProps(shelf)} />
                  ))}
                </div>
              ) : (
                <ShelfSection key={row.shelf.profileKey} {...shelfProps(row.shelf)} />
              ),
            )}
          </div>
        )}

        {launchProfiles.length > 0 && (
          <div className="wall-new">
            <button
              type="button"
              className="outline-button outline-button-accent"
              disabled={!canStart}
              onClick={() => props.onNewTerminal()}
            >
              <Icon name="plus" size={18} />
              {messages.newTerminal}
            </button>
          </div>
        )}

        <footer className="wall-foot">
          {props.deviceName && <p>{messages.pairedAs(props.deviceName)}</p>}
          <ConfirmButton
            label={messages.unpair}
            confirmLabel={messages.unpairConfirm}
            onConfirm={props.onUnpair}
          />
        </footer>
      </main>
    </div>
  );
}
