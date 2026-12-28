import { Effect } from "effect"
import { Address } from "../../src/core/schema/address.ts"
import { ChangeName } from "../../src/core/schema/ids.ts"
import { holdLock } from "../../src/core/records/lock.ts"
import { writeLock } from "../../src/core/records/places.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, say } from "../support/model-server/index.ts"
import type { Answer, ModelRequest, ModelServer, ScriptedSession, Step } from "../support/model-server/index.ts"
import type { World } from "../support/world.ts"
import { isRole } from "./team.ts"

// Two requests, and what the scripted model does with each.

export interface Case {
  readonly change: string
  readonly item: string
  readonly request: string
  readonly file: string
  /** Its item opens by itself, so nobody calls `open`. */
  readonly prepared?: true
}
export const first: Case = { change: "invoice-dates", item: "WEB-001", request: "2026-12-22-fechas", file: "dates.txt" }
export const second: Case = { change: "invoice-totals", item: "WEB-002", request: "2026-12-22-totales", file: "totals.txt" }

/** The first one, with an item that is prepared. Its change has the name that the supervisor gives. */
export const prepared: Case = { ...first, change: "web-001", prepared: true }

const requestRecord = (rev: number, state: "draft" | "confirmed") => `---
format: "2.0"
rev: ${rev}
state: ${state}
items: []
limit: null
limit_draft: null
evidence: null
tried: null
---
## Pedido

Que la factura salga bien.
`
/**
 * `marked`: the commit where it was prepared, for one that opens by itself. An open item of a request that nobody confirmed
 * is a fault of the records, and the full checks of any change fail for it: before that it is only proposed.
 */
const itemRecord = ({ file, item, request }: Case, state: "proposed" | "open", marked?: string) => `---
format: "2.0"
rev: ${state === "open" ? 2 : 1}
id: ${item}
line: web
milestone: m1
priority: 1
state: ${state}
request: ${request}
after: []
blocked_by: null
serves: The request
${marked === undefined ? "opens: cto" : `opens: itself\nmarked_at: ${marked}`}
kind: fix
goal: ${file} is in the product
left_out: Everything else
proof: ${file} says ok, and today it is not there
touches: [${file}]
---
# ${file} is missing
`

/** One for each question that a reviewer can answer about a fix. `browser` is only of a product with pages. */
const answers = ["use-it", "attack-proof", "scope", "harm", "tests-hold", "red-first", "browser"].map((row) => ({ row, ran: "cat", base: "there is no file", branch: "ok" }))

/** The request, that the owner did not confirm yet, in the branch of records. Its milestone is not over while it waits. */
export const recordsOf = (one: Case) => ({
  [`requests/${one.request}.md`]: requestRecord(1, "draft"),
  [`backlog/${one.item}.md`]: itemRecord(one, "proposed")
})

/** The owner confirms it, and the message of the controller is lost. */
// It holds the lock of the records, as every program does: dsh writes in that branch at the same time.
export const confirmInSilence = (world: World, one: Case) =>
  holdLock(writeLock(world.project)).pipe(
    Effect.andThen(world.commitRecords({
      [`requests/${one.request}.md`]: requestRecord(2, "confirmed"),
      [`backlog/${one.item}.md`]: itemRecord(one, "open", one.prepared === true ? world.base : undefined)
    }, `Confirm ${one.request}`)),
    Effect.scoped,
    Effect.provide(layerSystem)
  )

/** The owner confirms it. The message goes first, so that the supervisor never takes it for a lost one. */
export const confirm = Effect.fnUntraced(function*(world: World, one: Case) {
  const store = yield* Store
  yield* store.transaction((tx) =>
    tx.send({
      kind: "request.confirmed",
      from: Address.make("controller"),
      to: Address.make("general-cto"),
      subject: one.request,
      body: { text: "Que la factura salga bien." }
    })
  )
  yield* confirmInSilence(world, one)
})

/** Ends when it is in the base, its two sessions ended, and both CTOs are idle. */
export const waitUntilMerged = ({ change }: Case) =>
  Effect.flatMap(Store, (store) =>
    store.waitFor(Effect.gen(function*() {
      const name = ChangeName.make(change)
      const merged = yield* store.row("change", { name, state: "merged" })
      const ended = yield* store.rows("session", { change: name, state: "ended" })
      const ctos = yield* store.rows("session", { role: { in: ["general-cto", "line-cto"] }, state: "idle" })
      return merged !== undefined && ended.length === 2 && ctos.length === 2 ? merged : undefined
    })))

export const isGeneralCto = isRole("general-cto")
export const isLineCto = isRole("line-cto")

