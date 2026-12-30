import type { ReactNode } from "react";
import { describeError } from "../../shared/error-details.js";
import type { Messages } from "../lib/i18n.js";
import type { PairFailure } from "../pairing.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { BrandIcon, Icon, Spinner, type IconName } from "./Icons.js";
import { BrandRow, EmptyShelves, Plank } from "./Shelf.js";

/** Why the pairing steps are on screen, when there is something to say about it. */
export type UnpairedNotice =
  | PairFailure
  /** The desktop removed this phone. */
  | "revoked"
  /** This phone asked the desktop to unpair it, and it did. */
  | "signed_out"
  /** The keys were deleted here without the desktop hearing of it. */
  | "unpaired_here";

/** Paired once, but something has to be decided by the user before it can connect again. */
export type PairingProblem =
  /** The desktop knows the cookie but this browser has no key. */
  | "key_missing"
  /** This browser has a key but the desktop does not know the cookie. */
  | "cookie_rejected"
  /** The encrypted channel failed to come up, several times running. */
  | "insecure";

function noticeText(notice: UnpairedNotice, messages: Messages): string {
  switch (notice) {
    case "invalid_link":
      return messages.pairErrorInvalidLink;
    case "expired":
      return messages.pairErrorExpired;
    case "rejected":
      return messages.pairErrorRejected;
    case "rate_limited":
      return messages.pairErrorRateLimited;
    case "busy":
      return messages.pairErrorBusy;
    case "wrong_desktop":
      return messages.pairErrorWrongDesktop;
    case "disabled":
      return messages.pairErrorDisabled;
    case "storage":
      return messages.pairErrorStorage;
    case "network":
      return messages.pairErrorNetwork;
    case "outdated":
      return messages.outdatedBody;
    case "failed":
      return messages.pairErrorFailed;
    case "revoked":
      return messages.pairRevoked;
    case "signed_out":
      return messages.pairSignedOut;
    case "unpaired_here":
      return messages.pairUnpairedHere;
  }
}

const STEP_ICONS: readonly IconName[] = ["monitor", "sliders", "qr"];

/** Pairing, problems, unreachable and outdated share one page: brand, a shelf, a serif title. */
function Notice(props: {
  messages: Messages;
  title: string;
  shelves?: 1 | 2;
  /** Replaces the empty shelves. */
  shelf?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="screen">
      <main className="notice">
        <BrandRow messages={props.messages} />
        {props.shelf ?? <EmptyShelves label={props.messages.shelfEmpty} rows={props.shelves} />}
        <h1>{props.title}</h1>
        {props.children}
      </main>
    </div>
  );
}

export function SplashScreen(props: { label: string }) {
  return (
    <div className="screen">
      <div className="splash" role="status">
        <BrandIcon size={56} />
        <p>{props.label}</p>
      </div>
    </div>
  );
}

