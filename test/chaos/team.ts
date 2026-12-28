import { call, say } from "../support/model-server/index.ts"
import type { Entry, ModelRequest, ScriptedSession, Step } from "../support/model-server/index.ts"
import type { Chance } from "./chance.ts"
import { infrastructureState } from "../support/world.ts"
import { query, readRecords, recordNow } from "./now.ts"
import type { RecordsNow } from "./now.ts"

// What the scripted model does with all the changes. Everybody may be killed at any moment, so nobody trusts what they
// remember: each answer comes from what the project has now, and from what its tools said since its last message.

/** One change that the owner asks for: a file that is not there. */
export interface Wanted {
  readonly item: string
  readonly change: string
  readonly file: string
  /** Half of them open by themselves, and the CTO opens the other half. */
  readonly opens: "cto" | "itself"
}

export const wantedOf = (count: number): ReadonlyArray<Wanted> =>
  Array.from({ length: count }, (_, at) => {
    const number = String(at + 1).padStart(3, "0")
    return { item: `ALL-${number}`, change: `all-${number}`, file: `pedidos/${number}.txt`, opens: at % 2 === 0 ? "itself" : "cto" }
  })

/** An item that nobody asked for and nobody does: with it the milestone is not over between two requests. */
const last = "ALL-900"

const isRefused = (text: string) => /^(refused|error|the tool call was interrupted|unavailable|misused)/i.test(text)

/** The calls since the last message, with what each one gave. */
const callsSince = (conversation: ReadonlyArray<Entry>, from = conversation.findLastIndex(({ kind }) => kind === "user")) =>
  conversation.slice(from + 1).flatMap(({ id, kind, text, tool }) => {
    const result = conversation.find((one) => one.kind === "result" && one.id === id)?.text
    return kind === "call" ? [{ tool: tool!, text, result, isDone: result !== undefined && !isRefused(result) }] : []
  })

const itemRecord = ({ file, item, opens }: Wanted, request: string) => `---
format: "2.0"
rev: 1
id: ${item}
line: all
milestone: m1
priority: 100
state: open
request: ${request}
after: []
blocked_by: null
serves: "${file} está en el producto."
opens: ${opens}
kind: fix
goal: "${file} is in the product, and says ok."
left_out: "Everything else."
proof: "cat ${file} says ok, and today it is not there."
touches: [${file}]
---
# Falta ${file}
`

const lastRecord = (state: "proposed" | "dropped", rev: number) => `---
format: "2.0"
rev: ${rev}
id: ${last}
line: all
milestone: m1
priority: 900
state: ${state}
request: ${state === "dropped" ? "upkeep" : "null"}
after: []
blocked_by: null
serves: "La meta."
opens: cto
---
# Lo que falte al final
`

const milestonesDone = (text: string) =>
  text.replace(/state: open/, "state: done").replace(/evidence: null/, "evidence: [cat says ok in the base for each file]").replace(/lesson: null/, "lesson: none")

export const mostDirections = 2

/** What the line CTO does badly, by the seed: the limits of mstack have to hold it. */
export interface Habits {
  /** It directs these once after a pass while the change is still open. */
  readonly needless: ReadonlySet<string>
  /** It takes a message of these that comes again for a new one, and directs again. */
  readonly twice: ReadonlySet<string>
}
export const habitsOf = (wanted: ReadonlyArray<Wanted>, chance: Chance): Habits => {
  const some = (part: number) => new Set(wanted.filter(() => chance.between(0, 1) < part).map(({ change }) => change))
  return { needless: some(1 / 3), twice: some(1 / 2) }
}

/** The last submission of each change that is open, with what was said of it. */
const lastOnes = (project: string) =>
  query(project, `select s.change,
      exists (select 1 from review r where r.subject_kind = 'change' and r.subject = s.change and r.submission = s.number and r.state = 'passed') as passed,
      exists (select 1 from approval a where a.change = s.change and a."commit" = s."commit") as approved,
      exists (select 1 from direction d where d.change = s.change and d.submission = s.number and d."to" = 'writer') as directed,
      s.conflict is not null
        or exists (select 1 from batch_member b where b.change = s.change and b.submission = s.number and b.result in ('conflict', 'failed'))
        or coalesce((select k.state = 'failed' from check_result k where k.tree_key = s.full_key and k.suite = 'full' order by k.attempt desc limit 1), 0) as back
    from submission s join change c on c.name = s.change and c.state = 'open'
    where s.number = (select max(number) from submission where change = s.change)`)

