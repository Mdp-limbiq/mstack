import { Effect } from "effect"
import { join } from "node:path"
import { dshCommand } from "../../src/dsh/profile/start.ts"
import type { OwnServer } from "../../src/dsh/accounts/routes.ts"
import { writeProfile } from "../../src/dsh/profile/write.ts"
import type { Unavailable } from "../../src/core/schema/errors.ts"
import type { Provider } from "../../src/core/schema/machine/index.ts"
import { endBoards } from "../../src/dsh/supervisor/board-left.ts"
import { Files, Processes } from "../../src/core/services/platform.ts"
import type { FileFailed } from "../../src/core/services/platform.ts"
import { route, signIn } from "./accounts.ts"
import { bundlePlugin } from "./bundle.ts"
import type { World } from "../support/world.ts"

const models = ["model-a", "model-b"].map((id) => ({ id, contextWindow: 200_000, maxTokens: 8000, efforts: ["low", "medium", "high"] }))

export interface DshOptions {
  /** Another file of `plugin/` in the place of `index`. */
  readonly entry?: string
  /** What puts the accounts in the computer, and gives its providers. Without it, `signIn`. */
  readonly providers?: Effect.Effect<ReadonlyArray<Provider>, FileFailed | Unavailable, Files>
  /** More servers, by the name that `reached_by` has in their rows. */
  readonly own?: Readonly<Record<string, OwnServer>>
  /** Over the environment of the world. */
  readonly env?: Readonly<Record<string, string>>
}

/** What starts the real dsh of `node_modules`, with its profile of mstack, over the project of a world. */
export const prepareDsh = Effect.fnUntraced(function*(world: World, modelServer: string, only?: string, options: DshOptions = {}) {
  const files = yield* Files
  // The server of the board has no mark of the world, and a dsh that is killed does not end it
  yield* Effect.addFinalizer(() => Effect.ignore(endBoards(world.project)))
  const dshHome = join(world.project, ".mstack", "host")
  yield* files.makeFolder(dshHome, 0o700)
  yield* writeProfile({
    dshHome,
    plugin: yield* bundlePlugin(join(world.root, "plugin"), only, options.entry),
    config: { project: "facturas", folder: world.project, mstackHome: world.mstackHome },
    providers: yield* (options.providers ?? signIn(world)),
    own: { [route]: { api: "anthropic-messages", baseURL: modelServer, models }, ...options.own }
  })
  const { args, env, program } = dshCommand({
    dshHome,
    home: world.home,
    temporary: world.temporary,
    path: world.env["PATH"]!
  })
  return { program, args, env: { ...world.env, ...env, ...options.env } }
})

/** It ends with the scope. `only` is a fiber that runs in the place of the ones of the supervisor. */
export const startDsh = Effect.fnUntraced(function*(world: World, modelServer: string, only?: string, options: DshOptions = {}) {
  const files = yield* Files
  const processes = yield* Processes
  const { args, env, program } = yield* prepareDsh(world, modelServer, only, options)
  const log = join(world.root, "dsh.log")
  const running = yield* processes.start(program, args, {
    cwd: world.project,
    cleanEnv: true,
    env,
    logTo: log
  })
  const ended = Effect.all([running.exitCode, files.read(log)]).pipe(
    Effect.flatMap(([code, text]) => Effect.die(new Error(`dsh ended with ${code}:\n${text}`)))
  )
  return {
    ...running,
    log: files.read(log),
    /** Waits for something that only dsh can do, or for its end. */
    unlessItEnds: <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.raceFirst(work, ended).pipe(
        // A test whose time ended says only that, and the reason is here
        Effect.onInterrupt(() => Effect.flatMap(Effect.orDie(files.read(log)), (text) => Effect.sync(() => console.error(`dsh said:\n${text.slice(-6000)}`))))
      )
  }
})
