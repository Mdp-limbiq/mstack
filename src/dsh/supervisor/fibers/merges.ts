import { Effect, Stream } from "effect"
import { fiber } from "../../../core/services/fiber.ts"
import { Jobs } from "../../../core/services/host.ts"
import { Stages } from "../../../core/services/stages.ts"
import { Store } from "../../../core/services/store.ts"
import type { Host } from "../host.ts"
import { restIfItFails, startOrLater } from "../rest.ts"
import { runProgram } from "../run-program.ts"
import { settings } from "../../../core/settings.ts"

export default fiber<Host>({
  name: "merges",
  holds: "the merge queue",
  run: Effect.gen(function*() {
    const store = yield* Store
    const jobs = yield* Jobs
    const stages = yield* Stages
    const services = yield* Effect.context<Host>()
    const work = restIfItFails(Effect.provideContext(runProgram("merge", { run: true }), services), (yield* settings).duties)
    yield* Stream.runForEach(store.changes, () =>
      Effect.gen(function*() {
        if ((yield* stages.open).some(({ stage }) => stage === "approving" || stage === "queued")) yield* startOrLater(jobs, "merge", work)
      }))
  })
})
