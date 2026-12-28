import { Effect } from "effect"
import { join } from "node:path"
import { Place } from "../../core/program/place.ts"
import { holdLock } from "../../core/records/lock.ts"
import { machineLock, readMachineFile } from "../../core/records/machine-files.ts"
import { recordsBranch } from "../../core/records/places.ts"
import { makePush } from "../../core/records/push.ts"
import { isNoteOfRemote } from "../../core/records/push-changes.ts"
import { printYamlFile, yamlFiles } from "../../core/schema/machine/index.ts"
import { Files, Git } from "../../core/services/platform.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { Workspaces } from "../../core/services/workspaces.ts"
import { isOfReview, workspacesIn } from "../../core/workspaces/names.ts"
import { endLeft } from "../../dsh/supervisor/outside/left.ts"
import { quiet } from "../../dsh/supervisor/outside/supervise.ts"
import { isPauseOfRetire, modeWanted, wantMode, wantPauseOfRetire } from "../../dsh/supervisor/wanted.ts"
import { namesIn } from "../cleanup/old.ts"
import { finishIntents } from "../rebuild/intents.ts"
import { alone } from "../setup/alone.ts"
import { readReceipt } from "../setup/receipt.ts"
import { isThere } from "../setup/remove.ts"
import { letEnd, removeService, serviceName } from "../setup/services.ts"
import { refuseOpenChange, refuseUnlessItMayEnd } from "./may-end.ts"

// `mstack retire`. Each step can be done again, and the one that takes the project out of `projects.yaml` goes last: who is
// killed before it calls this again, and the rest is already so.

export interface Line {
  readonly what: string
  readonly where: string
}

/** Of this one, or of one that was killed in its pause: then nobody else asked for it, and the team was at work. */
const goOn = Effect.flatMap(isPauseOfRetire, (is) => is ? wantMode("run") : Effect.void)

/** Quiet first, and then it looks again: the team may have opened a change meanwhile, and then all goes on as it was. */
const stopTeam = Effect.gen(function*() {
  if ((yield* modeWanted) === "run" || (yield* isPauseOfRetire)) {
    yield* quiet("pause", wantPauseOfRetire)
    yield* refuseOpenChange.pipe(Effect.tapError(() => goOn))
  }
  yield* quiet("stop")
})

/** What each role had with no commit. A folder that cannot be saved is said: it stays where it is, as all of them. */
const saveFolders = Effect.fnUntraced(function*(project: string) {
  const files = yield* Files
  const workspaces = yield* Workspaces
  const all = workspacesIn(project)
  const left: Array<Line> = []
  for (const name of yield* namesIn(all)) {
    const folder = join(all, name)
    if (/^(\.|check-)/.test(name) || isOfReview(name) || (yield* files.info(folder))?.kind !== "folder") continue
    if ((yield* namesIn(folder)).length === 0) continue
    yield* workspaces.save(name, folder).pipe(
      Effect.catch((error) => Effect.sync(() => void left.push({ what: `not saved, ${name}`, where: `${folder}: ${error.message}` })))
    )
  }
  return left
})

const takeOut = Effect.fnUntraced(function*(project: string) {
  const { mstackHome } = yield* Place
  const path = join(mstackHome, yamlFiles.projects.name)
  yield* holdLock(machineLock(mstackHome, yamlFiles.projects))
  const now = yield* readMachineFile(path, yamlFiles.projects)
  if (now === undefined) return
  const files = yield* Files
  const isOther = yield* Effect.forEach(now.projects, (one) =>
    one.host !== null ? Effect.succeed(true) : files.real(one.path).pipe(Effect.orElseSucceed(() => one.path), Effect.map((real) => real !== project)))
  if (!isOther.includes(false)) return
  const next = { ...now, projects: now.projects.filter((_, at) => isOther[at]) }
  yield* files.write(path, yield* Effect.fromResult(printYamlFile(yamlFiles.projects, next)))
}, Effect.scoped)

const whereAll = Effect.gen(function*() {
  const { controller, path } = yield* (yield* Place).project
  const git = yield* Git
  const saved = (yield* git.refs(path, "refs/mstack/")).filter(({ ref }) => !isNoteOfRemote(ref))
  const costs = yield* (yield* Records).find("costs")
  return [
    { what: "the product", where: path },
    { what: "the records", where: `the branch ${recordsBranch} of ${path}` },
    { what: "the work that was saved", where: saved.length === 0 ? "there was none apart from the branches" : `${saved.length} refs below refs/mstack of ${path}` },
    { what: "the store, the conversations and the logs", where: join(path, ".mstack") },
    ...(controller === undefined ? [] : [{ what: "the folder of its controller", where: controller }]),
    ...(costs?.value.header.services ?? []).flatMap(({ account, how_to_close, name, paid_by_month }) =>
      how_to_close === null ? [] : [{ what: `to close by the owner, ${name}`, where: `${how_to_close}. USD ${paid_by_month} each month, of the account ${account}` }])
  ] satisfies ReadonlyArray<Line>
})

export const retire = Effect.gen(function*() {
  const place = yield* (yield* Place).project
  yield* refuseUnlessItMayEnd.pipe(Effect.tapError(() => goOn))
  yield* stopTeam
  yield* endLeft(place.path)
  yield* finishIntents(yield* Store)
  const left = yield* saveFolders(place.path)
  // It goes on when this ends
  yield* yield* makePush(place.path)

  const name = serviceName(place)
  yield* alone(Effect.gen(function*() {
    if (!(yield* isThere(name, yield* readReceipt))) return
    yield* letEnd(name, place.path)
    yield* removeService(name)
  }))
  const lines = yield* whereAll
  yield* takeOut(place.path)
  return [...left, ...lines]
}).pipe(Effect.scoped)
