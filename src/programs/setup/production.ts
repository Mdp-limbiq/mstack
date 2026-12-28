import { Effect } from "effect"
import type { Project } from "../../core/program/place.ts"
import { inventoriesHere } from "../../core/infrastructure/credentials.ts"
import { startedWithProduction } from "../../core/infrastructure/environment.ts"
import { makeKey, pushIdentity, tryKey } from "../../core/infrastructure/git-host.ts"
import type { TriedKey } from "../../core/infrastructure/git-host.ts"
import { readMstackYaml } from "../../core/records/product.ts"
import { row, texts } from "./look.ts"
import type { Row } from "./look.ts"

// What `setup` says of the credentials of production.

const install = "mstack setup --install"

/** The commands of the inventories of this computer that print a token. */
export const printsHere = Effect.map(inventoriesHere, (all) => [...new Set(all.flatMap(({ inventory }) => inventory.tools.flatMap(({ prints }) => prints)))])

/** One that is not a repository of mstack yet, or that cannot be read, has its own line, and here it sends nothing. */
const pushOf = ({ path }: Project) => readMstackYaml(path).pipe(Effect.map(({ merge }) => merge.push), Effect.orElseSucceed(() => "none"))

/** With what mstack pushes in each project. It asks no host. */
export const pushRows = Effect.fnUntraced(function*(projects: ReadonlyArray<Project>) {
  const { push, what } = yield* texts
  const rows = yield* Effect.forEach(projects, (project) =>
    Effect.gen(function*() {
      const its = yield* pushIdentity(project, yield* pushOf(project))
      if (its._tag === "None") return []
      if (its._tag === "Own") return [row(what.push(project.name), "there", push.own(its.address))]
      return [row(what.push(project.name), "missing", push.user(its.why), { fix: its.why === "not ssh" ? push.notSshFix(its.remote) : install })]
    }))
  return rows.flat()
})

const triedRow = Effect.fnUntraced(function*(project: Project, tried: Exclude<TriedKey, { readonly _tag: "None" }>) {
  const { push, what } = yield* texts
  const name = what.push(project.name)
  const publicKey = tried._tag === "UnknownHost" ? yield* makeKey(project) : ""
  switch (tried._tag) {
    case "Passed":
      return row(name, "there", push.own(tried.address))
    case "NotSsh":
      return row(name, "missing", push.user("not ssh"), { fix: push.notSshFix(tried.remote) })
    case "UnknownHost":
      return row(name, "missing", push.unknownHost({ ...tried, publicKey }), { fix: `${install} --host-key ${tried.fingerprint}` })
    case "ChangedHost":
      return row(name, "missing", push.changedHost(tried.host), { fix: push.changedHostFix })
    case "Refused":
      return tried.why === "denied"
        ? row(name, "missing", push.step(tried), { fix: push.stepFix })
        : row(name, "missing", push.failed(tried), { fix: push.failedFix })
  }
})

/** Makes the key of each project that has a remote, and tries it. `yes`: the fingerprint of a host that the owner said yes to. */
export const makeKeys = Effect.fnUntraced(function*(projects: ReadonlyArray<Project>, yes: string | undefined) {
  const rows = yield* Effect.forEach(projects, (project) =>
    Effect.gen(function*(): Effect.fn.Return<ReadonlyArray<Row>, Effect.Error<ReturnType<typeof tryKey>>, Effect.Services<ReturnType<typeof tryKey> | ReturnType<typeof triedRow>>> {
      if ((yield* pushOf(project)) === "none") return []
      const tried = yield* tryKey(project, yes)
      return tried._tag === "None" ? [] : [yield* triedRow(project, tried)]
    }))
  return rows.flat()
})

/** The programs of the owner that have the name of a credential of production in their environment. */
export const environmentRows = Effect.fnUntraced(function*(projects: ReadonlyArray<Project>) {
  const { environment, what } = yield* texts
  const found = (yield* Effect.forEach(projects, startedWithProduction)).flat()
  const seen = [...new Map(found.map((one) => [`${one.variable} ${one.pid}`, one])).values()]
  return seen.map(({ pid, program, variable }) => row(what.environment, "missing", environment.found({ pid, program, variable }), { fix: environment.fix(variable) }))
})
