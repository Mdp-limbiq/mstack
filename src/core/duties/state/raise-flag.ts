import { Effect, Result } from "effect"
import { Address } from "../../schema/address.ts"
import { sha256, uuidV5 } from "../../schema/hash.ts"
import { Uuid } from "../../schema/ids.ts"
import { printMessageBody } from "../../schema/message-text.ts"
import { findSecrets } from "../../schema/secrets.ts"
import type { ProjectStore, ProjectWrites } from "../../services/store.ts"
import { inOneMessage } from "./in-one-message.ts"

const flags = Uuid.make("6e0a4f0d-3c1b-5d7e-8a52-1f9b7c2d4e60")

export interface NewFlag {
  /** They name it: the same facts are one flag, however many times they are found. */
  readonly facts: ReadonlyArray<string>
  readonly subject: string
  readonly text: string
  /** The CTO that settles it. */
  readonly to?: Address
}

/** A line of a log may have a key in it. The board refuses it, and then nobody would know of the rest. */
const withNoKey = (text: string): string => {
  const found = new Set(findSecrets(text).map(({ line }) => line))
  return found.size === 0 ? text : text.split("\n").map((line, at) => found.has(at + 1) ? "(this line has what looks like a key, and it is not said here)" : line).join("\n")
}

/** With its other field, and what its form puts in each line. */
const lengthWith = (flag: Uuid) => (text: string) =>
  Result.match(printMessageBody("flag", { flag, text }), { onFailure: () => text.length, onSuccess: ({ length }) => length })

/** The one that some facts have. */
export const flagIdOf = (facts: ReadonlyArray<string>) => uuidV5(flags, sha256(facts.join("\n")))

/** For who writes it with something else, in one transaction. What it gives is false when the flag was raised already. */
export const flagToRaise = Effect.fnUntraced(function*(store: ProjectStore, { facts, subject, text, to = Address.make("general-cto") }: NewFlag) {
  const id = flagIdOf(facts)
  const its = withNoKey(text)
  const kept = yield* store.keepText(its)
  const said = yield* inOneMessage(store, its, lengthWith(id))
  return (tx: ProjectWrites) =>
    Effect.gen(function*() {
      if ((yield* tx.row("flag", { id })) !== undefined) return false
      yield* tx.insert("flag", { id, subject, text_path: kept.path, text_sha256: kept.sha256, state: "open", settled_by: null, at: tx.at })
      yield* tx.send({ kind: "flag", from: "supervisor", to, subject, body: { flag: id, text: said } })
      return true
    })
})

/** Something that mstack found and a CTO has to settle. False when it was raised already. */
export const raiseFlag = Effect.fnUntraced(function*(store: ProjectStore, flag: NewFlag) {
  if ((yield* store.row("flag", { id: flagIdOf(flag.facts) })) !== undefined) return false
  return yield* store.transaction(yield* flagToRaise(store, flag))
})
