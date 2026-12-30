/** What a caught value says about itself. Anything can be thrown, not only an Error. */
export interface ErrorDetails {
  /** One line, e.g. `TypeError: x is undefined`. */
  summary: string;
  /** The summary and, when there is one, the stack: the text to copy into a report. */
  details: string;
}

export function describeError(error: unknown): ErrorDetails {
  try {
    if (!(error instanceof Error)) {
      const summary = typeof error === "string" && error ? error : `Thrown value: ${String(error)}`;
      return { summary, details: summary };
    }
    const name = error.name || "Error";
    const summary = error.message ? `${name}: ${error.message}` : name;
    const stack = error.stack?.trim() ?? "";
    if (!stack) return { summary, details: summary };
    // V8 stacks begin with the message, unless it was changed after the throw.
    return { summary, details: stack.startsWith(summary) ? stack : `${summary}\n${stack}` };
  } catch {
    // A getter or toString that throws must not take the fallback down too.
    return { summary: "Unknown error", details: "Unknown error" };
  }
}