const directs = (project: string, change: string, why: string) => {
  const before = query(project, `select count(*) as n from direction where change = ? and "to" = 'writer'`, change)[0]!["n"] as number
  return call("direct", { change, text: `${why} This is the direction number ${before + 1}` })
}

/** The changes of the messages that came again in this turn, with the id of each message. */
export const cameAgain = (conversation: ReadonlyArray<Entry>) => {
  const heard = conversation.slice(conversation.findLastIndex(({ kind }) => kind === "assistant") + 1).filter(({ kind, text }) => kind === "user" && /was cut/.test(text))
  return heard.flatMap(({ text }) => [...text.matchAll(/duty\.escalated (?:from \S+, )?about ([a-z0-9-]+), id ([0-9a-f-]{36})/g)].map(([, change, id]) => ({ change: change!, id: id! })))
}

/** What the general CTO would do now, in order. */
const owedByGeneral = function*(wanted: ReadonlyArray<Wanted>, { items, milestones, requests }: RecordsNow): Generator<Step & { readonly _tag: "Answer" }> {
  if (!items.has(last)) yield call("record_put", { kind: "backlog", id: last, rev: 0, record: lastRecord("proposed", 1) })
  for (const [id, { state, text }] of requests) {
    if (state !== "confirmed" && state !== "taken") continue
    const its = wanted.filter(({ file }) => text.includes(file))
    for (const one of its) if (!items.has(one.item)) yield call("record_put", { kind: "backlog", id: one.item, rev: 0, record: itemRecord(one, id) })
    if (state === "confirmed" && its.every(({ item }) => items.has(item))) yield call("request_take", { id, items: its.map(({ item }) => item) })
    if (state === "taken" && its.every(({ item }) => items.get(item)?.state === "done")) {
      yield call("request_done", { id, evidence: its.map(({ file }) => `cat ${file} says ok in the base`) })
    }
  }

  if ([...requests.values()].length > 0 && wanted.every(({ item }) => items.get(item)?.state === "done")) {
    const its = items.get(last)
    if (its?.state === "proposed") yield call("record_put", { kind: "backlog", id: last, rev: its.rev, record: lastRecord("dropped", its.rev + 1) })
    if (its?.state === "dropped" && milestones.milestones[0]?.state === "open") {
      yield call("record_put", { kind: "milestones", rev: milestones.rev, record: milestonesDone(milestones.text) })
    }
  }
}

/** The line CTO can wake for an opening or a duty that passed up. */
const owedByLine = function*(project: string, wanted: ReadonlyArray<Wanted>, habits: Habits, { items, requests }: RecordsNow, conversation: ReadonlyArray<Entry>): Generator<Step & { readonly _tag: "Answer" }> {
  const changes = new Map(query(project, "select * from change").map((row) => [row["name"] as string, row]))
  const isOpen = (change: string) => changes.get(change)?.["state"] === "open"

  for (const { change, item, opens } of wanted) {
    const record = items.get(item)
    if (opens !== "cto" || record?.state !== "open" || record.request === null || changes.has(change)) continue
    const state = requests.get(record.request)?.state
    if (state === "confirmed" || state === "taken") yield call("open", { name: change, item, kind: "fix" })
  }
  const ones = new Map(lastOnes(project).map((row) => [row["change"] as string, row]))
  const passed = (change: string) => {
    const its = ones.get(change)
    return its !== undefined && its["passed"] === 1 && its["directed"] === 0 && its["back"] === 0
  }
  const wasDirected = (change: string) => query(project, "select change from direction where change = ?", change).length > 0

  for (const { change, id } of cameAgain(conversation)) {
    const text = `It came again, so it is said again: ${id}`
    const isSaid = callsSince(conversation, -1).some((one) => one.tool === "direct" && one.text.includes(id))
    if (habits.twice.has(change) && isOpen(change) && !isSaid) yield call("direct", { change, text })
  }
  for (const change of ones.keys()) {
    if (passed(change) && habits.needless.has(change) && !wasDirected(change)) yield directs(project, change, "Look at it once more, to be sure.")
  }

  // By what is there now: a message comes again after a cut. One that passed is not given back to its writer,
  // and one that the queue or the full checks gave back after its review is
  const upHere = query(project, "select distinct duty from duty_state where passed_to = 'line-cto/all' and (duty like 'write:%' or duty like 'review:%')").map(({ duty }) => duty.split(":")[1] as string)
  for (const change of upHere) {
    const its = ones.get(change)
    const isInQueue = its !== undefined && its["approved"] === 1 && its["back"] === 0 && its["directed"] === 0
    if (isOpen(change) && !passed(change) && !isInQueue) yield directs(project, change, "Go on with it.")
  }
}

