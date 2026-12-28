import type { Context as Cordis } from "@deepseek-ai/cordis"
import * as McpClient from "@deepseek-ai/dsh-mcp-client"
import { DateTime, Effect, Layer } from "effect"
import { createRequire } from "node:module"
import { InstalledDsh, keepRole, keepServer, leaveRoom, openTo, readRole, readServer, roomOf, serversOf } from "../../core/capabilities/index.ts"
import type { Room, ToolServer } from "../../core/capabilities/index.ts"
import type { TeamRole } from "../../core/schema/ids.ts"
import { Time } from "../../core/schema/ids.ts"
import type { Need } from "../../core/services/capabilities.ts"
import { roleRow } from "../../core/schema/records/project.ts"
import type { Place } from "../../core/program/place.ts"
import { Capabilities } from "../../core/services/capabilities.ts"
import type { SessionPlan } from "../../core/services/host.ts"
import type { Files, Processes } from "../../core/services/platform.ts"
import { Records } from "../../core/services/records.ts"
import type { MachineStore } from "../../core/services/store.ts"
import { closedCommand } from "../isolation/server.ts"
import { deviceOf, deviceVariable } from "./mcp/device.ts"
import type { OpenSessions } from "./open.ts"
import { take } from "./uses.ts"

// The tools that dsh does not bring, as servers of its client of MCP. Each session has its own, in the sandbox of its
// shell, from when it opens until it closes.

export interface Mounted extends ToolServer {
  readonly room: Room
}

/** The ones of a role that work. The brief of a session says what it has before it opens, so both come from here. */
export const serversFor = Effect.fnUntraced(function*(role: TeamRole) {
  const { capabilities } = (yield* (yield* Records).get("project")).value.header
  const servers = serversOf(capabilities).filter(({ roles, wrong }) => wrong === undefined && roles.includes(role))
  if (servers.length === 0) return []
  // Asks whoever nobody asked, or that changed
  yield* (yield* Capabilities).known
  const all = yield* Effect.forEach(servers, (one) => Effect.map(readServer(one), (kept) => [one, kept?.there === true] as const))
  return all.filter(([, isThere]) => isThere).map(([one]) => one)
})

export const withRooms = (servers: ReadonlyArray<ToolServer>, plan: Pick<SessionPlan, "folder" | "session">) =>
  Effect.forEach(servers, (one) => Effect.map(roomOf(one, plan), (room): Mounted => ({ ...one, room })))

export const leaveRooms = (servers: ReadonlyArray<ToolServer>, session: string) =>
  Effect.forEach(servers, (one) => leaveRoom(one, session), { discard: true })

/** The server of a tool, by the name that dsh gives it. */
export const serverOf = (servers: ReadonlyArray<ToolServer>, tool: string) => servers.find(({ name }) => tool.startsWith(`mcp__${name}__`))

/** What the tools of MCP give to a session. */
export const needsOf = (servers: ReadonlyArray<ToolServer>, tools: ReadonlyArray<string>): ReadonlyArray<Need> =>
  servers.filter((one) => tools.some((tool) => serverOf([one], tool) !== undefined)).map(({ need }) => need)

/** One that did not start for a session. The next one is told that it does not have it. */
export class ServerFailed extends Error {
  readonly server: ToolServer
  constructor(server: ToolServer, cause: unknown) {
    const reasons: Array<string> = []
    for (let one = cause; one instanceof Error; one = one.cause) reasons.push(one.message)
    super(`its brief says that it has \`${server.name}\`, and it did not start: ${reasons.join(": ")}`)
    this.server = server
  }
}

/** In the context of its agent, so they end with it. */
export const mount = async (
  dsh: Cordis,
  its: Cordis,
  session: SessionPlan["session"],
  servers: ReadonlyArray<Mounted>,
  mark: Readonly<Record<string, string>>
): Promise<void> => {
  // One after the other: the order of the tools is part of what the provider keeps of a conversation
  for (const server of servers) {
    const { env, folder, writes } = server.room
    try {
      const closed = await closedCommand(dsh.sandbox, server.command, writes)
      const [command, ...args] = openTo([closed.command, ...closed.args], server.room)
      await its.plugin(McpClient, McpClient.Config({
        transport: "stdio",
        serverName: server.name,
        command,
        args,
        cwd: folder,
        env: { ...env, ...mark, ...(server.need === "ios-simulator" ? { [deviceVariable]: deviceOf(session) } : {}) },
        failOnStartupError: true
      }))
    } catch (error) {
      throw new ServerFailed(server, error)
    }
  }
}

const now = Effect.map(DateTime.now, (one) => Time.make(DateTime.formatIso(one)))

export const keepFailure = Effect.fnUntraced(function*({ message, server }: ServerFailed) {
  const kept = yield* readServer(server)
  if (kept === undefined) return
  yield* keepServer(server, { ...kept, there: false, says: `it worked when it was tried, and not for a session: ${message}`, asked_at: yield* now })
})

const version = (createRequire(import.meta.url)("@deepseek-ai/dsh/package.json") as { readonly version: string }).version
export const layerInstalledDsh = Layer.succeed(InstalledDsh, InstalledDsh.of({ version }))
const isDsh: ReadonlySet<Need> = new Set(["subagents", "web", "image-input"])

/** What dsh gives to a role with the model of its table, for `mstack capabilities`. */
export const keepAsked = Effect.fnUntraced(function*({ model, role }: Pick<SessionPlan, "model" | "role">, has: ReadonlySet<Need>) {
  // With another one for a kind of change it says nothing of the role
  if (roleRow((yield* (yield* Records).get("project")).value.header, role)?.model !== model) return
  const its = [...has].filter((need) => isDsh.has(need)).toSorted()
  const kept = yield* readRole(role)
  if (kept?.model === model && kept.version === version && kept.has.join() === its.join()) return
  yield* keepRole({ role, model, version, has: its, asked_at: yield* now })
})

/** What there is only some of in the computer is taken with the first tool that needs it. */
export const listenToTools = (
  dsh: Cordis,
  open: OpenSessions,
  run: <A, E>(effect: Effect.Effect<A, E, Files | MachineStore | Place | Processes>) => Promise<A>
) => {
  dsh.on("tools/pre-execute", async ({ agent, name }, next) => {
    const one = agent === undefined ? undefined : open.get(agent.id)
    const server = one === undefined ? undefined : serverOf(one.servers, name)
    if (one === undefined || server?.slots === undefined) return next()
    const told = await run(take(one.plan.session, server)).catch((error: unknown) => `It could not be started: ${error instanceof Error ? error.message : String(error)}`)
    return told === undefined ? next() : { kind: "deny", reason: told }
  })
}
