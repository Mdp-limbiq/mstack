import { Effect } from "effect"
import { raiseFlag as raise } from "../duties/state/raise-flag.ts"
import { ctoOfFlag } from "../guidance/index.ts"
import { sha256 } from "../schema/hash.ts"
import type { ProjectStore } from "../services/store.ts"

/** For the CTO of the line that `subject` names, or the general one. */
export const raiseFlag = Effect.fnUntraced(function*(
  store: ProjectStore,
  { facts, subject, text }: { readonly facts: string; readonly subject: string; readonly text: string }
) {
  yield* raise(store, { facts: ["merge", facts], subject, text, to: yield* ctoOfFlag(subject) })
})

/** One line that names several facts. */
export const factsOf = (...all: ReadonlyArray<string>) => sha256(all.join("\n"))
