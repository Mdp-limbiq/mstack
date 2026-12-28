import { Effect } from "effect"
import { join } from "node:path"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files, Processes } from "../../core/services/platform.ts"
import type { Reads } from "./reads.ts"

// systemd ends what a user runs when their last session closes, and starts nothing of theirs with the computer. With
// "linger" it does neither, and that is what a server needs. It is a setting of the user and not of a service, so what
// mstack turned on is noted, and is turned off with its last service.

export interface Linger {
  readonly mstackHome: string
  readonly user: string
  readonly reads: Reads
}

export const linger = Effect.fnUntraced(function*({ mstackHome, reads, user }: Linger) {
  const files = yield* Files
  const processes = yield* Processes
  const note = join(mstackHome, "linger")
  const isOn = Effect.map(reads.text(`/var/lib/systemd/linger/${user}`), (text) => text !== undefined)
  // With no question for a password: nobody may be there to answer it
  const loginctl = (verb: string) =>
    processes.run("loginctl", ["--no-ask-password", verb, user], { env: { LC_ALL: "C" }, timeout: "30 seconds" })

  return {
    isOn,
    turnOn: Effect.gen(function*() {
      if (yield* isOn) return
      yield* files.write(note, "mstack turned on the linger of this user\n")
      // One that cannot run at all turned on nothing either
      const { exitCode, stderr } = yield* Effect.tapError(loginctl("enable-linger"), () => files.remove(note))
      if (exitCode === 0) return
      yield* files.remove(note)
      return yield* new Unavailable({
        needs: "linger",
        says: `without it the services end when ${user} closes the session, and do not start with the computer. Call \`sudo loginctl enable-linger ${user}\` and repeat this. loginctl ended with ${exitCode}: ${stderr.trim()}`
      })
    }),
    /** Only what `turnOn` did. */
    turnOff: Effect.gen(function*() {
      if ((yield* files.info(note)) === undefined) return
      // The owner may have turned it off already, by hand
      if (yield* isOn) {
        const { exitCode, stderr } = yield* loginctl("disable-linger")
        if (exitCode !== 0) {
          return yield* new Unavailable({
            needs: "loginctl disable-linger",
            says: `mstack turned on the linger of ${user} and could not turn it off. Call \`sudo loginctl disable-linger ${user}\` and repeat this. loginctl ended with ${exitCode}: ${stderr.trim()}`
          })
        }
      }
      yield* files.remove(note)
    })
  }
})
