import { Effect } from "effect"
import { keepSignedIn } from "../../../src/dsh/accounts/browser.ts"
import { credentialsOf } from "../../../src/dsh/accounts/credentials.ts"
import { Dsh } from "../../../src/dsh/roles/dsh.ts"
import { tryInside } from "./seen.ts"
import { twoTurns } from "./try-plan.ts"

// The two turns of `try-plan.ts`, and beside them what keeps the sign-in alive between one and the other: the fiber
// `sign-ins` of the supervisor. A test looks more often than each minute.

const { MSTACK_TRY_EVERY: every } = process.env

export default tryInside(Effect.gen(function*() {
  const services = yield* credentialsOf(yield* Dsh).services()
  yield* Effect.forkScoped(Effect.provideContext(keepSignedIn(every === undefined ? undefined : Number(every)), services))
  return yield* twoTurns
}))
