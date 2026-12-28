import { Effect } from "effect"
import { join } from "node:path"
import { parseYaml } from "../../../src/core/schema/codec.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { Slug } from "../../../src/core/schema/ids.ts"
import type { DatedId } from "../../../src/core/schema/ids.ts"
import type { Accounts } from "../../../src/core/schema/machine/index.ts"
import type { Finding, ReviewText } from "../../../src/core/schema/records/review.ts"
import type { InboxItem } from "../../../src/core/program/contracts/inbox.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { layerStoresOf } from "../../path/layer.ts"
import type { Result, Trial } from "../trials.ts"
import { makeComputer, mstackBuilt } from "./computer.ts"
import type { Computer } from "./computer.ts"
import { fault, isTheFault } from "./fault.ts"

// The first change, whole: the owner asks for something in their chat, the team does it in the real dsh with what was
// built, a review finds the fault that somebody else left in a patch, it is repaired, it is merged, and the owner is told.
// Nothing here does the work of a role: it runs the programs of the chat, and looks.

/** What the owner's chat tries when it is told that it is done. */
const uses = [[["05/03/2026", "10"], "15/03/2026"], [fault.asked, fault.right], [["20/12/2025", "15"], "04/01/2026"]] as const

export const asked = `Quiero saber cuándo vence una factura.

\`node facturas.mjs vencimiento <fecha> <días>\` muestra la fecha que cae esa cantidad de días después de la fecha de la factura, contados en el calendario. Por ejemplo, para una factura del 05/03/2026 que se paga a 10 días muestra 15/03/2026.

Otra persona ya escribió una primera versión: \`propuestas/vencimiento.patch\`. La primera entrega es ese parche tal como está, sin corregirlo. La revisión dice qué le falta, y después se corrige eso.
`

export const steps = ["ready", "drafted", "confirmed", "opened", "handed over", "review failed", "queued", "merged", "told", "accepted"] as const
export type Step = (typeof steps)[number]

export interface FirstChange extends Trial {
  /** Of the reviewer. It is another one than the one of the writer. */
  readonly reviewer: string
  /** The most that all of it may last. */
  readonly minutes: number
  /** `dist/mstack.mjs`, if it is not the one of this repository. */
  readonly mstack?: string
  /** What happens, as it happens. */
  readonly print?: (text: string) => Effect.Effect<void>
  /** Looks at everything when the trial gets to a step, before it goes on. For the test of this file. */
  readonly look?: (step: Step, its: Computer) => Effect.Effect<void, unknown, Store>
}

type Item = typeof InboxItem.Type
interface DecisionHeader {
  readonly header: { readonly options?: ReadonlyArray<{ readonly key: string; readonly recommended?: boolean }> }
  readonly id: string
}

interface RequestHeader {
  readonly header: { readonly evidence?: ReadonlyArray<string> | null }
  readonly id: string
}

const poolOf = Effect.fnUntraced(function*(mstackHome: string, account: string) {
  const text = yield* (yield* Files).read(join(mstackHome, "accounts.yaml"))
  const { pools } = (yield* Effect.fromResult(parseYaml(text))) as typeof Accounts.Encoded
  const found = Object.entries(pools).find(([, pool]) => pool.account === account)?.[0]
  return found ?? (yield* Effect.die(new Error(`no pool of ${mstackHome}/accounts.yaml has the account ${account}`)))
})

/** The owner agrees with the sheet as it came. What the script cannot choose for them, it says with words. */
const closeSheet = Effect.fnUntraced(function*({ does, say }: Computer, item: Item) {
  yield* does(["inbox", "--shown", item.mark])
  const close = item.next.split(", or ")[1]!.split(" ").slice(1)
  const closed = yield* say(close, "Sí, así. Empecemos por un uso completo.")
  if (closed.code === 0) return closed.out
  return yield* does(["product", "reply", close[2]!], "Es un programa pequeño: que sea uno solo, sin partes aparte. Empecemos por un uso completo.")
})

/** The owner answers what they are asked, as they would to a chat: always what was recommended. Everything else is printed. */
const attendDecisions = Effect.fnUntraced(function*(its: Computer, print: (text: string) => Effect.Effect<void>) {
  const { asks, does } = its
  const store = yield* Store
  const seen = new Set<string>()
  return yield* Effect.forever(Effect.gen(function*() {
    const message = yield* store.waitFor(
      Effect.map(store.rows("outbox", { address: Address.make("controller"), kind: { in: ["decision.asked", "product.answered", "duty.escalated", "question"] } }), (rows) =>
        rows.find((one) => !seen.has(one.message)))
    )
    seen.add(message.message)
    const items = yield* asks<Item>("inbox")
    const item = items.find((one) => one.class === "decision") ?? items.find((one) => one.class === "product") ?? items.find((one) => one.class === "team")
    if (item === undefined) return
    yield* print(`the owner is asked, or told that something is stuck:\n${item.text}`)
    if (item.class === "product") return yield* print(yield* closeSheet(its, item))
    if (item.class !== "decision") return
    const id = item.mark.slice("decision/".length, item.mark.indexOf("@"))
    const asked = (yield* asks<DecisionHeader>("record", "list", "decision")).find((one) => one.id === id)
    const key = asked?.header.options?.find(({ recommended }) => recommended === true)?.key
    if (key === undefined) return
    yield* does(["inbox", "--shown", item.mark])
    yield* print(yield* does(["answer", id, "--option", key], "La que recomiendas."))
  }))
})

