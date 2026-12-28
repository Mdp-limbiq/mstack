import { Effect } from "effect"
import { join } from "node:path"
import { Unavailable } from "../schema/errors.ts"
import type { Files } from "../services/platform.ts"
import type { Records } from "../services/records.ts"

/** The one file with a token that can only read the private packages of a project. The owner puts it there, as an `.npmrc`. */
export const packagesFile = (mstackHome: string, project: string) => join(mstackHome, "keys", `npm-${project}`)

/**
 * That file, for a project whose inventory names a credential for its packages. The place is fixed and only the owner writes
 * there: with one that the inventory chose, `prepare` would open whatever it names.
 */
export const packagesOf = Effect.fnUntraced(function*(records: Records["Service"], files: Files["Service"], mstackHome: string, project: string) {
  const name = (yield* records.find("credentials"))?.value.header.packages
  if (name === undefined) return undefined
  const file = packagesFile(mstackHome, project)
  if ((yield* files.readSecret(file)) === undefined) {
    return yield* new Unavailable({ needs: file, says: `the inventory of credentials says that ${name} reads the private packages, and the owner did not put it there yet, as an \`.npmrc\` with mode 0600` })
  }
  return yield* files.real(file)
})