/** The first one that was not just refused, nor just done with nothing to see for it. */
const firstNew = (owed: Iterable<Step & { readonly _tag: "Answer" }>, conversation: ReadonlyArray<Entry>, otherwise: string): Step => {
  const since = callsSince(conversation)
  for (const step of owed) {
    const { args, tool } = step.calls![0]!
    const same = since.filter((one) => one.tool === tool && sameArgs(one.text, args))
    if (same.filter(({ isDone }) => !isDone).length < 2 && same.filter(({ isDone }) => isDone).length < 2) return step
  }
  return say(otherwise)
}
const sameArgs = (text: string, args: unknown) => {
  try {
    return JSON.stringify(JSON.parse(text)) === JSON.stringify(args)
  } catch {
    return false
  }
}

const changeOf = ({ system }: ModelRequest) => /- Name: `([a-z0-9-]+)`/.exec(system)?.[1] ?? ""

/** Its commands may run twice, and leave one commit. */
const writer = (project: string, wanted: ReadonlyArray<Wanted>, request: ModelRequest): Step => {
  const change = changeOf(request)
  const { file } = wanted.find((one) => one.change === change)!
  const [row] = query(project, "select state from change where name = ?", change)
  if (row?.["state"] !== "open") return say("It is in the base.")
  const since = callsSince(request.conversation)
  const [last] = query(project, `select s."commit", r.state, (select count(*) from direction d where d.change = s.change and d."to" = 'writer' and d.at > s.at) as asked from submission s left join review r on r.subject = s.change and r.submission = s.number
    where s.change = ? order by s.number desc limit 1`, change)
  if (last !== undefined && last["state"] !== "failed" && last["asked"] === 0) return say("It is handed over.")
  // Its CTO asked for more, and there is nothing more: a commit that says that it looked
  const again = last === undefined ? "" : ` && { test "$(git rev-parse HEAD)" != ${last["commit"]} || git commit -q --allow-empty -m "Look at ${file} again"; }`
  const write = call("bash", { command: `mkdir -p pedidos && echo ok > ${file} && git add ${file} && { git diff --cached --quiet || git commit -qm "Add ${file}"; }${again} && git status --short && git log -1 --format=%s` })
  const submit = call("submit", { text: `Added ${file}` })
  if (!since.some(({ isDone, tool }) => tool === "bash" && isDone)) return firstNew([write], request.conversation, "The shell does not answer.")
  return firstNew([submit], request.conversation, "It could not be handed over.")
}

const rows = ["use-it", "attack-proof", "scope", "harm", "tests-hold", "red-first"]

const reviewer = (project: string, wanted: ReadonlyArray<Wanted>, request: ModelRequest): Step => {
  const change = changeOf(request)
  const { file } = wanted.find((one) => one.change === change)!
  const its = query(project, "select state from review where subject = ? and state = 'running'", change)
  if (its.length === 0) return say("My verdict is given.")
  const looked = callsSince(request.conversation, -1).filter(({ isDone, tool }) => tool === "bash" && isDone).at(-1)
  if (looked === undefined) return firstNew([call("bash", { command: `ls base/${file} 2>&1; cat branch/${file}` })], request.conversation, "The shell does not answer.")
  // It says what it saw: a change with nothing in it does not pass
  if (!/^ok$/m.test(looked.result!)) return say(`The change does not have ${file}: ${looked.result}`)
  return firstNew([call("review", { verdict: "pass", answers: rows.map((row) => ({ row, ran: `cat ${file}`, base: "there is no file", branch: "ok" })) })], request.conversation, "It could not be said.")
}

