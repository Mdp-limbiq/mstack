import { Effect, Option } from "effect"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { Refused, Unavailable } from "../schema/errors.ts"
import { readYamlFile, yamlFiles } from "../schema/machine/index.ts"
import { Files, Processes } from "../services/platform.ts"
import { Sandbox } from "../services/tree.ts"

const { name } = yamlFiles.mstack

/** A role writes in that folder, and a link there could name what is closed to it. The sandbox does not read that either. */
const read = Effect.fnUntraced(function*(folder: string) {
  const path = join(folder, name)
  const files = yield* Files
  const kind = (yield* files.info(path))?.kind
  if (kind === undefined) return undefined
  if (kind !== "file") return yield* new Unavailable({ needs: path, says: `it is a ${kind}, and not a file` })
  const sandbox = yield* Effect.serviceOption(Sandbox)
  // A shell has none, and there it is the owner who asks
  if (Option.isNone(sandbox)) return yield* files.read(path)
  const { args, program } = yield* sandbox.value.confine(["cat", path], [folder])
  const env = { PATH: (yield* Place).env["PATH"] ?? "/usr/bin:/bin" }
  const { exitCode, stderr, stdout } = yield* (yield* Processes).run(program, args, { cwd: folder, cleanEnv: true, env, timeout: "1 minute" })
  return exitCode === 0 ? stdout : yield* new Unavailable({ needs: path, says: stderr.trim() })
})

const noServe = (says: string, satisfy: string) => new Refused({ rule: "no-serve", says, satisfy })

/** How the product of that folder is started: `serve` of the `mstack.yaml` that is there, and not the one of the base. */
export const serveOf = Effect.fnUntraced(function*(folder: string) {
  const text = yield* read(folder)
  const says = `${name} of ${folder}`
  if (text === undefined) return yield* noServe(`there is no ${says}`, "Bring it back from the base")
  const { serve } = yield* Effect.fromResult(readYamlFile(yamlFiles.mstack, text)).pipe(
    Effect.mapError((error) => noServe(`${says} cannot be read: ${error.says}`, error.satisfy))
  )
  if (serve !== undefined) return serve
  return yield* noServe(`${says} has no \`serve\``, "It is for a product that stays running. Start another one as the project says, or write `serve` there")
})
