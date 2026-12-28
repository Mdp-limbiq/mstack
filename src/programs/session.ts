import type { SessionEvent } from "@deepseek-ai/dsh-session"
import { formatSessionMarkdown } from "@deepseek-ai/dsh-session-log-export"
import { Effect, Schema } from "effect"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { stripVTControlCharacters } from "node:util"
import { logLines, logsOf } from "../core/capabilities/log.ts"
import { program } from "../core/program/contract.ts"
import { session } from "../core/program/contracts/session.ts"
import { Place } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { sha256 } from "../core/schema/hash.ts"
import { Sha256 } from "../core/schema/ids.ts"
import type { SessionRow } from "../core/schema/tables/session.ts"
import { Files } from "../core/services/platform.ts"
import { shownLog } from "../core/tree/tail.ts"
import { layer } from "../platform/files.ts"
import { openStore, storeOf } from "./setup/copies.ts"

/** The normal store can migrate and write. Even a read-only connection creates side files on a closed WAL database. */
const sessionOf = Effect.fnUntraced(function*(path: string, target: string) {
  const files = yield* Files
  const wal = yield* files.info(`${path}-wal`)
  if (wal !== undefined && !(yield* files.info(`${path}-shm`))) {
    return yield* new Unavailable({ needs: path, says: "the session database needs recovery before it can be read" })
  }
  const db = yield* openStore(wal === undefined ? `${pathToFileURL(path).href}?immutable=1` : path, true)
  // Each new conversation inserts a row. Resuming it only updates that row.
  return yield* Effect.try({
    try: () => db.prepare(`select id, address, dsh_session, brief_sha256 from session
      where id = ? or address = ? or dsh_session = ? order by id = ? desc, rowid desc limit 1`)
      .get(target, target, target, target) as Pick<SessionRow, "id" | "address" | "dsh_session" | "brief_sha256"> | undefined,
    catch: (error) => new Unavailable({ needs: path, says: String(error) })
  })
}, Effect.scoped)

/** The exporter omits system instructions and non-human input. Only in this copy, show what mstack gave the role. */
const markdown = (lines: ReadonlyArray<string>, last: number | undefined, saved: string | undefined) => {
  const turns: Array<{ number: number; events: Array<SessionEvent>; tokens?: number }> = []
  let brief = saved
  for (const [index, line] of lines.entries()) {
    if (!line) continue
    // A crash may leave the last JSON line unfinished.
    let event: SessionEvent
    try {
      event = JSON.parse(line)
    } catch (error) {
      if (index === lines.length - 1) break
      throw error
    }
    if (event.type === "system/message" && brief === undefined) {
      const { source, content } = event.data.message
      const section = source.sections?.find((one) => one.name === "mstack:brief")
      const block = section?.state === "active" ? content[section.contentIndex] : undefined
      if (block?.type === "text") brief = block.text
    }
    if (event.type === "turn/start") {
      if (turns.length === last) turns.shift()
      turns.push({ number: event.data.turn, events: [] })
    }
    const turn = turns.at(-1)
    if (turn === undefined) continue
    if (event.type === "assistant/message" && event.surfaceOp === "append" && event.data.usage !== undefined) {
      const u = event.data.usage
      turn.tokens = (turn.tokens ?? 0) + (u.totalTokens ?? u.inputTokens + u.outputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0))
    }
    if (event.type === "user/message" && event.data.source.kind === "mstack") {
      turn.events.push({ ...event, data: { ...event.data, source: { kind: "user" } } })
    } else turn.events.push(event)
  }
  const sections = turns.map(({ number, events, tokens }) => {
    const body = formatSessionMarkdown(events).replace(/^#[^\n]*\n+/, "").trimEnd()
    return `## Turn ${number}\n\n${body}${tokens === undefined ? "" : `\n\n${tokens} tokens`}`
  })
  return [`## Brief\n\n${brief ?? "(no brief recorded)"}`, ...sections].join("\n\n")
}

export default program(session, {
  show: {
    run: Effect.fnUntraced(function*({ target, last }) {
      const project = yield* (yield* Place).project
      if (project.host !== null) return yield* new Unavailable({ needs: project.name, says: "only local sessions can be shown" })
      const path = storeOf(project.path)
      const row = yield* sessionOf(path, target)
      if (!row) return yield* new Unavailable({ needs: target, says: "no session was found" })
      const folder = row.dsh_session === null ? undefined : (yield* logsOf).get(row.dsh_session)
      const lines = folder === undefined ? [] : yield* logLines(folder)
      if (!lines.length) return yield* new Unavailable({ needs: row.id, says: "there is no session log" })
      const saved = Schema.is(Sha256)(row.brief_sha256)
        ? yield* (yield* Files).readIfThere(join(dirname(path), "texts", row.brief_sha256))
        : undefined
      const brief = saved !== undefined && sha256(saved) === row.brief_sha256 ? saved : undefined
      return yield* Effect.try({
        try: () => shownLog(stripVTControlCharacters(`# ${row.address} · ${row.id}\n\n${markdown(lines, last, brief)}`)),
        catch: () => new Unavailable({ needs: row.id, says: "the session log could not be read" })
      })
    })
  }
}, layer)
