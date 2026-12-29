import { Effect } from "effect"
import { heldFor, readHeld } from "../accounts/held.ts"
import type { HeldBy } from "../accounts/held.ts"
import { roleOf } from "../schema/address.ts"
import { Duties } from "../services/duties.ts"
import type { OwedNow } from "../services/duties.ts"
import { Store } from "../services/store.ts"
import type { Known } from "./known.ts"
import { fact } from "./known.ts"
import { happenedLine } from "./since.ts"
import { bullets, capital, code, count, inline, mostEntries, sentence, since } from "./words.ts"

// "Now": what an address owes and what it has not read. It moves each turn, so it is the last part of a prompt.

/**
 * Who a duty waits for, when nothing that its role does can move it: its item is blocked, the owner has to answer, or it went
 * up after its turns. Told as owed, the role would try it again.
 */
const waitsOn = ({ waits_for }: Pick<OwedNow, "waits_for">) =>
  waits_for === "cto" ? "the role above you" : waits_for === "owner" ? "the owner" : undefined

export const owedBy = Effect.fnUntraced(function*({ address, now }: Pick<Known, "address" | "now">) {
  const all = yield* (yield* Duties).now
  const its = all.filter((duty) => duty.address === address && duty.waits_for !== "limit")
  // What is owed now goes first: the lines are cut when they are many
  return [...its.filter((duty) => waitsOn(duty) === undefined), ...its.filter((duty) => waitsOn(duty) !== undefined)].map((duty) => {
    const says = duty.says.trim().replace(/\.$/, "")
    const on = waitsOn(duty)
    return {
      duty,
      line: on === undefined
        ? `You owe ${says}, since ${since(duty.since, now)}.`
        : `It waits for ${on}, and you owe nothing of it until it comes back to you: ${says}.`
    }
  })
})

export const unread = Effect.fnUntraced(function*({ address }: Pick<Known, "address">, heldBy: HeldBy) {
  const waiting = (yield* (yield* Store).rows("inbox", { address, state: "waiting" }, { order: ["at"] })).filter((one) => heldBy(one) === undefined)
  if (waiting.length === 0) return "No unread messages."
  const many = `${capital(count(waiting.length))} unread message${waiting.length === 1 ? "" : "s"}`
  const lines = yield* Effect.forEach(waiting, (one, index) => Effect.gen(function*() {
    const line = one.kind === "happened" && index < mostEntries ? yield* happenedLine(one) : undefined
    return line ?? `${code(one.kind)} of ${code(one.subject)} from ${code(one.from_address)}`
  }))
  return sentence(`${many}: ${inline(lines)}`)
})

/** It can open and take what it finds in the records, so it is told what waits. Nobody else has work of a request that does. */
const limitsOf = Effect.fnUntraced(function*({ address, now }: Pick<Known, "address" | "now">, heldBy: HeldBy) {
  const role = roleOf(address)
  if (role !== "general-cto" && role !== "line-cto" && role !== "infrastructure-cto") return []
  return (yield* heldFor(heldBy, address)).map(({ request, until }) =>
    `The request ${code(request)} waits for the limit that the owner put in it${until === undefined ? "" : `, until ${since(until, now)} UTC`}: do nothing of it, of its items or of their changes. It goes on by itself.`)
})

/** For the roles of the team. `own` is what it says of its own work, after what it owes. */
export const nowOf = Effect.fnUntraced(function*(
  known: Known,
  { before = [], own }: { readonly own?: string | undefined; readonly before?: ReadonlyArray<string> } = {}
) {
  const owed = yield* owedBy(known)
  const [first = "You owe nothing now.", ...others] = owed.map(({ line }) => line)
  const heldBy = yield* readHeld()
  const lines = [own === undefined ? first : `${first} ${own}`, ...others]
  // Apart from the duties, that are cut when they are many
  const rest = [...yield* limitsOf(known, heldBy), yield* unread(known, heldBy)].map((one) => `\n- ${one}`)
  return fact(`${before.map((one) => `- ${one}\n`).join("")}${bullets(lines)}${rest.join("")}`, "the duties and the inbox")
})
