/**
 * `agent create-chat` prints the new chat id. Accept the first UUID and nothing else
 * so a banner or error text cannot become a shell argument.
 */
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function parseCreateChatOutput(text: string): string | null {
  const id = UUID_RE.exec(text)?.[0];
  return id ? id.toLowerCase() : null;
}
