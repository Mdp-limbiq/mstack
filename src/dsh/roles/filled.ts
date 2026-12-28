import { Effect } from "effect"
import { parseAddress } from "../../core/schema/address.ts"
import { ChangeName } from "../../core/schema/ids.ts"
import { Store } from "../../core/services/store.ts"
import type { SessionPlan } from "../../core/services/host.ts"

// The fields that a contract marks as `filled`: the role does not choose them, and the host knows them by the session.

/** The commit of the submission, or the architecture, that this session was opened to read. */
const review = Effect.fnUntraced(function*({ session, address }: SessionPlan) {
  const parts = parseAddress(address)
  if (parts.role === "architecture-reviewer") return { architecture: parts.architecture }
  const store = yield* Store
  const one = yield* store.row("review", { session })
  if (one?.subject_kind === "architecture") return { architecture: one.subject }
  if (one === undefined || one.submission === null) return {}
  const submission = yield* store.row("submission", { change: ChangeName.make(one.subject), number: one.submission })
  return submission === undefined ? {} : { commit: submission.commit }
})

/** The question, the architecture and what the product role was asked are the ones of the address. */
const research = ({ address }: SessionPlan) => {
  const parts = parseAddress(address)
  return Effect.succeed(parts.role === "researcher" ? { id: parts.research } : {})
}
const architecture = ({ address }: SessionPlan) => {
  const parts = parseAddress(address)
  return Effect.succeed(parts.role === "architect" ? { slug: parts.architecture } : {})
}

const product = ({ address }: SessionPlan) => {
  const parts = parseAddress(address)
  return Effect.succeed(parts.role === "product" ? { id: parts.ask } : {})
}

const byProgram = { review, research, architecture, product } as const

/** Without the ones that are not known now: the program says what is missing. */
export const filledFor = (program: string, plan: SessionPlan) =>
  program in byProgram ? byProgram[program as keyof typeof byProgram](plan) : Effect.succeed({})
