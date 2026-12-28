import { Effect } from "effect"
import { version } from "../core/program/version.ts"
import { Unavailable } from "../core/schema/errors.ts"

const release = (text: string) => text.split(".").slice(0, 2).map(Number) as [number, number]

/** The major and minor of this computer, as the other one has to have them: `2.0`. */
export const thisRelease = release(version).join(".")

/** The two sides have to be of the same major and minor. */
export const checkRelease = (host: string, theirs: string): Effect.Effect<void, Unavailable> => {
  const [[a, b], [c, d]] = [release(version), release(theirs)]
  if (a === c && b === d) return Effect.void
  const oldest = a < c || (a === c && b < d) ? "this computer" : host
  return Effect.fail(new Unavailable({ needs: host, says: `it has mstack ${theirs} and this computer has ${version}. Update ${oldest}` }))
}
