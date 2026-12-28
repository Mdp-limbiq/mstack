import { Effect } from "effect"
import { dealsWith, findAddress, isNobody, isOver } from "../core/addresses.ts"
import { sendLayer } from "../bus/send-layer.ts"
import { giveAgain } from "../core/duties/state/give-again.ts"
import type { Caller } from "../core/program/caller.ts"
import { program } from "../core/program/contract.ts"
import type { Call } from "../core/program/contract.ts"
import { send } from "../core/program/contracts/send.ts"
import type { InputOf } from "../core/program/fields.ts"
import { Address, parseAddress } from "../core/schema/address.ts"
import { dutyKinds, dutyMessageId, parseDutyId } from "../core/schema/duties.ts"
import type { DutyId } from "../core/schema/duties.ts"
import { Misused, Refused } from "../core/schema/errors.ts"
import { ChangeName } from "../core/schema/ids.ts"
import type { Uuid } from "../core/schema/ids.ts"
import { refuseMessageText } from "../core/schema/message-text.ts"
import type { genericKinds } from "../core/schema/messages.ts"
import type { OutboxRow } from "../core/schema/tables/index.ts"
import { Stages } from "../core/services/stages.ts"
import { Store } from "../core/services/store.ts"
import type { ProjectTables, ProjectWrites, Reads } from "../core/services/store.ts"
import { reviewAgain } from "../core/stages/work/directing.ts"

const refuse = (rule: string, says: string, satisfy: string) => new Refused({ rule, says, satisfy })

const addressOf = (caller: Caller): Effect.Effect<Address, Misused> => {
  switch (caller._tag) {
    case "Role":
      return Effect.succeed(Address.make(caller.address))
    // What the owner says at a terminal goes with the name of their chat, and its reply comes there
    case "Owner":
    case "Controller":
      return Effect.succeed(Address.make("controller"))
    default:
      return Effect.fail(new Misused({ says: "only a role, the owner or the owner's chat sends a message" }))
  }
}

const mayStop = Effect.fnUntraced(function*(from: Address, to: Address) {
  const { role } = parseAddress(from)
  if (role !== "controller" && role !== "general-cto" && role !== "line-cto" && role !== "infrastructure-cto") {
    return yield* refuse("stop-not-yours", `${from} stops nobody`, "Ask your CTO to stop it, and say why")
  }
  if (!(yield* isOver(from, to))) {
    return yield* refuse("not-your-address", `${to} does not work for ${from}`, "Stop only who works for you, or ask its CTO")
  }
})

/** The duties of `to` that passed up to who answers, and that this message told. */
const passedUp = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, message: OutboxRow, from: Address, to: Address) {
  const rows = yield* reads.rows("duty_state", { passed_to: from })
  return [...new Set(rows.filter((row) => {
    const { address, kind, subject } = parseDutyId(row.duty)
    return address === to && (message.subject === row.duty || message.subject === subject) &&
      (!dutyKinds[kind].reading || !dutyKinds[kind].direct || dutyMessageId(row) === message.message)
  }).map(({ duty }) => duty))]
})

const isReading = (duty: DutyId) => dutyKinds[parseDutyId(duty).kind].reading

/** To another reader. What it is of is looked at before the transaction, and there again. */
const toAnother = Effect.fnUntraced(function*(duty: DutyId, by: Address, text: string, escalation: Uuid) {
  const { subject } = parseDutyId(duty)
  const said = { by, duty, text, kept: yield* (yield* Store).keepText(text) }
  const now = yield* (yield* Stages).of(ChangeName.make(subject))
  return (tx: ProjectWrites) => reviewAgain(tx, now, { ...said, escalation })
})

const nothingOwed = (to: Address) =>
  refuse(
    "no-such-message",
    `${to} owes nothing of what that message says, or it was given again already`,
    "Look at what is owed with `mstack status`, and send a question if you still need something"
  )

