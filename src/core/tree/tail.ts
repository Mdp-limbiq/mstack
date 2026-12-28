import { Effect } from "effect"
import { findSecrets } from "../schema/secrets.ts"
import type { Files } from "../services/platform.ts"
import { defaults } from "../settings.ts"

/** Leave lines with possible keys in the log when showing it to someone. */
export const shownLog = (text: string) => {
  const secrets = new Map(findSecrets(text).map(({ line, looksLike }) => [line, looksLike]))
  return text.split("\n").map((line, at) => {
    const looksLike = secrets.get(at + 1)
    return looksLike === undefined ? line : `(this line has what looks like ${looksLike}, and is only in the log)`
  }).join("\n")
}

/**
 * The end of a log, to be shown and sent: the last lines. A line with what looks like a key is taken out, because a
 * message with one is refused, and then nobody would know that the checks failed.
 */
export const tailOf = (files: Files["Service"], log: string, { log_lines: lines, log_characters: longest } = defaults.kept) =>
  Effect.map(files.tail(log, lines), (text) => {
    const shown = shownLog(text)
    return shown.length <= longest ? shown : `…${shown.slice(-longest)}`
  })
