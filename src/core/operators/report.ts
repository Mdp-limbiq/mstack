import { Effect } from "effect"
import { inOneMessage } from "../duties/state/in-one-message.ts"
import type { Call } from "../program/contract.ts"
import { runbook as contract } from "../program/contracts/runbook.ts"
import type { Slug } from "../schema/ids.ts"
import { isSession, keepAnswer } from "../stages/work/caller.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { Store } from "../services/store.ts"
import { runbooksNow } from "./runbooks.ts"
import type { KnownRunbook } from "./runbooks.ts"
import { openRun } from "./runs.ts"

// `runbook report`: what a run did. The next session of the area may be another one, so what it says is kept whole.

export interface RunReport {
  readonly name: Slug
  readonly text: string
  readonly stopped?: string | undefined
}

/** A turn of dsh begins when its run is written. One that waited too long for it began before, and its run may come yet. */
const longest = "15 seconds"

const textOf = ({ name, stopped, text }: RunReport, due_at: string) =>
  [
    `The run of \`${name}\` that was due at ${due_at} ${stopped === undefined ? "ended." : "stopped, and nothing more was touched."}`,
    ...(stopped === undefined ? [] : [`**What stopped it**\n${stopped.trim()}`]),
    text.trim()
  ].join("\n\n")

const notYours = (says: string) => refuse("not-your-run", says, "Report only what you were woken for. If you did already, end your turn")

const mine = Effect.fnUntraced(function*({ name }: RunReport, { address }: RoleCaller) {
  const runbook = (yield* runbooksNow).find((one) => one.name === name)
  if (runbook === undefined) return yield* notYours(`there is no runbook \`${name}\``)
  if (runbook.address !== address) return yield* notYours(`the runbook \`${name}\` is of ${runbook.address}`)
  return runbook
})

const noRun = ({ name }: KnownRunbook) => notYours(`no run of \`${name}\` waits for a report`)

export const reportRun = Effect.fnUntraced(function*(given: RunReport, by: RoleCaller, call: Call) {
  yield* holdNoKey(textOf(given, ""))
  const store = yield* Store
  const runbook = yield* mine(given, by)
  const { due_at } = yield* store.waitFor(openRun(store, runbook.name)).pipe(Effect.timeoutOrElse({ duration: longest, orElse: () => Effect.fail(noRun(runbook)) }))
  const text = textOf(given, due_at)
  const kept = yield* store.keepText(text)
  const said = yield* inOneMessage(store, text)
  const isStopped = given.stopped !== undefined

  return yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const its = { runbook: runbook.name, due_at }
      const now = yield* tx.row("runbook_run", { ...its, state: { in: ["due", "running"] } })
      if (now === undefined) return yield* noRun(runbook)
      yield* tx.update("runbook_run", its, {
        state: isStopped ? "stopped" : "done",
        session: isSession(by.session) ? by.session : null,
        report_path: kept.path,
        report_sha256: kept.sha256
      })
      // What stopped a run needs an answer, so its CTO owes one. One that went well waits for the next turn of its CTO
      const id = yield* tx.send({ kind: isStopped ? "question" : "reply", from: by.address, to: runbook.cto, subject: runbook.name, body: { text: said } })
      if (!isStopped) yield* tx.update("outbox", { message: id }, { wakes: "no" })
      const sent: typeof contract.forms.report.output.Type = { id, to: runbook.cto }
      yield* keepAnswer(tx, call, sent)
      return sent
    })
  )
})
