import { DateTime, Effect, Layer, Semaphore } from "effect"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { teamRoles, Time } from "../schema/ids.ts"
import type { TeamRole } from "../schema/ids.ts"
import type { Need } from "../services/capabilities.ts"
import { Capabilities } from "../services/capabilities.ts"
import { FileFailed, Files, Platform, Processes } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { Sandbox } from "../services/tree.ts"
import { askServer, refuseServer } from "./ask.ts"
import { InstalledDsh } from "./host.ts"
import { keepServer, keyOf, readRole, readServer } from "./kept.ts"
import { mustHave } from "./must.ts"
import { rowsOf } from "./rows.ts"
import { serversOf } from "./servers.ts"
import type { ToolServer } from "./servers.ts"
import { countUsed } from "./used.ts"

export { flagLacking } from "./flag.ts"
export { InstalledDsh } from "./host.ts"
export { keepRole, keepServer, readRole, readServer } from "./kept.ts"
export { lacking, mustHave } from "./must.ts"
export { leaveRoom, openTo, probeRoom, roomOf } from "./room.ts"
export type { Room } from "./room.ts"
export { serversOf } from "./servers.ts"
export type { ToolServer } from "./servers.ts"
export { countUsed } from "./used.ts"

/** One that did not work is asked again after this: what it lacked may be there now. */
const restMinutes = 60

const said = <E extends { readonly message: string }>(error: E) =>
  error instanceof Unavailable || error instanceof FileFailed ? error : new Unavailable({ needs: "what the roles can do", says: error.message })

const make = Effect.gen(function*() {
  const { version: dsh } = yield* InstalledDsh
  const services = yield* Effect.context<Files | Place | Processes | Records | Sandbox | Store>()
  /** Two that ask at once would start each program twice. */
  const oneAtOnce = yield* Semaphore.make(1)

  const isFresh = Effect.fnUntraced(function*(server: ToolServer) {
    const kept = yield* readServer(server)
    if (kept === undefined || kept.key !== (yield* keyOf(server, kept.drives))) return undefined
    const asked = DateTime.makeUnsafe(kept.asked_at)
    return kept.there || DateTime.isLessThan(yield* DateTime.now, DateTime.add(asked, { minutes: restMinutes })) ? kept : undefined
  })
  const answerOf = Effect.fnUntraced(function*(server: ToolServer, isAgain: boolean) {
    if (server.wrong !== undefined) {
      const its = yield* refuseServer(server)
      // The name of a service may be anything, and then it is no name of a file
      if (server.need !== "mcp") yield* keepServer(server, its)
      return [server, its] as const
    }
    const kept = isAgain ? undefined : yield* isFresh(server)
    if (kept !== undefined) return [server, kept] as const
    const its = yield* askServer(server)
    yield* keepServer(server, its)
    return [server, its] as const
  })

  const all = Effect.fnUntraced(function*(isAgain: boolean) {
    const records = yield* Records
    const project = (yield* records.get("project")).value.header
    const ofRole = mustHave(yield* records.mstackYaml())
    // Only a project that began with this mstack has the product role
    const must = (role: TeamRole) => role === "product" && project.started_on === undefined ? new Set<Need>() : ofRole(role)
    const servers = yield* Effect.forEach(serversOf(project.capabilities), (one) => answerOf(one, isAgain), { concurrency: 2 })
    const now = Time.make(DateTime.formatIso(yield* DateTime.now))
    return (yield* Effect.forEach(teamRoles, (role) =>
      Effect.map(readRole(role), (kept) => rowsOf(role, { project, now, dsh, servers, role: kept, must: must(role) })))).flat()
  }, oneAtOnce.withPermits(1), Effect.provideContext(services))

  return Capabilities.of({
    known: Effect.mapError(all(false), said),
    probe: Effect.mapError(all(true), said),
    used: (since) => countUsed(since).pipe(Effect.provideContext(services), Effect.mapError(said))
  })
})

/** What each role can really do, asked to what gives it. */
export const layerCapabilities: Layer.Layer<Capabilities, never, Files | InstalledDsh | Place | Processes | Records | Sandbox | Store> = Layer.effect(Capabilities, make)
