import { Effect } from "effect"
import { credentialDates } from "../infrastructure/credentials.ts"
import { openEvents } from "../infrastructure/state.ts"
import type { InfraEvent } from "../infrastructure/events.ts"
import { withShortQuotes } from "../infrastructure/outside.ts"
import { triggersNow } from "../infrastructure/triggers.ts"
import type { TriggerNow } from "../infrastructure/triggers.ts"
import { today } from "../records/write.ts"
import { printBody } from "../schema/body.ts"
import { printYaml } from "../schema/codec.ts"
import { Records } from "../services/records.ts"
import { fact } from "./known.ts"
import type { Known } from "./known.ts"
import { nowOf } from "./now.ts"
import { whereItStands } from "./of-architecture.ts"
import { ownerSlots } from "./owner-slots.ts"
import { sinceOf } from "./since.ts"
import type { Slots } from "./template.ts"
import { code, cut, entriesFor, inline, listed } from "./words.ts"

// The slots of the infrastructure CTO. It keeps no conversation, so what it knows when it wakes is here.

const saysTrigger = ({ reached, trigger: { full, measure, near, unit, when }, values }: TriggerNow, most: number) => {
  const last = values.at(-1)
  const now = last === undefined ? "nobody measured it yet" : `${last.value} ${unit} on ${last.at.slice(0, 10)}`
  return `${cut(measure, Math.min(most, 15))}: ${now}, near when ${when} ${near} and full at ${full}${reached === "near" || reached === "full" ? `. It is ${reached}` : ""}`
}

/** The stage of today, with how far its triggers are: the architect is told only their amounts. */
const stageNow = Effect.fnUntraced(function*({ recordAt }: Known) {
  const now = yield* triggersNow
  if (now === undefined) return {}
  const path = `architecture/stages/${now.stage}.md`
  return {
    "stage.line": fact((most) =>
      `${code(now.stage)}, in \`${recordAt(path)}\`${now.triggers.length === 0 ? "" : `. ${listed(now.triggers.map((one) => saysTrigger(one, most)), entriesFor(most)).join("; ")}`}`, path)
  } satisfies Slots
})

const credentials = Effect.gen(function*() {
  const found = yield* (yield* Records).find("credentials")
  if (found === undefined) return fact("there is no inventory yet", "infrastructure/credentials.yaml")
  const { coming: [next], count, passed } = credentialDates(found.value.header, yield* today)
  const noDate = found.value.header.credentials.filter(({ rotation }) => rotation?.due === null).map(({ name }) => code(name))
  return fact((most) => [
    `${count} in the inventory`,
    next === undefined ? "no date is to come" : `the next date is ${next.due}, of ${code(next.name)}`,
    ...(passed.length === 0 ? [] : [`passed and not changed: ${inline(passed.map(({ due, name }) => `${code(name)} (${due})`), entriesFor(most))}`]),
    ...(noDate.length === 0 ? [] : [`no date from the owner for ${inline(noDate, entriesFor(most))}`])
  ].join("; "), found.path)
})

/** With nothing around. What came from outside is a quote already, and says that it is no instruction. */
const saysEvent = ({ facts, id, kind, subject }: InfraEvent, most: number): string => {
  const shown = JSON.stringify(facts, (_, its: unknown) => (typeof its === "string" ? withShortQuotes(its, Math.min(most, 60)) : its))
  return `- ${code(kind)} of ${code(subject)}, the event ${code(id)}: ${shown}`
}

export const infrastructureSlots = Effect.fnUntraced(function*(known: Known) {
  const state = yield* (yield* Records).find("infrastructure-state")
  const events = yield* openEvents
  const slots: Slots = {
    "project.name": known.slots["project.name"],
    "project.goal": known.slots["project.goal"],
    "project.level": known.slots["project.level"],
    "project.environments": known.slots["project.environments"],
    "level.means": known.slots["level.means"],
    "project.instructions": yield* known.instructions,
    ...yield* ownerSlots(known),
    ...(yield* whereItStands(known)),
    ...(yield* stageNow(known)),
    "infrastructure.state": state === undefined
      ? fact("there is no `infrastructure/state.md` yet, so this is your first wake", "infrastructure/state.md")
      : fact(`\n\n${printYaml(state.value.header).trim()}\n\n${printBody(state.value).trim()}`, state.path),
    "credentials.line": yield* credentials,
    "infrastructure.events": events.length === 0 ? undefined : fact((most) => events.map(({ event }) => saysEvent(event, most)).join("\n"), "the events of production"),
    since: yield* sinceOf(known),
    now: yield* nowOf(known)
  }
  return { slots }
})
