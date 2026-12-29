import { useEffect, useState } from "react";
import { Icon } from "./Icons.js";

/** "Unpair this phone": the first tap arms it, a second within four seconds does it. */
export function ConfirmButton(props: {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(timer);
  }, [armed]);

  return (
    <button
      type="button"
      className={`outline-button${armed ? " outline-button-danger" : ""}`}
      onClick={() => {
        if (armed) {
          setArmed(false);
          props.onConfirm();
        } else {
          setArmed(true);
        }
      }}
    >
      <Icon name="logout" size={18} />
      {armed ? props.confirmLabel : props.label}
    </button>
  );
}