/** It writes what it knows on its first wake, and an answer to each event that nobody answered. */
const infrastructure = (project: string, conversation: ReadonlyArray<Entry>): Step => {
  const text = recordNow(project, "infrastructure/state.md")
  const events = query(project, "select id from infra_event where answered_at is null").map(({ id }) => id as string)
  if (text !== undefined && events.length === 0) return say("There is nothing else.")
  const rev = text === undefined ? 0 : Number(/^rev: (\d+)$/m.exec(text)![1])
  const record = infrastructureState({ rev: rev + 1, answered: events.map((event) => ({ event, did: "Looked at it, and nothing has to change" })) })
  return firstNew([call("record_put", { kind: "infrastructure-state", rev, record })], conversation, "It could not be written.")
}

export interface Listener {
  /** Each refusal, once. */
  readonly refused: (who: string, text: string) => void
  /** The body of one message of mstack that is more than once in what a model was given. */
  readonly repeated: (who: string, id: string) => void
  /** Each answer, for whoever looks for why something did not go on. */
  readonly answered: (who: string, text: string) => void
}

/** The first line of each message, with its body after it. */
const bodies = /^\S+ from \S+?(?:, about \S+)?, id ([0-9a-f-]{36})[:.]/gm

/** The messages whose body is more than once in a conversation. */
export const repeatedIn = (conversation: ReadonlyArray<Entry>) => {
  const ids = conversation.flatMap(({ kind, text }) => kind === "user" ? [...text.matchAll(bodies)].map(([, id]) => id!) : [])
  return new Set(ids.filter((id, at) => ids.indexOf(id) !== at))
}

const listen = ({ answered, refused, repeated }: Listener) => {
  const known = new Set<string>()
  return (one: ScriptedSession): ScriptedSession => ({
    ...one,
    turns: (request) => {
      const who = `${one.name} ${changeOf(request)}`.trim()
      const calls = callsSince(request.conversation, -1)
      for (const { result, text, tool } of calls) {
        const says = `${tool} ${text}: ${result}`
        if (result === undefined || !isRefused(result) || known.has(says)) continue
        known.add(says)
        refused(who, says)
      }
      for (const id of repeatedIn(request.conversation)) {
        if (known.has(`${who} ${id}`)) continue
        known.add(`${who} ${id}`)
        repeated(who, id)
      }
      const heard = request.conversation.at(-1)
      try {
        const step = typeof one.turns === "function" ? one.turns(request) : say("It has no script.")
        answered(who, `${heard?.kind} ${JSON.stringify(heard?.text.slice(0, 300))} -> ${JSON.stringify(step).slice(0, 300)}`)
        return step
      } catch (error) {
        answered(who, `its script failed: ${error instanceof Error ? error.stack : String(error)}`)
        throw error
      }
    }
  })
}

export const teamOf = (project: () => string, wanted: ReadonlyArray<Wanted>, habits: Habits, listener: Listener): ReadonlyArray<ScriptedSession> => ([
  {
    name: "general-cto",
    match: ({ system }) => system.startsWith("You are the general CTO of Facturas."),
    turns: ({ conversation }) => firstNew(owedByGeneral(wanted, readRecords(project())), conversation, "There is nothing else.")
  },
  {
    name: "line-cto/all",
    match: ({ system }) => system.startsWith("You are the CTO of a line of Facturas."),
    turns: ({ conversation }) => firstNew(owedByLine(project(), wanted, habits, readRecords(project()), conversation), conversation, "There is nothing else.")
  },
  { name: "infrastructure-cto", match: ({ system }) => system.startsWith("You are the infrastructure CTO of Facturas"), turns: ({ conversation }) => infrastructure(project(), conversation) },
  { name: "writer", match: ({ system }) => system.startsWith("You are the writer of one change of Facturas."), turns: (request) => writer(project(), wanted, request) },
  { name: "reviewer", match: ({ system }) => system.startsWith("You review one change of Facturas."), turns: (request) => reviewer(project(), wanted, request) }
] satisfies ReadonlyArray<ScriptedSession>).map(listen(listener))
