import { Effect } from "effect"
import { wholeNames } from "../core/program/contracts/index.ts"
import type { AnyProgram } from "../core/program/contract.ts"
import { Misused, Unavailable } from "../core/schema/errors.ts"
import { importModule } from "../modules.ts"

export { wholeNames }

/** The names that go after `mstack`. */
export const programNames: ReadonlyArray<string> = [...new Set(wholeNames.map((name) => name.split(" ")[0]!))]

/** Where the module of a program is: `account status` is `programs/account/status`. */
export const pathOf = (name: string): string => `programs/${name.replace(" ", "/")}`

/** The program of a name of `wholeNames`. For the host of dsh, and for the shell. */
export const loadProgram = Effect.fnUntraced(function*(name: string) {
  if (!wholeNames.some((one) => one === name)) return yield* new Misused({ says: `mstack has no program \`${name}\`` })
  const module = importModule(pathOf(name))
  if (module === undefined) {
    return yield* new Unavailable({ needs: `mstack ${name}`, says: "this build of mstack does not have it" })
  }
  return (yield* Effect.promise(() => module)).default as AnyProgram
})
