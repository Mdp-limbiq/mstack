import { Cause, Effect, Exit } from "effect"
import { Place } from "../../core/program/place.ts"
import { Misused, Unavailable } from "../../core/schema/errors.ts"
import { layerMachineStore } from "../../core/state/index.ts"
import { Files, Platform } from "../../core/services/platform.ts"
import { Stores } from "../../core/services/store.ts"
import { copyStores, isChanged, putBack, storeOf } from "./copies.ts"
import type { Replaced } from "./copies.ts"
import { inNpx } from "./here.ts"
import { Installed, releaseOfPath } from "./installed.ts"
import type { Release } from "./installed.ts"
import { holdComputer, holdIsolation, makeKeyFolders, nowText, putHooks, recordTools, startedRow } from "./install.ts"
import { row, texts } from "./look.ts"
import type { Row } from "./look.ts"
import { changeReceipt, readReceipt } from "./receipt.ts"
import type { Copy, Receipt, RunsWith, Wanted } from "./receipt.ts"
import { installRelease, keepRelease, tarballOf } from "./releases.ts"
import { installService, isAlive, isHere, letEnd, removeService, runsWithNow, serviceName, wantedOf, wasAlive } from "./services.ts"
import type { Served } from "./services.ts"

// `mstack setup --upgrade`, called with the release that comes. All the projects of the computer change
// together, and if one does not start, all go back.

interface Working {
  readonly name: string
  readonly path: string
  /** What somebody had asked of it. */
  readonly wanted: Wanted
  /** Its folder is there. Without it there is no store to change, and nobody that gives a sign of life. */
  readonly isHere: boolean
}

/**
 * Each one is asked to end, and waited for, together: their turns take the same minutes. One that fails does not cut the
 * others, and neither does who stops this in the middle: they go back when all have ended.
 */
const endAll = Effect.fnUntraced(function*(projects: ReadonlyArray<Working>) {
  const ends = yield* Effect.forEach(projects, (one) => Effect.exit(letEnd(serviceName(one), one.path)), { concurrency: "unbounded" })
  yield* Effect.forEach(ends, (end) => end, { discard: true })
  yield* (yield* Platform).stopService(serviceName(null))
}, Effect.uninterruptible)

/** The projects first, and the notifier when all are there. */
const inOrder = (projects: ReadonlyArray<Working>): ReadonlyArray<Served> => [...projects, null]

const programNow = Effect.fnUntraced(function*(version: string) {
  const now = yield* releaseOfPath
  if (now === undefined) return yield* new Unavailable({ needs: `mstack ${version}`, says: (yield* texts).upgrade.noPath })
  if (now.version === version) return now
  return yield* new Unavailable({ needs: `mstack ${version}`, says: `npm installed it, and \`mstack\` of the PATH is ${now.version}, in ${now.root}` })
})

/**
 * The projects that worked after an upgrade that was cut, and with which release. What they did may be in stores that the
 * release of before does not open, so there is no going back to that one: the one of before is now the one that they work with.
 */
const workedSince = Effect.fnUntraced(function*({ release, upgrade }: Receipt, projects: ReadonlyArray<Working>, installed: Release | undefined) {
  if (upgrade === null || installed?.version === release) return { names: [], version: release }
  const copyOf = (path: string) => upgrade.copies.find(({ store }) => store === storeOf(path))
  const alive = yield* Effect.filter(projects.filter(({ path }) => copyOf(path) !== undefined), ({ path }) => wasAlive(path, upgrade.since))
  // It was killed before it could write that npm had ended, and only the one that came changes a store
  const changed = yield* Effect.filter(alive, ({ path }) => isChanged(copyOf(path)!))
  const [worked, version] = upgrade.runs !== release ? [alive, upgrade.runs] : [changed, upgrade.to]
  return { names: worked.map(({ name }) => name), version }
})

interface Change {
  readonly from: string
  readonly projects: ReadonlyArray<Working>
  /** What the services had. */
  readonly runsWith: RunsWith | null
  /** Of this upgrade, and until it makes them, of one that was cut. */
  readonly kept: ReadonlyArray<Copy>
  /** Any that can start the services when npm cannot bring the one of before. The best one first. */
  readonly others: ReadonlyArray<Release>
}

/**
 * The stores, the release and the services of before. A part that fails does not leave the rest undone: with another
 * release, or with a store that did not go back, the projects still have to be running.
 */
