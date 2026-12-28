import { Effect } from "effect"
import { parseAddress } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import { Refused } from "../schema/errors.ts"
import { fact } from "../guidance/known.ts"
import type { Known } from "../guidance/known.ts"
import { nowOf } from "../guidance/now.ts"
import type { Slots } from "../guidance/template.ts"
import { code, cut, since } from "../guidance/words.ts"
import { Store } from "../services/store.ts"
import { subjectOfRunbook } from "./flags.ts"
import { runbooksNow } from "./runbooks.ts"
import type { KnownRunbook } from "./runbooks.ts"
import { openRuns } from "./runs.ts"

// The slots of who runs the runbooks of an area. One conversation goes on from one run to the next, so all the runbooks
// are in its system part, and why it was woken is with what moves.

/** Which flag asks for it, with what the flag saw, and how the last run ended: one with no report may have been halfway. */
const whyNow = Effect.fnUntraced(function*(runbooks: ReadonlyArray<KnownRunbook>, now: string) {
  const store = yield* Store
  const names = runbooks.map(({ name }) => name)
  const due = (yield* openRuns(store)).filter(({ runbook }) => names.includes(runbook))
  return yield* Effect.forEach(due, Effect.fnUntraced(function*({ due_at, runbook }) {
    // A run at the hour of a flag is of that flag: only one that mstack said, or a CTO with `runbook run`, makes a run
    const asks = yield* store.row("flag", { subject: subjectOfRunbook(runbook), at: due_at })
    const last = yield* store.row("runbook_run", { runbook, due_at: { before: due_at } }, { order: ["-due_at"] })
    return [
      asks === undefined
        ? `${code(runbook)} is due by its hour.`
        : `${code(runbook)} is asked for now, because of this: ${cut(yield* store.readText({ path: asks.text_path, sha256: asks.text_sha256 })).replaceAll(/\s*\n\s*/g, " ")}`,
      ...(last === undefined ? [] : [`Its run of ${since(last.due_at, now)} ${last.report_path === null ? "gave no report: look at what it did before you begin" : last.state === "done" ? "ended well" : "stopped"}.`])
    ].join(" ")
  }))
})

const nobody = (address: Address, area: string) =>
  new Refused({ rule: "no-such-address", says: `no runbook has the area \`${area}\`, so nobody is at \`${address}\``, satisfy: "Write the runbook with `record put runbook`" })

export const operatorSlots = Effect.fnUntraced(function*(known: Known) {
  const { address } = known
  const parts = parseAddress(address)
  const runbooks = (yield* runbooksNow).filter((one) => one.address === address)
  if (runbooks.length === 0) return yield* nobody(address, parts.role === "operator" ? parts.area : address)
  const slots = {
    "project.name": known.slots["project.name"],
    "project.tools": known.slots["project.tools"],
    runbooks: runbooks.map(({ cto, name, path, text }) => ({
      name: fact(name, `runbooks/${name}.md`),
      cto: fact(cto, path),
      // Whole: a step that was cut is a step that nobody does
      text: fact(text, path)
    })),
    now: yield* nowOf(known, { before: yield* whyNow(runbooks, known.now) })
  } satisfies Slots
  return { slots }
})
