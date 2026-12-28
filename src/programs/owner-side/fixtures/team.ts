import { Effect, Layer } from "effect"
import { layerDuties } from "../../../core/duties/index.ts"
import { Address } from "../../../core/schema/address.ts"
import type { Uuid } from "../../../core/schema/ids.ts"
import { Admission } from "../../../core/services/admission.ts"
import { Duties } from "../../../core/services/duties.ts"
import { Git } from "../../../core/services/platform.ts"
import { Records } from "../../../core/services/records.ts"
import { Stages } from "../../../core/services/stages.ts"
import { Store } from "../../../core/services/store.ts"
import type { NewMessage } from "../../../core/services/store.ts"
import { giveUp } from "../../../dsh/supervisor/pass-up.ts"
import { passedUp, taskOf } from "../../../dsh/supervisor/task.ts"
import { defaults } from "../../../core/settings.ts"

// What the team does: the supervisor passes a duty up, and the general CTO writes to the chat.

const controller = Address.make("controller")
const generalCto = Address.make("general-cto")

export const say = (message: NewMessage) => Effect.flatMap(Store, (store) => store.transaction((tx) => tx.send(message)))

/** The general CTO writes to the controller. */
export const says = (kind: "reply" | "question", text: string, reply_to?: Uuid) =>
  say({ kind, from: generalCto, to: controller, subject: "project", body: { text }, ...(reply_to === undefined ? {} : { reply_to }) })
export const asks = (text: string) => say({ kind: "question", from: controller, to: generalCto, subject: "project", body: { text } })

/** The duties as they are, over the state and the records of the desk. */
export const layerTeamDuties = layerDuties.pipe(
  Layer.provideMerge(Layer.mergeAll(
    Layer.mock(Stages)({ open: Effect.succeed([]), ctoOf: () => Effect.succeed(generalCto) }),
    Layer.mock(Git)({}),
    Layer.mock(Admission)({ roomForChange: Effect.succeed(true) })
  ))
)

/** The third turn of the general CTO ended and what it owes of `about` is still owed. Gives the message. */
export const passUp = Effect.fnUntraced(function*(about: string) {
  const owed = (yield* (yield* Duties).now).find(({ address, subject }) => address === generalCto && subject === about)
  if (owed === undefined) return yield* Effect.die(new Error(`it owes nothing of ${about}`))
  const task = taskOf(owed)
  const up = (yield* passedUp(task, "undone"))!
  yield* (yield* Store).transaction((tx) => giveUp(tx, task, up))
  return taskOf({ ...owed, attempt: defaults.duties.attempts }).id
})

/** The team opened the item again, and the row of the duty stays as it was. */
export const openAgain = Effect.fnUntraced(function*(item: string) {
  const records = yield* Records
  const { value } = yield* records.get("backlog", item)
  yield* records.write({
    records: [{ kind: "backlog", id: item, rev: value.header.rev, value: { ...value, header: { ...value.header, state: "open", blocked_by: null } } }],
    message: "Open it again",
    by: generalCto
  })
})