const goBack = Effect.fnUntraced(function*({ from, kept, others, projects, runsWith }: Change) {
  const files = yield* Files
  const platform = yield* Platform
  const broke: Array<string> = []
  const replaced: Array<Replaced> = []
  const attempt = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.asVoid(work).pipe(Effect.catchCause((cause) => Effect.sync(() => void broke.push((Cause.squash(cause) as Error).message))))
  const current = releaseOfPath.pipe(Effect.orElseSucceed(() => undefined))

  // From here on nobody works with the one that came, also when this is killed before it says with which one they do
  yield* attempt(changeReceipt((receipt) => ({ ...receipt, upgrade: receipt.upgrade === null ? null : { ...receipt.upgrade, runs: from } })))
  // One that hangs ends when its service is taken out
  yield* Effect.forEach(inOrder(projects), (served) => attempt(platform.stopService(serviceName(served))), { discard: true })
  for (const one of kept) yield* attempt(Effect.tap(putBack(one), (its) => Effect.sync(() => void (its !== undefined && replaced.push(its)))))
  if ((yield* current)?.version !== from) {
    // npm says it did, and the PATH may still have another
    yield* attempt(Effect.andThen(Effect.flatMap(tarballOf(from), installRelease), programNow(from)))
  }
  yield* attempt(changeReceipt((receipt) => ({ ...receipt, release: from, runsWith })))
  // The checks have the PATH of the services, that is the one of before again
  yield* attempt(recordTools)
  const now = yield* current
  const found = yield* Effect.filter([...(now === undefined ? [] : [now]), ...others], ({ program }) =>
    files.info(program).pipe(Effect.map((info) => info !== undefined), Effect.orElseSucceed(() => false)))
  const release = found[0]
  const since = yield* nowText
  // What they do from now on is with this one, that may be the one that came
  yield* attempt(changeReceipt((receipt) => ({ ...receipt, upgrade: receipt.upgrade === null ? null : { ...receipt.upgrade, since, runs: release?.version ?? from } })))
  if (release !== undefined) yield* Effect.forEach(inOrder(projects), (served) => attempt(installService(served, release.program)), { discard: true })
  const alive = yield* Effect.forEach(projects, ({ isHere, path, wanted }) => wanted === "stop" || !isHere ? Effect.succeed(true) : isAlive(path, since), { concurrency: "unbounded" })
  if (broke.length === 0) yield* attempt(changeReceipt((receipt) => ({ ...receipt, upgrade: null })))
  return { broke, replaced, runs: release?.version, silent: projects.filter((_, at) => alive[at] !== true).map(({ name }) => name) }
})

/** What was in the stores that went back, for who has to look for it. */
const saysReplaced = (replaced: ReadonlyArray<Replaced>, began: string, from: string, to: string): ReadonlyArray<string> => {
  const old = replaced.filter(({ at }) => at < began)
  const ofNow = replaced.filter(({ at }) => at >= began)
  return [
    ...old.map(({ aside, at, store }) => `${store} is again as it was at ${at}, before an upgrade that was cut, because ${from} does not open the one that was there. That one, with all that was written since, is ${aside}`),
    ...(ofNow.length === 0 ? [] : [`What ${to} wrote while it was tried is in ${ofNow.map(({ aside }) => aside).join(", ")}`])
  ]
}

