import { Effect, Result } from "effect"
import { randomUUID } from "node:crypto"
import { holdOf } from "../duties/items/hold-of.ts"
import { Place } from "../program/place.ts"
import { openSheet, openSheetOf } from "../product/route.ts"
import { anyKind, idAt } from "../records/kinds.ts"
import { recordsRef } from "../records/places.ts"
import { readRecord } from "../schema/records/index.ts"
import { activeMilestone } from "../schema/records/milestones.ts"
import { Git } from "../services/platform.ts"
import type { ValueOf } from "../services/records.ts"

// What the records said at each moment. The store keeps no event of an item that was written, blocked or left for later,
// and the branch of the records has each one of those writes with its hour.

const kinds = ["backlog", "decision", "request", "milestones", "product-ask"] as const
type Kind = (typeof kinds)[number]
type Said = { readonly [K in Kind]: Map<string, ValueOf<K>["header"]> }

export interface ReadyItem {
  readonly id: string
  readonly request: string | null
}

/** What could start while the records said the same. */
export interface Moment {
  readonly from: number
  readonly to: number
  /** Whether one has a change already is in the store, and not here. */
  readonly ready: ReadonlyArray<ReadyItem>
  /** The requests whose next step is of the general CTO: nobody took it, or nothing of its items is left. */
  readonly requests: ReadonlyArray<string>
  /** Whether a question, or the sheet of the product, waited for the owner. */
  readonly asked: boolean
}

interface Write {
  readonly at: number
  readonly files: ReadonlyArray<{ readonly path: string; readonly blob: string }>
}

/** What git writes as the blob of a file that was taken away. */
const noBlob = /^0+$/

/** The writes of the branch, the oldest first. */
const writesOf = Effect.fnUntraced(function*(project: string) {
  const git = yield* Git
  if ((yield* git.resolve(project, recordsRef)) === undefined) return []
  const answer = yield* git.run(project, [
    "log",
    "--first-parent",
    "-m",
    "--root",
    "--reverse",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    "-z",
    "--format=%x01%ct",
    recordsRef
  ])
  let last = 0
  return answer.split("\x01").slice(1).map((commit): Write => {
    const [seconds, ...parts] = commit.split("\0").map((part) => part.trim())
    // The hour of a computer may go back, and what was written after was still after
    last = Math.max(last, Number(seconds) * 1000)
    const files = parts.flatMap((part, at) => (part.startsWith(":") ? [{ path: parts[at + 1]!, blob: part.split(" ")[3]! }] : []))
    return { at: last, files: files.filter(({ path }) => kinds.some((kind) => idAt(kind, path) !== undefined)) }
  })
})

/** How many texts are asked for at once: an answer of git has a limit. */
const atOnce = 1000

const textsOf = Effect.fnUntraced(function*(project: string, blobs: ReadonlyArray<string>) {
  const git = yield* Git
  const texts = new Map<string, string>()
  for (let at = 0; at < blobs.length; at += atOnce) {
    // Each header has a word that no record can have, so a text is found whatever it says
    const mark = randomUUID()
    const answer = yield* git.run(project, ["cat-file", `--batch=${mark} %(objectname)`], {
      stdin: blobs.slice(at, at + atOnce).map((blob) => `${blob}\n`).join("")
    })
    for (const part of answer.split(`${mark} `).slice(1)) {
      const end = part.indexOf("\n")
      texts.set(part.slice(0, end), part.slice(end + 1, -1))
    }
  }
  return texts
})

const over: ReadonlySet<string> = new Set(["done", "dropped"])

const momentOf = ({ backlog, decision, milestones, "product-ask": asks, request }: Said): Omit<Moment, "from" | "to"> => {
  const asked = [...decision].filter(([, { state }]) => state === "asked")
  const sheets = [...asks].map(([id, header]) => ({ id, value: { header } }))
  const active = activeMilestone(milestones.get(""), [...backlog.values()], [...asks.values()])?.id
  const around = {
    active,
    stateOf: (id: string) => backlog.get(id)?.state,
    requestState: (id: string) => request.get(id)?.state,
    questions: asked.map(([id, { blocks }]) => ({ id, blocks })),
  }
  const ready = [...backlog].filter(([, item]) => holdOf(item, around) === undefined)
  const requests = [...request].filter(([id, { items, state }]) =>
    // One that is in a sheet waits for the product role or for the owner
    openSheetOf(id, sheets) === undefined && (state === "confirmed" || (state === "taken" && items.every((item) => over.has(backlog.get(item)?.state ?? "")))))
  return { ready: ready.map(([id, one]) => ({ id, request: one.request })), requests: requests.map(([id]) => id), asked: asked.length > 0 || openSheet(sheets)?.value.header.state === "answered" }
}

/** From the first write of the records until now. */
export const momentsOf = Effect.fnUntraced(function*(now: number) {
  const project = (yield* (yield* Place).project).path
  const writes = yield* writesOf(project)
  // Git answers without the mark for one that is not there, and that line would be the end of the text before it
  const blobs = writes.flatMap(({ files }) => files.map(({ blob }) => blob)).filter((blob) => !noBlob.test(blob))
  const texts = yield* textsOf(project, [...new Set(blobs)])
  const said: Said = {
    backlog: new Map(),
    decision: new Map(),
    request: new Map(),
    milestones: new Map(),
    "product-ask": new Map(),
  }

  const take = <K extends Kind>(kind: K, id: string, text: string | undefined) => {
    const read = text === undefined ? undefined : readRecord(anyKind(kind), text)
    // One that is not valid is left out, as in every list of the records
    if (read === undefined || Result.isFailure(read)) said[kind].delete(id)
    else said[kind].set(id, read.success.header as ValueOf<K>["header"])
  }
  return writes.flatMap(({ at, files }, index): ReadonlyArray<Moment> => {
    for (const { blob, path } of files) {
      for (const kind of kinds) {
        const id = idAt(kind, path)
        if (id !== undefined) take(kind, id, texts.get(blob))
      }
    }
    const to = Math.min(writes[index + 1]?.at ?? now, now)
    return to > at ? [{ from: at, to, ...momentOf(said) }] : []
  })
})
