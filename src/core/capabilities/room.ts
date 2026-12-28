import { DateTime, Effect, Redacted } from "effect"
import { randomUUID } from "node:crypto"
import { basename, dirname, join } from "node:path"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { Files } from "../services/platform.ts"
import { keyVariable, readKeyLines } from "./key-lines.ts"
import { fileOf } from "./servers.ts"
import type { ServerCommand, ToolServer } from "./servers.ts"

// Where a server runs. Its code and what it signs in with are in places where no role writes: a role that changed the
// package of `npx`, the folder where it is looked for or what Node keeps compiled would run its own code with the key.

/** Where the owner puts what a connected service signs in with. */
export const keysOf = Effect.fnUntraced(function*(name: string) {
  const { mstackHome, project } = yield* Place
  return join(mstackHome, "keys", `mcp-${(yield* project).name}-${name}`)
})

export interface Room {
  /** Where it starts. */
  readonly folder: string
  /** Where the sandbox lets it write, with the folder inside. */
  readonly writes: string
  /** Besides the environment of everybody. */
  readonly env: Readonly<Record<string, string>>
  /** The file of its key, that the sandbox opens to it alone. */
  readonly key: string | undefined
}

const placeOf = Effect.fnUntraced(function*({ name }: ToolServer, hasKey: boolean) {
  const { path } = yield* (yield* Place).project
  // With a key it has another one: what it kept when it had none may be of a role that it obeyed. No name has a dot
  return join(path, ".mstack", "state", "servers", hasKey ? `${name}.key` : name)
})

/** The file with its links followed, once it is known that it can be used. */
const keyFileOf = Effect.fnUntraced(function*({ name, need }: ToolServer) {
  if (need !== "mcp") return undefined
  const files = yield* Files
  const file = yield* keysOf(name)
  const secret = yield* files.readSecret(file)
  if (secret === undefined) return undefined
  yield* Effect.try({
    try: () => readKeyLines(Redacted.value(secret)),
    catch: (error) => new Unavailable({ needs: file, says: (error as Error).message })
  })
  return yield* files.real(file)
})

/**
 * Of a session, or of who only asks whether it works. The ones of mstack work in the folder of the session, and the ones of
 * others in one of their own, where they keep their package.
 */
export const roomOf = Effect.fnUntraced(function*(
  server: ToolServer,
  who: { readonly session: string; readonly folder: string } | { readonly probe: string }
) {
  const files = yield* Files
  if (server.isOwn && "session" in who) return { folder: who.folder, writes: who.folder, env: {}, key: undefined } satisfies Room
  const key = yield* keyFileOf(server)
  // With a damaged installation there is none, and then nobody has this server
  const loader = key === undefined ? undefined : yield* Effect.try({
    try: () => fileOf("with-key"),
    catch: (error) => new Unavailable({ needs: "what gives its key to a server", says: (error as Error).message })
  })
  const place = yield* placeOf(server, key !== undefined)
  const own = join(place, "session" in who ? who.session : who.probe)
  yield* Effect.forEach(["work", "temporary"], (name) => files.makeFolder(join(own, name), 0o700))
  const writes = yield* files.real(place)
  const env = {
    npm_config_cache: join(writes, "npm"),
    npm_config_update_notifier: "false",
    // Or `npx` runs what it finds compiled in the temporary folder, that is of everybody
    NODE_COMPILE_CACHE: join(writes, "compiled")
  }
  return {
    folder: yield* files.real(join(own, "work")),
    writes,
    key,
    env: key === undefined ? env : {
      ...env,
      TMPDIR: yield* files.real(join(own, "temporary")),
      [keyVariable]: key,
      // On macOS any program of the user reads the environment that another one was started with, also from a sandbox. So
      // a server of Node gets its variables once it runs, and one of another language has the file
      NODE_OPTIONS: `--require=${JSON.stringify(loader)}`
    }
  } satisfies Room
})

/** When its session ends. The package stays for the next one. */
export const leaveRoom = Effect.fnUntraced(function*(server: ToolServer, session: string) {
  if (server.isOwn) return
  const files = yield* Files
  for (const hasKey of [true, false]) yield* files.remove(join(yield* placeOf(server, hasKey), session))
})

/** No name of a session begins like this. */
const ofProbe = "probe-"
/** A probe takes minutes, so the folder of an older one is of somebody who was killed. */
const longestProbeHours = 1

/**
 * Of who only asks, until the scope closes. Each one has its own: dsh and a shell may ask at once, and a server that starts
 * takes away what it finds of the last one.
 */
export const probeRoom = Effect.fnUntraced(function*(server: ToolServer) {
  const files = yield* Files
  const room = yield* Effect.acquireRelease(
    roomOf(server, { probe: `${ofProbe}${randomUUID()}` }),
    ({ folder }) => files.remove(dirname(folder)).pipe(Effect.ignore({ log: "Warn" }))
  )
  const old = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { hours: longestProbeHours }))
  for (const name of yield* files.list(room.writes)) {
    if (!name.startsWith(ofProbe)) continue
    const info = yield* files.info(join(room.writes, name))
    if (info !== undefined && info.modifiedAt < old) yield* files.remove(join(room.writes, name)).pipe(Effect.ignore({ log: "Warn" }))
  }
  return room
})

const quoted = (text: string) => `"${text.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"")}"`

/**
 * The command that the sandbox made, with that file open in it. In both systems what comes last wins, and the keys are closed
 * by a rule before this one. A sandbox that is not known is left as it is, and then the server cannot read it, and says so.
 */
export const openTo = ([program, ...args]: ServerCommand, { key }: Pick<Room, "key">): ServerCommand => {
  const end = args.indexOf("--")
  if (key === undefined || end === -1) return [program, ...args]
  if (basename(program) === "sandbox-exec" && args[0] === "-p" && end === 2) {
    return [program, "-p", `${args[1]!} (allow file-read* (literal ${quoted(key)}))`, ...args.slice(end)]
  }
  if (basename(program) === "bwrap") return [program, ...args.slice(0, end), "--ro-bind", key, key, ...args.slice(end)]
  return [program, ...args]
}
