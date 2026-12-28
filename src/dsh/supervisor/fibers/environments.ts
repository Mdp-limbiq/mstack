import { DateTime, Effect, Schedule, Schema } from "effect"
import { raiseFlag } from "../../../core/duties/state/raise-flag.ts"
import { tellOwner } from "../../../core/duties/state/tell-owner.ts"
import { closeToolsHere, credentialDates, inventoryOf } from "../../../core/infrastructure/credentials.ts"
import { startedWithProduction } from "../../../core/infrastructure/environment.ts"
import type { StartedWith } from "../../../core/infrastructure/environment.ts"
import { answersFor, eventId } from "../../../core/infrastructure/events.ts"
import type { InfraEvent } from "../../../core/infrastructure/events.ts"
import { setUpInfrastructure } from "../../../core/infrastructure/set-up.ts"
import { sayFound, secretsOfCommit, secretsOfFolder } from "../../../core/infrastructure/scan.ts"
import type { FoundInFile } from "../../../core/infrastructure/scan.ts"
import { bringEvents, eventsOfRecords } from "../../../core/infrastructure/state.ts"
import { Place } from "../../../core/program/place.ts"
import { today } from "../../../core/records/write.ts"
import { ChangeName } from "../../../core/schema/ids.ts"
import type { InfraFacts } from "../../../core/schema/infra-events.ts"
import { infrastructureLine } from "../../../core/schema/records/project.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Files } from "../../../core/services/platform.ts"
import { Records } from "../../../core/services/records.ts"
import { Store } from "../../../core/services/store.ts"
import { Tree } from "../../../core/services/tree.ts"
import { isOfReview, makingPrefix, workspacesIn } from "../../../core/workspaces/names.ts"
import { Dsh } from "../../roles/dsh.ts"
import type { Host } from "../host.ts"
import { textsForOwner } from "../owner.ts"
import { ctoAbove } from "../task.ts"

// "The canary" in 20-architecture.md. What no sandbox closes is looked for from outside of it, when the supervisor starts and
// at least hourly after that.

const testKeys = Effect.gen(function*() {
  return (yield* inventoryOf(yield* (yield* Place).project))?.test_keys ?? null
})

/** What it is one of says that it is the same leak, and `where` never has the value. */
const leaked = (subject: string, what: ReadonlyArray<string>, where: InfraFacts<"leak.detected">["where"]): InfraEvent =>
  ({ kind: "leak.detected", id: eventId("leak.detected", subject, what), subject, facts: { where } })

/** The same program with the same name is said once a day, however many times it starts. */
const tellStarted = Effect.fnUntraced(function*({ program, variable }: StartedWith) {
  const day = yield* today
  const name = `${variable}-in-${program}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
  yield* tellOwner({ kind: "stopped", name: `credential-${name}`, since: Date.parse(day), ...(yield* textsForOwner).startedWith({ program, variable }) })
  // On a Mac any program of the same user can read it there, a role too
  yield* bringEvents([leaked(variable, ["environment", program, day], [`The environment of ${program}, a program of the owner's user, that every role can read. The owner has a notice with its name`])])
})

const programs = Effect.gen(function*() {
  yield* Effect.forEach(yield* startedWithProduction(yield* (yield* Place).project), tellStarted, { discard: true })
})

const whatToDo = (keys: string | null) =>
  `Every role can read it. Take it out: the product reads its secrets by name, and a test key goes ${keys === null ? "in the one file that `test_keys` of the inventory names" : `in ${keys}`}. If it was real, follow \`runbooks/leak.md\`.`

/** What each file has. With the marks of its lines a flag is of those keys: another one in the same file is another leak. */
const byFile = (found: ReadonlyArray<FoundInFile>) =>
  [...Map.groupBy(found, ({ path }) => path)].map(([path, its]) => ({ path, its, marks: [...new Set(its.map(({ mark }) => mark))].sort() }))

/** Nobody knows of which credential it is one, so its event says the place. */
const tellFound = (place: string, found: ReadonlyArray<FoundInFile>, keys: string | null) =>
  bringEvents(byFile(found).map(({ its, marks, path }) =>
    leaked("unknown", [place, path, ...marks], [`In ${place}, ${sayFound(its)}`, whatToDo(keys)])))

