import { Effect, Layer, Stream } from "effect"
import { countUsed, flagLacking, lacking, layerCapabilities, mustHave } from "../core/capabilities/index.ts"
import type { UsedCapability } from "../core/services/capabilities.ts"
import { capabilities } from "../core/program/contracts/capabilities.ts"
import { program } from "../core/program/contract.ts"
import type { ProgramError } from "../core/program/contract.ts"
import type { Place } from "../core/program/place.ts"
import { layerRecords } from "../core/records/index.ts"
import type { Day } from "../core/schema/ids.ts"
import { Capabilities } from "../core/services/capabilities.ts"
import type { Files, Platform } from "../core/services/platform.ts"
import { Records } from "../core/services/records.ts"
import type { Stages } from "../core/services/stages.ts"
import type { Store } from "../core/services/store.ts"
import { layerInstalledDsh } from "../dsh/roles/mcp.ts"
import { layerSandboxOfShell } from "../dsh/roles/sandbox.ts"
import { layerSystem } from "../platform/layer.ts"
import { withStages } from "./owner-side/layer.ts"

/** With as many sessions that could open it and did not, it is a candidate to go, or to be written again. */
const manySessions = 30

interface Line {
  readonly role: string | null
  readonly name: string
  readonly there?: boolean
  readonly count?: number
  readonly version?: string
  readonly says: string
  /** A `must` row needs it. It is not in the output: it decides the exit code. */
  readonly isMissing?: true
}

const known = Effect.fnUntraced(function*(isAgain: boolean) {
  const its = yield* Capabilities
  const all = yield* isAgain ? its.probe : its.known
  yield* flagLacking(all)
  const must = new Set(lacking(all, mustHave(yield* (yield* Records).mstackYaml())))
  return all.map((one): Line => {
    const { name, role, says, there, version } = one
    return { role, name, there, says, ...(version === undefined ? {} : { version }), ...(must.has(one) ? { isMissing: true } : {}) }
  })
})

const counted = ({ kind, name, of, sessions, times, role }: UsedCapability): Line => ({
  role,
  name,
  count: times,
  says: `${sessions} of ${of} sessions ${kind === null ? "with no change" : `of a \`${kind}\``}${times === 0 && of >= manySessions ? ". Nobody used it: it can go, or be written again" : ""}`
})
const used = (since: Day | undefined) => Effect.map(countUsed(since), (all) => all.map(counted))

const linesOf = (
  { probe, report, since }: { readonly probe?: boolean | undefined; readonly report?: boolean | undefined; readonly since?: Day | undefined }
): Effect.Effect<ReadonlyArray<Line>, ProgramError, Capabilities | Files | Place | Records | Stages | Store> => report === true ? used(since) : known(probe === true)

/** `Capabilities` is asked here in the sandbox that dsh uses, and what dsh itself gives is what it said the last time. */
const layer: Layer.Layer<Capabilities | Files | Platform | Records | Stages | Store, ProgramError, Place> = layerCapabilities.pipe(
  Layer.provide(layerInstalledDsh),
  Layer.provide(layerSandboxOfShell),
  Layer.provideMerge(withStages),
  Layer.provideMerge(layerSystem)
)

export default program(capabilities, {
  only: {
    run: (given) => Stream.fromIterableEffect(linesOf(given)),
    print: ({ count, name, role, says, there, version }) =>
      [role ?? "all", name, count ?? (there === true ? "yes" : "no"), ...(version === undefined ? [] : [version]), says].join("  "),
    code: (one) => (one as Line).isMissing === true ? 1 : 0
  }
}, layer)
