import { Effect, Option, Schema } from "effect"
import { readFileSync } from "node:fs"
import { findPackageJSON } from "node:module"
import { dirname, join } from "node:path"
import { Unavailable } from "../core/schema/errors.ts"
import type { Bus } from "../core/services/bus.ts"
import type { Files } from "../core/services/platform.ts"

// `vb serve` of @vercel/board, as it is published, and what it leaves on the disk.

/** The log of the project. `newLog` moves the whole folder to `oldLogs`, and `cleanup` removes the old ones. */
export const logFolder = (project: string) => join(project, ".mstack", "bus")
/** One folder for each old log, named by the hour when it was moved. */
export const oldLogs = (project: string) => join(project, ".mstack", "bus-old")

/** The server writes its token under a home. It gets one of its own, so that the token is not in the owner's. */
const homeOf = (project: string) => join(logFolder(project), "home")
const tokenFolder = (project: string) => join(homeOf(project), ".config", "board", "local")

export const urlOf = (port: number) => `http://127.0.0.1:${port}/api/board`

const Package = Schema.fromJsonString(Schema.Struct({ bin: Schema.Struct({ vb: Schema.String }) }))

const command = (): string => {
  const file = findPackageJSON("@vercel/board", import.meta.url)
  if (file === undefined) throw new Error("@vercel/board is not installed beside mstack")
  return join(dirname(file), Schema.decodeUnknownSync(Package)(readFileSync(file, "utf8")).bin.vb)
}

export const serverOf = (project: string): Bus["Service"]["server"] => (port) => ({
  program: process.execPath,
  args: [command(), "serve", "--no-inspect", "--no-open", "--dir", logFolder(project), "--port", String(port)],
  env: {
    HOME: homeOf(project),
    // The first one wins over HOME, and with any of the others the package talks to a board that is not this one
    XDG_CONFIG_HOME: join(homeOf(project), ".config"),
    BOARD_URL: "",
    BOARD_NAME: "",
    BOARD_TOKEN: "",
    BOARD_PROFILE: ""
  }
})

const TokenFile = Schema.fromJsonString(Schema.Struct({ url: Schema.String, token: Schema.String }))

/** The token of the server of that port. It is another one after each start, and one that was killed leaves the old one. */
export const readToken = Effect.fnUntraced(function*(files: Files["Service"], project: string, port: number) {
  const folder = tokenFolder(project)
  const none = new Unavailable({ needs: "the bus", says: "its server did not leave a token yet" })
  const names = yield* files.list(folder).pipe(Effect.mapError(() => none))
  for (const name of names) {
    const text = yield* files.readIfThere(join(folder, name)).pipe(Effect.mapError(() => none))
    const kept = Option.getOrUndefined(Schema.decodeUnknownOption(TokenFile)(text))
    if (kept?.url === urlOf(port)) return kept.token
  }
  return yield* none
})