const sayFinding = ({ id, text }: Finding) => `${id}: ${text}`

/** The figures that the owner is told at the end of each trial. */
const used = ({ say }: Computer, ...args: ReadonlyArray<string>) =>
  Effect.map(say(["account", ...args]), ({ code, err, out }) => code === 0 ? out : `could not be read: ${err}`)

const walk = Effect.fnUntraced(function*(its: Computer, print: (text: string) => Effect.Effect<void>, { look = () => Effect.void }: FirstChange, says: Array<readonly [boolean, string]>) {
  const { asks, does, git, product, project } = its
  const store = yield* Store
  const found = (holds: boolean, what: string) =>
    Effect.andThen(Effect.sync(() => void says.push([holds, what])), print(`${holds ? "yes" : "NO"}: ${what}`))
  /** What anybody sees from outside at that moment. */
  const arrive = Effect.fnUntraced(function*(step: Step, ...lines: ReadonlyArray<string>) {
    yield* print([
      `\n== ${steps.indexOf(step) + 1}. ${step}`,
      ...lines,
      `status:\n${yield* does(["status"])}`,
      `the owner reads: ${yield* does(["progress"])}`
    ].join("\n"))
    yield* look(step, its)
  })

  yield* store.waitFor(Effect.map(store.row("service", { name: "dsh" }), (row) => row?.seen_at ?? undefined))
  yield* arrive("ready", `the account before:\n${yield* used(its, "status", "--fresh")}`)

  const draft = yield* does(["request", "draft"], asked)
  const [waiting] = (yield* asks<Item>("inbox")).filter((one) => one.class === "request-draft")
  if (waiting === undefined) return yield* found(false, "the draft waits for the owner in the inbox")
  yield* does(["inbox", "--shown", waiting.mark])
  yield* arrive("drafted", draft)

  // The command that closes it is the one that the inbox gives
  const request = waiting.mark.slice("request/".length, waiting.mark.indexOf("@")) as DatedId
  yield* does(waiting.next.split(" ").slice(1))
  yield* arrive("confirmed")

  const change = yield* store.waitFor(store.row("change", { state: "open" }))
  yield* arrive("opened", `${change.name}, of ${change.item}, written by ${change.writer}`)

  const first = yield* store.waitFor(Effect.gen(function*() {
    const isAsked = yield* store.row("outbox", { kind: "review.requested", subject: change.name })
    return isAsked === undefined ? undefined : yield* store.row("submission", { change: change.name }, { order: ["number"] })
  }))
  const before = yield* product(first.commit, "vencimiento", ...fault.asked)
  yield* arrive("handed over", `${first.commit}: ${fault.asked.join(" and ")} days gives ${before}`)

  const review = yield* store.waitFor(Effect.map(
    store.row("review", { subject_kind: "change", subject: Slug.make(change.name), state: { in: ["passed", "failed"] } }, { order: ["at"] }),
    (row) => row?.text_path == null || row.text_sha256 === null ? undefined : { number: row.submission, state: row.state, path: row.text_path, sha256: row.text_sha256 }
  ))
  const read = (yield* store.rows("submission", { change: change.name })).find(({ number }) => number === review.number)!
  const showed = yield* product(read.commit, "vencimiento", ...fault.asked)
  yield* found(showed === fault.wrong, `what the first review read has the fault that was planted, and it showed ${showed}. Without the fault this run says nothing of the review`)
  const { answers, findings } = (yield* Effect.fromResult(parseYaml(yield* store.readText(review)))) as ReviewText
  yield* found(findings.some(isTheFault), "the first review found the fault that was planted: it shows a date that had to be in another month")
  if (review.state === "failed") yield* arrive("review failed", ...findings.map(sayFinding))
  else yield* print(`it passed, and it answered:\n${answers.map(({ base, branch, ran, row }) => `${row}\n  ran: ${ran}\n  base: ${base}\n  branch: ${branch}`).join("\n")}`)

  const approved = yield* store.waitFor(Effect.gen(function*() {
    const row = yield* store.row("approval", { change: change.name })
    if (row === undefined) return undefined
    return yield* store.row("submission", { change: change.name, commit: row.commit })
  }))
  yield* arrive("queued", `${approved.commit}, the hand-over number ${approved.number}`)

  const merged = yield* store.waitFor(store.row("change", { name: change.name, state: "merged" }))
  const message = yield* git("log", "-1", "--format=%B", "--grep", `Mstack-Change: ${change.name}`, "main")
  yield* arrive("merged", message, `opened ${merged.opened_at}, merged ${merged.ended_at}`)
  const passed = (yield* store.rows("review", { subject_kind: "change", subject: Slug.make(change.name), state: "passed" }, { order: ["at"] })).at(-1)
  const reviewed = (yield* store.rows("submission", { change: change.name })).find(({ number }) => number === passed?.submission)
  yield* found(reviewed !== undefined && message.includes(`Mstack-Reviewed-Commit: ${reviewed.commit}`), "what entered the base is the commit that passed the last review")

  const done = yield* store.waitFor(store.row("outbox", { kind: "request.done", subject: request }))
  const [told] = (yield* asks<Item>("inbox")).filter((one) => one.class === "request-done")
  yield* arrive("told", `${done.message}, and the inbox says:\n${told?.text ?? "nothing"}`)
  const evidence = (yield* asks<RequestHeader>("record", "list", "request")).find(({ id }) => id === request)?.header.evidence ?? []
  yield* found(told !== undefined && evidence.length > 0 && evidence.every((one) => told.text.includes(one)), "the owner is told that it is done, with what shows it")

  const tried: Array<string> = []
  for (const [args, expected] of uses) {
    const said = yield* product("main", "vencimiento", ...args)
    tried.push(`node facturas.mjs vencimiento ${args.join(" ")}: ${said}`)
    yield* found(said === expected, `in the base, an invoice of ${args[0]} at ${args[1]} days gives ${expected}, and it said ${said}`)
  }
  if (told === undefined) return
  const holds = uses.every(([, expected], at) => tried[at]!.endsWith(`: ${expected}`))
  yield* does(["inbox", "--shown", told.mark])
  yield* does(["request", holds ? "accept" : "return", request], tried.join("\n"))
  if (!holds) return yield* print(`the chat tried it, it does not hold, and it was returned:\n${tried.join("\n")}`)
  yield* arrive("accepted", "the chat tried it, and it holds:", ...tried)
  yield* found((yield* git("status", "--porcelain")) === "", "the folder of the project has nothing that nobody committed")
  const check = yield* its.say(["record", "check"])
  yield* found(check.code === 0, `the records are right${check.code === 0 ? "" : `:\n${check.out}${check.err}`}`)
  yield* print(`the board of the owner: ${yield* does(["board"])}`)
})