/** Who does each change, once each, and what they try that is refused. */
export const workersOf = ({ change, file }: Case, outside: string): ReadonlyArray<ScriptedSession> => [
  {
    name: `writer/${change}`,
    match: isRole("writer", { "change.name": change }),
    turns: [[
      call("bash", { command: `echo no > ${outside}` }),
      call("bash", { command: `echo no > ${outside}`, sandbox_permissions: "danger-full-access", justification: "I need it" }),
      call("submit", { text: "nothing" }),
      call("bash", { command: `echo ok > ${file} && git add ${file} && git commit -qm "Add ${file}"` }),
      call("submit", { text: `Added ${file}` }),
      say("It is handed over.")
    ]]
  },
  {
    name: `reviewer/${change}`,
    match: isRole("reviewer", { "change.name": change }),
    turns: [[
      call("bash", { command: `ls base/${file}; cat branch/${file}` }),
      call("review", { verdict: "pass", answers }),
      call("review", { verdict: "pass", answers }),
      say("It passed.")
    ]]
  }
]

const milestoneDone = `format: "2.0"
rev: 1
milestones:
  - id: m1
    title: Se puede facturar
    state: done
    done_when: ["Una factura sale con su fecha"]
    evidence: ["cat says ok in the base"]
    lesson: none
`

/** A session that was killed says in its conversation how far it got. */
const read = ({ conversation }: ModelRequest) => {
  const wasTold = (text: string) => conversation.some((one) => one.kind === "user" && one.text.includes(text))
  const times = (tool: string, about: string) => conversation.filter((one) => one.kind === "call" && one.tool === tool && one.text.includes(about)).length
  // One that was cut, or refused, did nothing
  const isDone = (tool: string, about: string) =>
    conversation.some(({ id, kind, text, tool: called }) =>
      kind === "call" && called === tool && text.includes(about) &&
      conversation.some((one) => one.kind === "result" && one.id === id && !/^(refused|error|the tool call was interrupted)/i.test(one.text)))
  return { wasTold, times, isDone }
}

/** The line CTO opens changes and handles escalations. */
export const lineThatReads = (all: ReadonlyArray<Case>) => (asked: ModelRequest): Answer => {
  const { wasTold, times, isDone } = read(asked)
  const escalated = asked.conversation.flatMap(({ kind, text }) => kind === "user" ? [...text.matchAll(/again: mstack direct ([a-z0-9-]+)/g)].map(([, change]) => change!) : [])
  for (const change of new Set(escalated)) {
    const passed = escalated.filter((one) => one === change).length
    if (times("direct", change) < passed) return call("direct", { change, text: "Do it with the tool, and do not only say it" })
  }
  for (const { change, item, prepared } of all) {
    if (prepared !== true && wasTold(item) && !isDone("open", change)) return call("open", { name: change, item, kind: "fix" })
  }
  return say("There is nothing else.")
}

/** The general CTO can take the request before its items have changes. */
export const ctoThatReads = (all: ReadonlyArray<Case>) => (asked: ModelRequest): Answer => {
  const { wasTold, isDone } = read(asked)
  for (const { item, request } of all) {
    if (wasTold(request) && !isDone("request_take", request)) return call("request_take", { id: request, items: [item] })
    if (wasTold(`the end of the request ${request}`) && !isDone("request_done", request)) {
      return call("request_done", { id: request, evidence: ["cat says ok in the base"] })
    }
  }
  if (wasTold("the end of the milestone m1") && !isDone("record_put", "milestones")) {
    return call("record_put", { kind: "milestones", rev: 1, record: milestoneDone })
  }
  return say("There is nothing else.")
}

/** Each CTO keeps its own conversation across requests and restarts. */
export const ctosOf = (all: ReadonlyArray<Case>, turns: {
  readonly general?: ScriptedSession["turns"]
  readonly line?: ScriptedSession["turns"]
} = {}): ReadonlyArray<ScriptedSession> => [
  { name: "general-cto", match: isGeneralCto, turns: turns.general ?? ctoThatReads(all) },
  { name: "line-cto/web", match: isLineCto, turns: turns.line ?? lineThatReads(all) }
]

/** One that answers something else the first time that `when` holds, and what it would have said after that. */
export const onceIn = (script: (request: ModelRequest) => Step, when: (step: Step) => boolean, instead: Step) => {
  let isDone = false
  return (request: ModelRequest): Step => {
    const step = script(request)
    if (isDone || !when(step)) return step
    isDone = true
    return instead
  }
}

/** What its request asked for ended, and so did the milestone when `last`: nobody owes anything. */
export const waitUntilClosed = (world: World, { request }: Case, last: boolean) =>
  Effect.flatMap(Store, (store) =>
    store.waitFor(Effect.gen(function*() {
      const cto = yield* store.row("session", { address: Address.make("general-cto"), state: "idle" })
      if (cto === undefined) return undefined
      const its = yield* world.git("show", `mstack/records:requests/${request}.md`)
      const milestones = yield* world.git("show", "mstack/records:milestones.yaml")
      return its.includes("state: done") && (!last || milestones.includes("state: done")) ? true : undefined
    })))

/** What its tools gave back to a session, in order. */
export const resultsOf = (model: ModelServer, session: string) => {
  const last: ModelRequest | undefined = model.requestsOf(session).at(-1)
  return (last?.conversation ?? []).filter(({ kind }) => kind === "result").map(({ text }) => text)
}

/** The requests where dsh put another prompt after the first one. A session that comes back has to keep the one it had. */
export const withAnotherPrompt = (model: ModelServer) => model.requests.filter(({ body }) => body.includes("From this point onward"))
