import { Context, Effect, Layer } from "effect"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assetPath } from "../../../core/program/assets.ts"
import { Place } from "../../../core/program/place.ts"
import type { ProgramError } from "../../../core/program/contract.ts"
import { Accounts } from "../../../core/services/accounts.ts"
import { Files, Platform } from "../../../core/services/platform.ts"
import { dshCommand } from "../../profile/start.ts"
import { writeProfile } from "../../profile/write.ts"
import { hostFolder } from "../wanted.ts"

/** What `supervise` starts. It is written again each time, so a dsh that comes back has what the files of mstack say now. */
export class DshProgram extends Context.Service<DshProgram, {
  readonly prepare: Effect.Effect<{
    readonly program: string
    readonly args: ReadonlyArray<string>
    readonly env: Readonly<Record<string, string>>
  }, ProgramError>
}>()("mstack/DshProgram") {}

export const layerDshProgram = Layer.effect(DshProgram, Effect.gen(function*() {
  const files = yield* Files
  const accounts = yield* Accounts
  const { env, mstackHome, project } = yield* Place
  const { home } = yield* Platform
  return {
    prepare: Effect.gen(function*() {
      const { name, path } = yield* project
      const dshHome = hostFolder(path)
      // They have to be there and closed before a role can look: the sandbox closes what it finds
      for (const folder of [dshHome, join(mstackHome, "credentials"), join(mstackHome, "keys")]) yield* files.makeFolder(folder, 0o700)
      yield* writeProfile({
        dshHome,
        plugin: assetPath("dsh/index.mjs"),
        config: { project: name, folder: path, mstackHome },
        providers: yield* accounts.providers
      })
      return dshCommand({ dshHome, home, temporary: tmpdir(), path: env["PATH"] ?? "/usr/bin:/bin" })
    }).pipe(Effect.provideService(Files, files))
  }
}))
