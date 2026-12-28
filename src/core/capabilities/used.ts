import { DateTime, Effect, Option } from "effect"
import { readGuides } from "../guidance/assets.ts"
import type { ChangeKind, Day, TeamRole } from "../schema/ids.ts"
import type { UsedCapability } from "../services/capabilities.ts"
import { Platform } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { callsOf, logsOf } from "./log.ts"
import type { ToolCall } from "./log.ts"
import { serversOf } from "./servers.ts"

/** What a call used, and how many of each. */
const usesOf = ({ researchers, skill, tool }: ToolCall): ReadonlyArray<readonly [name: string, times: number]> => [
  [skill === undefined ? tool : `skill/${skill}`, 1],
  ...(researchers === 0 ? [] : [["researcher", researchers] as const])
]

/** The hour of the owner's computer at which a day starts, in milliseconds. */
const startOf = Effect.fnUntraced(function*(day: Day) {
  const platform = yield* Effect.serviceOption(Platform)
  const zone = Option.isNone(platform) ? "UTC" : yield* platform.value.timeZone
  return DateTime.toEpochMillis(DateTime.makeZonedUnsafe(`${day}T00:00:00`, { timeZone: zone, adjustForTimeZone: true }))
})

interface Group {
  readonly role: TeamRole
  readonly kind: ChangeKind | null
  readonly sessions: Array<ReadonlyArray<ToolCall>>
}

/**
 * Which guides were opened, which tools were called and how many `researcher`s were asked for, by role and kind of change,
 * from dsh's own log. A guide that a role may open, and a service that the project gives it, have 0 when nobody used them.
 */
export const countUsed = Effect.fnUntraced(function*(since?: Day) {
  const from = since === undefined ? 0 : yield* startOf(since)
  const store = yield* Store
  const logs = yield* logsOf
  const kinds = new Map((yield* store.rows("change")).map(({ kind, name }) => [name, kind]))
  const groups = new Map<string, Group>()
  for (const { change, dsh_session, role } of yield* store.rows("session")) {
    const log = dsh_session === null ? undefined : logs.get(dsh_session)
    const calls = log === undefined ? [] : yield* callsOf(log, from)
    // One that did nothing in those days says nothing of what it could have used
    if (calls.length === 0) continue
    const kind = change === null ? null : kinds.get(change) ?? null
    const group = groups.get(`${role} ${kind}`) ?? { role, kind, sessions: [] }
    group.sessions.push(calls)
    groups.set(`${role} ${kind}`, group)
  }

  const byRole = yield* readGuides()
  const servers = serversOf((yield* (yield* Records).get("project")).value.header.capabilities)
  const all = [...groups.values()].flatMap(({ kind, role, sessions }) => {
    const times = new Map<string, number>()
    const inSessions = new Map<string, number>()
    for (const calls of sessions) {
      const uses = calls.flatMap(usesOf)
      for (const [name, count] of uses) times.set(name, (times.get(name) ?? 0) + count)
      for (const name of new Set(uses.map(([name]) => name))) inSessions.set(name, (inSessions.get(name) ?? 0) + 1)
    }
    // A review with no change is the one of an architecture
    const guides = byRole[role === "reviewer" && kind === null ? "architecture-reviewer" : role]
    const unused = [
      ...[...new Set(guides)].map((id) => `skill/${id}`).filter((name) => !times.has(name)),
      ...servers.filter((one) => one.roles.includes(role)).map(({ name }) => `mcp__${name}`)
        .filter((prefix) => ![...times.keys()].some((name) => name.startsWith(`${prefix}__`)))
    ]
    return [...times.keys(), ...unused].map((name): UsedCapability => ({
      role,
      kind,
      name,
      sessions: inSessions.get(name) ?? 0,
      times: times.get(name) ?? 0,
      of: sessions.length
    }))
  })
  return all.toSorted((a, b) =>
    a.role.localeCompare(b.role) || String(a.kind).localeCompare(String(b.kind)) || b.times - a.times || a.name.localeCompare(b.name))
})