const inWorkspace = Effect.fnUntraced(function*(name: string, found: ReadonlyArray<FoundInFile>, keys: string | null) {
  if (found.length === 0) return
  const store = yield* Store
  const change = Schema.is(ChangeName)(name) ? yield* store.row("change", { name }) : undefined
  yield* tellFound(change === undefined ? `the folder of ${name.replace(/^_/, "")}` : `the folder of the change ${name}`, found, keys)
  if (change === undefined) return
  // Who works there takes it out, and its CTO sees to it
  const to = yield* ctoAbove(change.writer)
  yield* Effect.forEach(byFile(found), ({ its, marks, path }) =>
    raiseFlag(store, {
      facts: ["secret", name, path, ...marks],
      subject: change.name,
      text: `In the folder of the change ${name}, ${sayFound(its)}. ${whatToDo(keys)}`,
      ...(to === undefined ? {} : { to })
    }), { discard: true })
})

const workspaces = Effect.gen(function*() {
  const { path } = yield* (yield* Place).project
  const files = yield* Files
  const keys = yield* testKeys
  const { base } = yield* (yield* Records).mstackYaml()
  const all = workspacesIn(path)
  const names = (yield* files.info(all)) === undefined ? [] : yield* files.list(all)
  yield* Effect.forEach(names.filter((name) => !isOfReview(name) && !name.startsWith(".") && !name.startsWith(makingPrefix)), (name) =>
    // One that is being taken away, or that lost its git, is of `repair`
    secretsOfFolder(`${all}/${name}`, { base, testKeys: keys }).pipe(
      Effect.flatMap((found) => inWorkspace(name, found, keys)),
      Effect.catchTag("Unavailable", (error) => Effect.logWarning(`nobody looked for keys in the folder ${name}: ${error.message}`))
    ), { discard: true })
})

const ofBase = Effect.gen(function*() {
  const { path } = yield* (yield* Place).project
  const keys = yield* testKeys
  yield* tellFound("the base", yield* secretsOfCommit(path, yield* (yield* Tree).base, keys), keys)
})

/** The event of that day asks for it first. The flag is for one that was answered, and whose date is still the same. */
const dates = Effect.gen(function*() {
  const inventory = yield* inventoryOf(yield* (yield* Place).project)
  if (inventory === undefined) return
  const store = yield* Store
  const asked = new Set((yield* store.rows("infra_event", { kind: "credential.due", answered_at: null })).map(({ subject }) => subject))
  const passed = credentialDates(inventory, yield* today).passed.filter(({ name }) => !asked.has(name))
  yield* Effect.forEach(passed, ({ due, name }) =>
    raiseFlag(store, {
      facts: ["credential-date", name, due],
      subject: infrastructureLine,
      to: answersFor,
      text: `${name} had to be changed by ${due}, and the inventory of credentials still has that date. Change it as its \`rotation.how\` says, and write the next date in \`infrastructure/credentials.yaml\`. \`mstack status\` says it until then.`
    }), { discard: true })
})

/** For a project of before this release, and for what an inventory says that no `record put` brought. */
const setUp = Effect.gen(function*() {
  yield* setUpInfrastructure(yield* today)
  yield* closeToolsHere
})

/** Each part on its own, so that one that cannot be done leaves the others done. */
export const pass = Effect.gen(function*() {
  const { logger } = yield* Dsh
  const parts = { "what every project has of infrastructure": setUp, "what the records ask of infrastructure": eventsOfRecords, "the programs of the owner": programs, "the folders of the roles": workspaces, "the base": ofBase, "the dates of the credentials": dates }
  for (const [what, part] of Object.entries(parts)) {
    yield* Effect.catch(part as Effect.Effect<void, { readonly message: string }, Effect.Services<typeof part>>, (error) =>
      Effect.gen(function*() {
        logger.error(`nobody looked at ${what}: ${error.message}`)
        const day = DateTime.formatIso(yield* DateTime.now).slice(0, 10)
        yield* raiseFlag(yield* Store, {
          facts: ["environments", what, day],
          subject: infrastructureLine,
          to: answersFor,
          text: `The supervisor could not look at ${what}, where a credential could have leaked: ${error.message}\n\nIt tries again within the hour.`
        })
      }))
  }
})

export default fiber<Host>({
  name: "environments",
  holds: "looking for credentials where a role could read them",
  // A key that leaked goes on being one while nobody works
  while_paused: true,
  every: (hours) => Schedule.spaced(hours.environment_minutes * 60_000),
  run: pass
})
