import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

/** How long the press has to be held before it counts. */
export const HOLD_MS = 1200;

export interface HoldToConfirmProps {
  /** Fires once, after the press has been held for the full duration. */
  onConfirm: () => void;
  /** The button label, e.g. "Hold to send to anna@example.com". */
  children: ReactNode;
  disabled?: boolean;
  size?: "sm" | "md";
  className?: string;
  "aria-label"?: string;
}

/**
 * A send gate that needs a deliberate press-and-hold (pointer or keyboard):
 * a fill grows across the button while held, and the action fires when it
 * reaches the end. Releasing early cancels. Hard to trip by accident on a
 * phone in a hurry, without a second dialog.
 */
export function HoldToConfirm({
  onConfirm,
  children,
  disabled = false,
  size = "sm",
  className = "",
  "aria-label": ariaLabel,
}: HoldToConfirmProps) {
  const [progress, setProgress] = useState(0);
  const raf = useRef<number | null>(null);
  const startedAt = useRef(0);
  const fired = useRef(false);

  const cancel = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    if (!fired.current) setProgress(0);
  }, []);

  useEffect(() => cancel, [cancel]);

  const begin = () => {
    if (disabled || raf.current !== null) return;
    fired.current = false;
    setProgress(0);
    startedAt.current = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - startedAt.current) / HOLD_MS);
      setProgress(p);
      if (p >= 1) {
        raf.current = null;
        fired.current = true;
        onConfirm();
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };

  const classes = ["btn", "btn--primary", size === "sm" ? "btn--sm" : "", "hold-btn", className]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      className={classes}
      disabled={disabled}
      aria-label={ariaLabel}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        begin();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onPointerLeave={cancel}
      onKeyDown={(e) => {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) {
          e.preventDefault();
          begin();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") cancel();
      }}
      onBlur={cancel}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="hold-btn__fill" style={{ width: `${progress * 100}%` }} aria-hidden="true" />
      <span className="hold-btn__label">{children}</span>
    </button>
  );
}
