import { Effect, Schema } from "effect"
import { Address } from "../schema/address.ts"
import type { ItemId, Line } from "../schema/ids.ts"
import type { Architecture, ArchitectureKind } from "../schema/records/architecture.ts"
import { StageId } from "../schema/records/architecture-stage.ts"
import { dangerOf } from "../schema/records/mstack-yaml.ts"
import { ctoOfLine, infrastructureLine } from "../schema/records/project.ts"
import { Records } from "../services/records.ts"
import { evidenceNames } from "./evidence.ts"
import { thatMeet } from "../stages/facts/paths.ts"

// Who decides an architecture. What is of infrastructure goes to its CTO, whoever asks.

export const infrastructureCto = Address.make("infrastructure-cto")
const generalCto = Address.make("general-cto")

/** A flag of these is of its CTO: the line, what came from production, a stage or one of its triggers. */
export const isOfInfrastructure = (subject: string): boolean =>
  subject === infrastructureLine || (evidenceNames as ReadonlyArray<string>).includes(subject) || Schema.is(StageId)(subject.split("/")[0])

type Routed = Pick<Architecture, "asked_by" | "decided_by">

/** One that was asked for before there was a route is of who asked. */
export const deciderOf = ({ asked_by, decided_by }: Pick<Routed, "asked_by" | "decided_by">): Address => decided_by ?? asked_by

export interface Asking {
  readonly kind: ArchitectureKind
  readonly items: ReadonlyArray<ItemId>
}

/** The route identifies the responsible CTO as soon as the architecture is asked for. */
export const routeOf = Effect.fnUntraced(function*({ items, kind }: Asking, by: Address) {
  if (kind === "target") return generalCto
  if (kind === "stage") return infrastructureCto
  if (items.length === 0) return by
  const records = yield* Records
  const all = (yield* Effect.forEach(items, (id) => records.find("backlog", id))).flatMap((one) => (one === undefined ? [] : [one.value.header]))
  if (all.length > 0 && all.every(({ line }) => line === infrastructureLine)) return infrastructureCto
  const yaml = yield* records.mstackYaml()
  const danger = dangerOf(yaml)
  const lines = new Set<Line>()
  for (const { line, touches } of all) {
    if (touches === undefined || touches === "unknown") continue
    if (thatMeet(touches, yaml.danger_infrastructure ?? []).length > 0) return infrastructureCto
    if (thatMeet(touches, danger).length > 0) lines.add(line)
  }
  if (lines.size > 1) return generalCto
  const [line] = lines
  return line === undefined ? by : ctoOfLine((yield* records.get("project")).value.header, line)
})