const findAnswered = Effect.fnUntraced(function*(id: Uuid, from: Address, to: Address) {
  const message = yield* (yield* Store).row("outbox", { message: id, address: from })
  if (message === undefined) return yield* refuse("no-such-message", `${from} has no message ${id}`, "Copy the id of the message that you answer")
  if (message.kind === "question") {
    if (message.from_address === to) return message
    return yield* refuse("no-such-message", `${message.from_address} asked that, and not ${to}`, `Send the reply to ${message.from_address}`)
  }
  if (message.kind !== "duty.escalated") {
    return yield* refuse("no-such-message", `that message is a \`${message.kind}\`, and waits for no reply`, "Send a question, with no --reply-to")
  }
  const passed = yield* passedUp(yield* Store, message, from, to)
  if (passed.length === 0) return yield* nothingOwed(to)
  const its = passed.map(parseDutyId).find(({ kind }) => dutyKinds[kind].direct)
  // The rounds are counted there
  if (its !== undefined && from !== "controller") {
    return yield* refuse("direct-it", `${to} works in the change ${its.subject}, and what it owes there is given again with \`direct\``, `Call \`direct\` for ${its.subject}`)
  }
  return message
})

/** The change whose channel has this conversation. The one with the controller is in the channel of the owner. */
const changeOf = (channel: string | undefined) =>
  channel?.startsWith("change/") === true ? ChangeName.make(channel.slice("change/".length)) : undefined

const run = Effect.fnUntraced(function*(
  { address: to, note, reply_to, stop, text }: InputOf<typeof send.forms.only.input>,
  { caller, kept }: Call
) {
  const from = yield* addressOf(caller)
  if (text.trim() === "") return yield* refuse("empty-text", "there is no text", "Write your question, note, answer or reason to stop")
  const wrong = refuseMessageText(text)
  if (wrong !== undefined) return yield* wrong

  const there = yield* findAddress(to)
  if (isNobody(there)) return yield* refuse("no-such-address", `nobody is at ${to}: ${there.nobody}`, "Write to who has that work now, or to your CTO")
  if (stop === true) yield* mayStop(from, to)
  // A reply to an escalation gives the duty again, even across the controller boundary
  const answered = reply_to === undefined ? undefined : yield* findAnswered(reply_to, from, to)
  if (stop !== true && answered === undefined && !(yield* dealsWith(from, to))) {
    return yield* refuse("not-your-address", `${from} does not deal with ${to}`, "Check the address and who may write to it")
  }

  const here = yield* findAddress(from)
  const change = changeOf(answered?.channel) ?? there.change ?? (isNobody(here) ? undefined : here.change)
  const withOwner = from === "controller" || to === "controller"
  const store = yield* Store
  const reading = answered?.kind === "duty.escalated" ? (yield* passedUp(store, answered, from, to)).find(isReading) : undefined
  const again = reading === undefined || answered === undefined ? undefined : yield* toAnother(reading, from, text, answered.message)
  return yield* store.transaction((tx) =>
    Effect.gen(function*() {
      if (answered?.kind === "duty.escalated") {
        // Looked at again: another reply may have given it meanwhile
        const passed = yield* passedUp(tx, answered, from, to)
        if (passed.length === 0) return yield* nothingOwed(to)
        yield* Effect.forEach(passed.filter((duty) => !isReading(duty)), (duty) => giveAgain(tx, duty), { discard: true })
      }
      // What was said goes in the request of the new reviewer, and not in the inbox of the one that failed
      const requested = again === undefined ? undefined : yield* again(tx)
      if (again !== undefined && requested === undefined) return yield* nothingOwed(to)
      const kind: keyof typeof genericKinds = stop === true ? "stop" : note === true || answered !== undefined ? "reply" : "question"
      const id = requested ?? (yield* tx.send({
        kind,
        from,
        to,
        subject: answered?.subject ?? change ?? there.subject,
        body: { text },
        ...(reply_to === undefined ? {} : { reply_to }),
        ...(change === undefined || withOwner ? {} : { change })
      }))
      const sent = { id, to }
      const row = kept?.(sent)
      if (row !== undefined) yield* tx.keepCall(row)
      return sent
    })
  )
})

export default program(send, { only: { run, print: ({ id }) => id } }, sendLayer())