export const upgrade = Effect.gen(function*() {
  const files = yield* Files
  const { service, upgrade: says, what } = yield* texts
  const began = yield* nowText
  const place = yield* Place
  const { release } = yield* Installed
  const receipt = yield* readReceipt
  if (receipt === undefined || receipt.services.length === 0) {
    return yield* new Misused({ says: "there is no service of mstack on this computer. `mstack setup --install` puts it" })
  }

  const known = yield* place.projects
  const all = yield* Effect.forEach(
    receipt.services.flatMap(({ name, project }) => project === null ? [] : [{ name, project }]),
    ({ name, project }) =>
      Effect.gen(function*() {
        // The path of one whose folder is not there may be written in another way
        const its = known.find(({ path }) => path === project) ?? known.find((one) => serviceName(one) === name)
        return { name: its?.name ?? name, path: project, wanted: yield* wantedOf(project), isHere: yield* isHere(project), isKnown: its !== undefined }
      })
  )
  // Neither its folder is there nor this computer knows it: only its service is left
  const isLeft = ({ isHere, isKnown }: (typeof all)[number]) => !isHere && !isKnown
  const projects: ReadonlyArray<Working> = all.filter((one) => !isLeft(one))
  const here = projects.filter((one) => one.isHere)
  yield* holdComputer([place.mstackHome, ...here.map(({ path }) => path)])
  const rows: Array<Row> = [yield* makeKeyFolders, yield* holdIsolation]

  // ---- both ways, before anything stops
  const installed = yield* releaseOfPath
  const { names: worked, version } = yield* workedSince(receipt, here, installed)
  const from = worked.length > 0 ? version : receipt.release
  const isInstalled = installed !== undefined && installed.root === (yield* files.real(release.root))
  const wayBack = yield* tarballOf(from)
  if ((yield* files.info(wayBack)) === undefined) {
    if (installed?.version !== from) {
      return yield* new Unavailable({ needs: wayBack, says: `there is no way back to ${from}, so nothing was changed. Put its tarball there, and repeat this` })
    }
    yield* keepRelease(installed)
  }
  const next = isInstalled && from === release.version ? wayBack : yield* keepRelease(release)

  // ---- the change
  if (worked.length > 0) {
    yield* changeReceipt((one) => ({ ...one, release: from, upgrade: null }))
    rows.push(row(what.release, "note", says.worked(worked, receipt.release, from)))
  }
  for (const { name, path } of all.filter(isLeft)) {
    yield* removeService(name)
    rows.push(row(what.service(name), "removed", service.left(path)))
  }
  const older = worked.length > 0 ? [] : receipt.upgrade?.copies ?? []
  let folder = ""
  /** By this upgrade, and not by its way back. */
  const put: Array<Replaced> = []
  // The copy that npx made for this call never starts a service, also on the way back
  let change: Change = { from, projects, runsWith: receipt.runsWith, kept: older, others: [...(installed === undefined ? [] : [installed]), ...(inNpx(release.program) ? [] : [release])] }
  const work = Effect.gen(function*() {
    yield* endAll(projects)
    const name = `${(yield* nowText).replace(/[:.]/g, "-")}-${from}-${release.version}`
    const { copies, folder: made } = yield* copyStores(name, here, older)
    folder = made
    change = { ...change, kept: copies }
    // Before a store changes: who comes after an upgrade that was killed would copy it changed
    const cut = { to: release.version, since: yield* nowText, runs: installed?.version ?? from, copies }
    yield* changeReceipt((one) => ({ ...one, upgrade: cut }))
    if (!isInstalled) yield* installRelease(next)
    const { program } = yield* programNow(release.version)
    yield* changeReceipt((one) => ({ ...one, upgrade: { ...cut, runs: release.version } }))
    // Called with the release of before, after an upgrade that was cut: it does not open what that one changed
    if (release.version === from) {
      for (const one of copies) {
        const its = yield* putBack(one)
        if (its === undefined) continue
        put.push(its)
        rows.push(row(what.copies, "note", says.replaced(its)))
      }
    }
    // The first that opens a store brings it to its version
    yield* Effect.scoped(Effect.provide(Effect.void, layerMachineStore))
    const stores = yield* Stores
    yield* Effect.forEach(here, ({ path }) => Effect.scoped(stores.open(path)), { discard: true })
    const runsWith = yield* runsWithNow
    yield* changeReceipt((one) => ({ ...one, runsWith }))
    rows.push(yield* recordTools)
    const since = yield* nowText
    yield* Effect.forEach(inOrder(projects), (served) => installService(served, program), { discard: true })
    const started = yield* Effect.forEach([null, ...here] as ReadonlyArray<Served>, (served) => startedRow(served, since), { concurrency: "unbounded" })
    const silent = started.filter(({ state }) => state === "missing")
    if (silent.length > 0) return yield* new Unavailable({ needs: silent.map(({ what }) => what).join(", "), says: "it did not start with the release that came" })
    yield* changeReceipt((one) => ({ ...one, release: release.version, upgrade: null }))
    rows.push(...started)
    for (const one of projects.filter(({ isHere }) => !isHere)) {
      rows.push(row(what.service(one.name), "note", service.absent(one.path), { fix: service.absentFix(one.name) }))
    }
  })

  // Who stops it in the middle gets back what there was, and not half of each
  const { back, end } = yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function*() {
      const end = yield* Effect.exit(restore(work))
      return { end, back: Exit.isFailure(end) ? yield* Effect.exit(goBack(change)) : undefined }
    }))
  if (Exit.isFailure(end)) {
    const why = Cause.hasInterruptsOnly(end.cause) ? "it was asked to stop" : (Cause.squash(end.cause) as Error).message
    const { broke, replaced, runs, silent } = Exit.isSuccess(back!) ? back.value : { broke: [(Cause.squash(back!.cause) as Error).message], replaced: [], runs: undefined, silent: [] }
    const quiet = silent.length === 0 ? "" : `, and ${silent.join(", ")} gave no sign of life there either`
    return yield* new Unavailable({
      needs: `mstack ${release.version}`,
      says: [
        broke.length === 0
        ? `${why}. All went back to ${from}${quiet || ", and works"}`
        : `${why}. Going back to ${from} failed too: ${broke.join("; ")}. ${runs === undefined ? "The services do not run" : `The services run with ${runs}${quiet}`}. The tarball of ${from} is ${wayBack}${change.kept.length === 0 ? "" : `, and the stores as they were are ${change.kept.map(({ copy }) => copy).join(", ")}`}. Correct it and repeat this`,
        ...(worked.length === 0 ? [] : [`${worked.join(", ")} had worked with ${from} after an upgrade that was cut, so nothing went back to ${receipt.release}`]),
        ...saysReplaced([...put, ...replaced], began, from, release.version)
      ].join(". ")
    })
  }
  // Their command never changes, so a chat did not miss them until now
  rows.push(...yield* putHooks)
  return [row(what.release, "written", says.done(from, release.version), { needed: true }), row(what.copies, "written", says.copied(folder)), ...rows]
})