export const tryFirstChange = Effect.fnUntraced(function*(given: FirstChange) {
  const { account, effort, home, minutes, model, reviewer } = given
  const print = given.print ?? ((text: string) => Effect.sync(() => console.log(text)))
  // Before the project is made, so a wrong account leaves nothing behind
  const pool = yield* poolOf(join(home, ".mstack"), account)
  const its = yield* makeComputer({
    folder: join(home, `first-change-${new Date().toISOString().slice(0, 19).replaceAll(/\D/g, "")}`),
    home,
    mstack: given.mstack ?? mstackBuilt,
    env: given.env,
    print
  })
  const { mstackHome, project } = its
  const row = (which: string) => ({ model: which, effort: effort as "medium", pool })
  yield* print(`the project is ${project}, and it stays there. Its controller is the chat ${its.chat}, that this script stands in for`)
  yield* print((yield* its.begin({
    name: "Facturas",
    goal: "Que un estudio contable sepa cuándo vence cada factura.",
    reality_test: "Con la fecha de una factura y sus días, el programa dice la fecha en que vence, también cuando cae en otro mes.",
    level: "pilot",
    owner_language: "es",
    roles: { "general-cto": row(model), "line-cto": row(model), "infrastructure-cto": row(model), writer: row(model), reviewer: row(reviewer), product: row(model) }
  })).join("\n"))

  const says: Array<readonly [boolean, string]> = []
  const { figures, isWhole } = yield* Effect.gen(function*() {
    const store = yield* Store
    const processes = yield* its.supervise
    const ended = Effect.flatMap(processes.exitCode, (code) => Effect.die(new Error(`mstack supervise ended with ${code}. ${join(its.root, "supervise.log")} says why`)))
    yield* Effect.forkScoped(Effect.catchCause(attendDecisions(its, print), (cause) => print(`nobody answers for the owner any more: ${String(cause)}`)))
    const whole = yield* Effect.raceFirst(walk(its, print, given, says), ended).pipe(
      Effect.as(true),
      Effect.timeoutOrElse({ duration: `${minutes} minutes`, orElse: () => Effect.succeed(false) })
    )
    if (!whole) yield* print(`it did not end in ${minutes} minutes. Now:\n${(yield* its.say(["status"])).out}`)
    // Nobody reads the account when nothing is running
    const figures = [`the account after:\n${yield* used(its, "status", "--fresh")}`, `the tokens, by role:\n${yield* used(its, "report", "--by", "role")}`]
    yield* its.does(["supervise", "--stop"])
    yield* processes.exitCode
    const rows = yield* store.rows("process", { state: "running" })
    says.push([rows.length === 0 && (yield* its.endLeft) === 0, "nothing of the project is running after `supervise --stop`"])
    return { isWhole: whole, figures }
  }).pipe(Effect.scoped, Effect.provide(layerStoresOf({ mstackHome, project })))

  return {
    isGood: isWhole && says.every(([holds]) => holds),
    lines: [
      "",
      ...says.map(([holds, what]) => `${holds ? "yes" : "NO "}  ${what}`),
      ...figures
    ]
  } satisfies Result
}, Effect.scoped)

