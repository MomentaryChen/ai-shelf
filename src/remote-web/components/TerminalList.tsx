import { useEffect, useMemo, useState } from "react";
import type { ConnectionStatus } from "../connection.js";
import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import type { Messages } from "../lib/i18n.js";
import { buildShelves, layoutShelfRows, type Shelf, type ShelfCard } from "../lib/shelves.js";
import { countWaiting, shortenCwd, type TerminalStatusKind } from "../lib/terminals.js";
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
  onOpen: (sessionId: string) => void;
}) {
  const { shelf, messages } = props;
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
      />
    </section>
  );
}

export interface TerminalListProps {
  terminals: readonly RemoteTerminalState[];
  /** False until the first list has arrived, so "no terminals" is not shown too early. */
  listKnown: boolean;
  status: ConnectionStatus;
  deviceName: string;
  messages: Messages;
  onOpen: (sessionId: string) => void;
  onSignOut: () => void;
}

/** Home: every open terminal as a live thumbnail, one shelf per profile. */
export function TerminalList(props: TerminalListProps) {
  const { terminals, messages } = props;
  const rows = useMemo(() => layoutShelfRows(buildShelves(terminals)), [terminals]);
  const waiting = useMemo(() => countWaiting(terminals), [terminals]);

  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  useEffect(() => {
    if (!confirmingSignOut) return;
    const timer = window.setTimeout(() => setConfirmingSignOut(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmingSignOut]);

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
                    <ShelfSection
                      key={shelf.profileKey}
                      shelf={shelf}
                      half
                      messages={messages}
                      onOpen={props.onOpen}
                    />
                  ))}
                </div>
              ) : (
                <ShelfSection
                  key={row.shelf.profileKey}
                  shelf={row.shelf}
                  messages={messages}
                  onOpen={props.onOpen}
                />
              ),
            )}
          </div>
        )}

        <footer className="wall-foot">
          {props.deviceName && <p>{messages.pairedAs(props.deviceName)}</p>}
          <button
            type="button"
            className={`outline-button${confirmingSignOut ? " outline-button-danger" : ""}`}
            onClick={() => {
              if (confirmingSignOut) props.onSignOut();
              else setConfirmingSignOut(true);
            }}
          >
            <Icon name="logout" size={18} />
            {confirmingSignOut ? messages.signOutConfirm : messages.signOut}
          </button>
        </footer>
      </main>
    </div>
  );
}
