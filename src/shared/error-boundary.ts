import { Component, type ErrorInfo, type ReactNode } from "react";

export interface ErrorBoundaryProps {
  /** Which part of the page this guards; goes to the console with the error. */
  scope: string;
  /** Shown in place of the children. `reset` renders the children again. */
  fallback: (error: unknown, reset: () => void) => ReactNode;
  /** After a failure, a change of this value renders the children again. */
  resetKey?: unknown;
  /** Runs before the children can be rendered again: on reset, and when a failed boundary goes away. */
  onReset?: () => void;
  children: ReactNode;
}

interface State {
  /** Boxed: `null` and `undefined` can be thrown too. */
  failure: { error: unknown } | null;
}

/**
 * Keeps an error thrown while rendering `children` from unmounting the whole page.
 * Shared by the desktop renderer and the phone page; each brings its own fallback.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, State> {
  override state: State = { failure: null };

  static getDerivedStateFromError(error: unknown): State {
    return { failure: { error } };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`[error-boundary] ${this.props.scope}`, error, info.componentStack ?? "");
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps, prevState: State): void {
    // Only for a failure already on screen: one caused by this very change must stay.
    if (
      this.state.failure &&
      prevState.failure &&
      !Object.is(prevProps.resetKey, this.props.resetKey)
    ) {
      this.reset();
    }
  }

  override componentWillUnmount(): void {
    if (this.state.failure) this.props.onReset?.();
  }

  private readonly reset = (): void => {
    this.props.onReset?.();
    this.setState({ failure: null });
  };

  override render(): ReactNode {
    const { failure } = this.state;
    return failure ? this.props.fallback(failure.error, this.reset) : this.props.children;
  }
}
