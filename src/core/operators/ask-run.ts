import { Effect } from "effect"
import type { Call } from "../program/contract.ts"
import { runbook as contract } from "../program/contracts/runbook.ts"
import { Uuid } from "../schema/ids.ts"
import type { Slug } from "../schema/ids.ts"
import { randomUUID } from "node:crypto"
import { keepAnswer } from "../stages/work/caller.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { Store } from "../services/store.ts"
import { subjectOfRunbook } from "./flags.ts"
import { runbooksNow } from "./runbooks.ts"
import { askedByFlag } from "./runs.ts"

// `runbook run`: a CTO asks for a run now. It is the only way to one of a runbook with no hours, besides a flag of mstack.
// What it says is kept as a flag that nobody has to look at: who asked knows of it already.

export const askRun = Effect.fnUntraced(function*({ name, why }: { readonly name: Slug; readonly why: string }, by: RoleCaller, call: Call) {
  if (why.trim() === "") return yield* refuse("empty-text", "`why` is empty", "Say what the operator has to know: what happened, and what you expect of the run")
  yield* holdNoKey(why)
  const runbook = (yield* runbooksNow).find((one) => one.name === name)
  if (runbook === undefined) return yield* refuse("no-such-runbook", `there is no runbook \`${name}\``, "The runbooks are in `runbooks/` of the records")
  if (by.address !== "general-cto" && by.address !== runbook.cto) {
    return yield* refuse("not-your-line", `the runbook \`${name}\` is of ${runbook.cto}`, `Ask ${runbook.cto}, or the general CTO`)
  }
  const store = yield* Store
  const kept = yield* store.keepText(why)
  return yield* store.transaction((tx) =>
    Effect.gen(function*() {
      if (!(yield* askedByFlag(tx, name, tx.at))) {
        return yield* refuse("run-open", `a run of \`${name}\` has no report yet`, "Wait for its report. If it needs to know something, `send` it to its operator")
      }
      yield* tx.insert("flag", { id: Uuid.make(randomUUID()), subject: subjectOfRunbook(name), text_path: kept.path, text_sha256: kept.sha256, state: "settled", settled_by: by.address, at: tx.at })
      const asked: typeof contract.forms.run.output.Type = { name, due_at: tx.at, operator: runbook.address }
      yield* keepAnswer(tx, call, asked)
      return asked
    })
  )
})
