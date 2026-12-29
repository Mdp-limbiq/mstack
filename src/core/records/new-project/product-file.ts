import { Effect, Option, Schema } from "effect"
import { join } from "node:path"
import { MstackYaml } from "../../schema/records/index.ts"
import { Files } from "../../services/platform.ts"

// The first `mstack.yaml` of a project. What its own files say is taken from them, and what they do not say is left for
// who knows it, with one line for each thing.

const PackageFile = Schema.fromJsonString(Schema.Struct({ scripts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)) }))

/** Each lock of packages, with what makes a fresh clone ready and what runs a script. */
const installers = [
  ["package-lock.json", "npm ci", "npm run"],
  ["pnpm-lock.yaml", "pnpm install --frozen-lockfile", "pnpm run"],
  ["yarn.lock", "yarn install --frozen-lockfile", "yarn run"],
  ["bun.lock", "bun install --frozen-lockfile", "bun run"]
] as const

/** Only a change that supplies the first checks can replace this marker on its own checks. */
export const noChecks = "echo 'mstack.yaml does not say yet how this project is checked: write it in checks.full' >&2; exit 1"

const fullScripts = ["check:full", "test:full", "check", "test"]
const quickScripts = ["check:quick", "test:quick", "quick"]

export const firstMstackYaml = Effect.fnUntraced(function*(folder: string, base: string, push: string) {
  const files = yield* Files
  const text = yield* files.readIfThere(join(folder, "package.json"))
  const read = text === undefined ? undefined : Option.getOrUndefined(Schema.decodeUnknownOption(PackageFile)(text))
  const locks = yield* Effect.filter(installers, ([lock]) => Effect.map(files.info(join(folder, lock)), (info) => info !== undefined))
  const [lock, prepare, run] = locks[0] ?? [undefined, undefined, "npm run"]
  const oneOf = (names: ReadonlyArray<string>) => names.find((name) => read?.scripts?.[name] !== undefined)
  const [quick, full] = [oneOf(quickScripts), oneOf(fullScripts)]
  const yaml: MstackYaml = {
    format: "2.0",
    base,
    ...(lock === undefined ? {} : { prepare, prepare_inputs: ["package.json", lock] }),
    checks: { ...(quick === undefined ? {} : { quick: `${run} ${quick}` }), full: full === undefined ? noChecks : `${run} ${full}`, timeout_minutes: 20 },
    judges: ["mstack.yaml", ...(text === undefined ? [] : ["package.json"])],
    product: [],
    danger: [],
    danger_infrastructure: [],
    documents: [],
    merge: { push }
  }
  const missing = [
    ...(quick === undefined ? ["mstack.yaml, checks.quick: the command that finds most of the faults in under two minutes. Until it is there every review waits for the whole checks"] : []),
    ...(full === undefined ? ["mstack.yaml, checks.full: the command that checks the whole product. Until it is there nothing can merge"] : []),
    ...(lock === undefined && text !== undefined ? ["mstack.yaml, prepare: what makes a fresh clone ready"] : []),
    "mstack.yaml, product: what a user touches (web, ios, desktop, api, command)",
    "mstack.yaml, danger: the paths where an error costs money, access or data",
    "mstack.yaml, danger_infrastructure: the files of the pipeline and the code of the infrastructure, where a credential could be reached",
    "mstack.yaml, documents: what the documenter may change"
  ]
  return { yaml, missing }
})