/** Not paired: how to get a QR code, and what went wrong last time if anything did. */
export function UnpairedScreen(props: { messages: Messages; notice: UnpairedNotice | null }) {
  const { messages, notice } = props;
  const quiet = notice === "signed_out";
  return (
    <Notice messages={messages} title={messages.pairTitle}>
      <p className="notice-lead">{messages.pairIntro}</p>
      {notice && quiet ? (
        <p className="callout" role="status">
          {noticeText(notice, messages)}
        </p>
      ) : notice ? (
        <p className="callout callout-error" role="alert">
          <Icon name="alert" size={18} />
          <span>{noticeText(notice, messages)}</span>
        </p>
      ) : null}
      <ol className="steps">
        {messages.pairSteps.map((step, index) => (
          <li key={step}>
            <span className="step-icon">
              <Icon name={STEP_ICONS[index] ?? "monitor"} />
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
    </Notice>
  );
}

/**
 * The six digits the user types on the desktop. They stand on a shelf like
 * everything else here: large, plain text with no frame, cells or cursor, so
 * nothing about it invites typing on the phone.
 */
export function PairCodeScreen(props: {
  messages: Messages;
  code: string;
  deviceName: string;
  onCancel: () => void;
}) {
  const { messages, code } = props;
  const half = Math.ceil(code.length / 2);
  return (
    <Notice
      messages={messages}
      title={messages.pairCodeTitle}
      shelf={
        <div className="code-shelf">
          <p className="code" role="img" aria-label={messages.pairCodeSpoken(code)}>
            <span>{code.slice(0, half)}</span>
            <span>{code.slice(half)}</span>
          </p>
          <Plank label={messages.pairCodeLabel} />
        </div>
      }
    >
      <p className="notice-lead">{messages.pairCodeLead}</p>
      <p className="code-waiting" role="status">
        <Spinner />
        <span>{messages.pairCodeWaiting}</span>
      </p>
      <p className="code-hint">
        {props.deviceName && <span>{messages.pairCodeName(props.deviceName)}</span>}
        <span>{messages.pairCodeHint}</span>
      </p>
      <button type="button" className="outline-button code-cancel" onClick={props.onCancel}>
        {messages.pairCancel}
      </button>
    </Notice>
  );
}

/**
 * A pairing link was opened on a phone that already has a pairing. Keeping
 * it is the first, filled button: a link someone else sent must not win by a
 * careless tap.
 */
export function ReplacePairingScreen(props: {
  messages: Messages;
  onKeep: () => void;
  onReplace: () => void;
}) {
  const { messages } = props;
  return (
    <Notice messages={messages} title={messages.replaceTitle} shelves={1}>
      <p className="notice-lead" role="alert">
        {messages.replaceBody}
      </p>
      <p className="code-hint">
        <span>{messages.replaceHint}</span>
      </p>
      <div className="notice-actions">
        <button type="button" className="primary-button" onClick={props.onKeep}>
          {messages.replaceKeep}
        </button>
        <button type="button" className="outline-button" onClick={props.onReplace}>
          <Icon name="qr" size={18} />
          {messages.replaceConfirm}
        </button>
      </div>
    </Notice>
  );
}

function problemCopy(problem: PairingProblem, messages: Messages): { title: string; body: string } {
  switch (problem) {
    case "key_missing":
      return { title: messages.keyMissingTitle, body: messages.keyMissingBody };
    case "cookie_rejected":
      return { title: messages.cookieRejectedTitle, body: messages.cookieRejectedBody };
    case "insecure":
      return { title: messages.insecureTitle, body: messages.insecureBody };
  }
}

/**
 * Nothing here happens by itself (R7): the user tries again, goes to pair
 * again, or unpairs this phone. Only that last one deletes the stored key.
 */
export function ProblemScreen(props: {
  messages: Messages;
  problem: PairingProblem;
  onRetry: () => void;
  onPairAgain: () => void;
  onUnpair: () => void;
}) {
  const { messages, problem } = props;
  const { title, body } = problemCopy(problem, messages);
  const hasKey = problem !== "key_missing";
  return (
    <Notice messages={messages} title={title} shelves={1}>
      <p className={problem === "insecure" ? "callout callout-error" : "notice-lead"} role="alert">
        {problem === "insecure" && <Icon name="alert" size={18} />}
        <span>{body}</span>
      </p>
      <div className="notice-actions">
        {hasKey ? (
          <>
            <button type="button" className="primary-button" onClick={props.onRetry}>
              {messages.retry}
            </button>
            <button type="button" className="outline-button" onClick={props.onPairAgain}>
              <Icon name="qr" size={18} />
              {messages.pairAgain}
            </button>
            <ConfirmButton
              label={messages.unpair}
              confirmLabel={messages.unpairConfirm}
              onConfirm={props.onUnpair}
            />
          </>
        ) : (
          <button type="button" className="primary-button" onClick={props.onPairAgain}>
            {messages.pairAgain}
          </button>
        )}
      </div>
    </Notice>
  );
}

export function UnreachableScreen(props: { messages: Messages; onRetry: () => void }) {
  const { messages } = props;
  return (
    <Notice messages={messages} title={messages.unreachableTitle} shelves={1}>
      <p className="notice-lead">{messages.unreachableBody}</p>
      <button type="button" className="primary-button" onClick={props.onRetry}>
        {messages.retry}
      </button>
    </Notice>
  );
}

export function OutdatedScreen(props: { messages: Messages; onReload: () => void }) {
  const { messages } = props;
  return (
    <Notice messages={messages} title={messages.outdatedTitle} shelves={1}>
      <p className="notice-lead">{messages.outdatedBody}</p>
      <button type="button" className="primary-button" onClick={props.onReload}>
        {messages.reload}
      </button>
    </Notice>
  );
}

/** The page itself failed to draw. */
export function CrashedScreen(props: { messages: Messages; error: unknown; onReload: () => void }) {
  const { messages } = props;
  return (
    <Notice messages={messages} title={messages.crashedTitle} shelves={1}>
      <p className="notice-lead" role="alert">
        {messages.crashedBody}
      </p>
      <p className="notice-error">{describeError(props.error).summary}</p>
      <button type="button" className="primary-button" onClick={props.onReload}>
        {messages.reload}
      </button>
    </Notice>
  );
}

/** A passing remark over whatever is on screen: it goes away by itself. */
export function Toast(props: { text: string; onDismiss: () => void; dismissLabel: string }) {
  return (
    <div className="toast" role="status">
      <Icon name="alert" size={18} />
      <span>{props.text}</span>
      <button
        type="button"
        className="toast-close"
        aria-label={props.dismissLabel}
        onClick={props.onDismiss}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
