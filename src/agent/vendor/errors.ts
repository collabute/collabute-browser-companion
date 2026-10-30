// Copied from collabute-desktop (scripts/sync-desktop-agent.mjs). Edit there, then sync.
import type { ClientToolErrorCode } from "./types";

/** Error with a contract error code; anything else maps to INTERNAL. */
export class ClientToolError extends Error {
  constructor(
    readonly code: ClientToolErrorCode,
    message: string
  ) {
    super(message);
    this.name = "ClientToolError";
  }
}

export function toClientToolError(error: unknown): ClientToolError {
  if (error instanceof ClientToolError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ClientToolError("INTERNAL", message || "Browser action failed.");
}
