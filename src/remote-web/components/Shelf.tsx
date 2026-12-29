import type { CSSProperties, ReactNode } from "react";
import type { Messages } from "../lib/i18n.js";
import { BrandIcon } from "./Icons.js";

/** The board the cards stand on; its front edge carries the shelf's name. */
export function Plank(props: {
  label?: string;
  count?: string;
  accent?: string;
  /** A control at the board's right end. */
  children?: ReactNode;
}) {
  return (
    <div className="plank">
      {props.accent && (
        <span className="plank-accent" style={{ background: props.accent }} aria-hidden="true" />
      )}
      <span className="plank-label">{props.label}</span>
      {props.count && <span className="plank-count">{props.count}</span>}
      {props.children}
    </div>
  );
}

function ghost(width: number, height: number): CSSProperties {
  return { width, height };
}

/** Two shelves with nothing on them yet: outlines where terminals would stand. */
export function EmptyShelves(props: { label: string; rows?: 1 | 2 }) {
  return (
    <div className="ghost-shelves" aria-hidden="true">
      <div className="ghost-row">
        <span className="ghost" style={ghost(150, 76)} />
        <span className="ghost" style={ghost(70, 48)} />
        <span className="ghost" style={ghost(70, 62)} />
      </div>
      <Plank label={props.label} />
      {props.rows !== 1 && (
        <>
          <div className="ghost-row ghost-row-second">
            <span className="ghost" style={ghost(96, 44)} />
            <span className="ghost" style={ghost(96, 58)} />
          </div>
          <Plank />
        </>
      )}
    </div>
  );
}

/** Mark and product name; `children` is the right-hand side of the row. */
export function BrandRow(props: { messages: Messages; sub?: string; children?: ReactNode }) {
  return (
    <div className="brand">
      <BrandIcon size={30} />
      <div className="brand-text">
        <div className="brand-name">{props.messages.appName}</div>
        {props.sub && <div className="brand-sub">{props.sub}</div>}
      </div>
      {props.children}
    </div>
  );
}
