import type { ModelRequest } from "../support/model-server/index.ts"

/**
 * A request in the order in which a cache of prompts reads it: the tools, the prompt and the conversation. The marks that
 * say until where to keep it move with each request.
 */
export const piecesOf = ({ json }: ModelRequest) =>
  [json["tools"], json["system"], ...json["messages"] as ReadonlyArray<unknown>]
    .map((piece) => JSON.stringify(piece, (key, value) => key === "cache_control" ? undefined : value))
