import { Effect } from "effect"
import { fiber } from "../../../core/services/fiber.ts"
import { keepSignedIn } from "../../accounts/browser.ts"
import { credentialsOf } from "../../accounts/credentials.ts"
import { Dsh } from "../../roles/dsh.ts"
import type { Host } from "../host.ts"

export default fiber<Host>({
  name: "sign-ins",
  holds: "keeping the sign-ins of the plans alive while nobody works",
  while_paused: true,
  run: Effect.gen(function*() {
    yield* Effect.provideContext(keepSignedIn(), yield* credentialsOf(yield* Dsh).services())
  })
})
