import { Effect } from "effect"
import { refuse, refuseKeys } from "../core/owner/check-text.ts"
import { refuseIfNotYours } from "../core/owner/yours.ts"
import { program } from "../core/program/contract.ts"
import { release } from "../core/program/contracts/release.ts"
import { approvalText, approveRelease } from "../core/releases/close.ts"
import { proposeRelease } from "../core/releases/propose.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { onlyTheOwner } from "../dsh/accounts/add.ts"
import { layerSystem } from "../platform/layer.ts"

export default program(release, {
  propose: {
    run: (given, call) => Effect.flatMap(roleOfCall(call), (caller) => proposeRelease(given, caller, call)),
    print: ({ decision, destructive, environment, id }) =>
      `${id}: the owner was asked, in ${decision}, to approve the head for ${environment}${destructive ? ". It deletes data or changes permissions, and the question says that first" : ""}. His answer comes as a message`
  },
  approve: {
    run: Effect.fnUntraced(function*({ release, words }, { caller }) {
      if (!words?.trim()) return yield* refuse("not-the-owner", "There are no words of the owner", "Give exactly what the owner wrote from the registered chat")
      yield* onlyTheOwner(caller, words)
      yield* refuseIfNotYours(caller)
      yield* refuseKeys(words)
      const { environment, state, destructive } = yield* approveRelease(release, words)
      return { release, environment, state, destructive }
    }),
    print: ({ environment, release, state }) => state === "approved" ? `${release}: ${approvalText(environment)}` : `${release}, to ${environment}: ${state}`
  }
}, layerOf(layerSystem))
