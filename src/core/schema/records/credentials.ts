import { Result, Schema } from "effect"
import { parseYaml } from "../codec.ts"
import { Refused } from "../errors.ts"
import { Day, Text } from "../ids.ts"
import { when } from "../rule.ts"
import type { Rule } from "../rule.ts"
import { refuseSecrets } from "../secrets.ts"
import { base, only, recordKind } from "./record.ts"
import type { RecordOf } from "./record.ts"

// `infrastructure/credentials.yaml`: the name of each credential, and never its value.

/** Its three fields may be missing, so that what is missing is refused by the rule that asks for it. */
export const Rotation = Schema.Struct({
  due: Schema.optionalKey(Schema.NullOr(Day)),
  how: Schema.optionalKey(Text),
  expires: Schema.optionalKey(Text)
})
export type Rotation = typeof Rotation.Type

/** What a credential says of R7 and R8, in the inventory and in what an architecture needs. */
export const NeededCredential = Schema.Struct({
  name: Text,
  rotation: Schema.optionalKey(Schema.NullOr(Rotation)),
  logged_in: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export type NeededCredential = typeof NeededCredential.Type

const Environment = Schema.Literals(["production", "test", "none"])

export const Credential = Schema.Struct({
  ...NeededCredential.fields,
  what: Schema.Literals([
    "model-access",
    "owner-account",
    "git-host",
    "deploy-identity",
    "measure-identity",
    "runtime-secret",
    "backup-key",
    "publish-token",
    "state-key",
    "test-key"
  ]),
  /** One. A list is read so that `credential-shared` can say what is wrong with it. */
  environment: Schema.Union([Environment, Schema.Array(Environment)]),
  created_by: Schema.Literals(["owner", "provider", "mstack", "team"]),
  /** The store, and its name there. */
  lives_in: Text,
  used_by: Schema.Array(Text),
  can: Text,
  revoke: Schema.Struct({ by: Schema.Literals(["owner", "pipeline"]), how: Text })
}).pipe(
  Schema.check(
    Schema.makeFilter(({ created_by, what }) => (created_by !== "mstack" || what === "git-host") && (created_by !== "team" || what === "test-key"), {
      expected: "`created_by: mstack` only for `git-host`, and `team` only for `test-key`"
    })
  )
)
export type Credential = typeof Credential.Type

const HomePath = Schema.String.pipe(Schema.check(Schema.isPattern(/^~\/(?!.*(^|\/)\.\.?(\/|$)).*[^/\s]$/, { expected: "a path that starts with ~/" })))

export const Tool = Schema.Struct({
  name: Text,
  token_files: Schema.Array(HomePath),
  /** The commands of it that print a token. */
  prints: Schema.Array(Text)
})
export type Tool = typeof Tool.Type

export const Credentials = Schema.Struct({
  ...base,
  credentials: Schema.Array(Credential),
  /** The providers' own programs that are on the roles' computer. */
  tools: Schema.Array(Tool),
  /** The one file of the repository where a test key may be. */
  test_keys: Schema.NullOr(Text),
  /** With private packages: the name of the row of a token that can only read them. The owner puts its file in the store of mstack. */
  packages: Schema.optionalKey(Text)
})
export type Credentials = typeof Credentials.Type

export const environmentsOf = ({ environment }: Credential): ReadonlyArray<typeof Environment.Type> =>
  typeof environment === "string" ? [environment] : environment

export const isOfProduction = (one: Credential) => environmentsOf(one).includes("production")

/** No day is due when the owner gave none or the credential expires by itself. */
export const dueOf = ({ rotation }: NeededCredential): Day | undefined => rotation?.due ?? undefined

/** Only signs, or a text that begins by saying that there is none. `No-IP` is the name of a provider. */
const nothing = [
  /^[^\p{L}\p{N}]*$/u,
  /^[^\p{L}\p{N}]*(never|none|no|nothing|nobody|no[- ]one|nowhere|not|does ?n[o']t|nunca|ninguno|ninguna|ningún|nadie|nada|n\/a|tbd|todo|unknown|pending)(?![\p{L}\p{N}]|-\p{L}| (later|more|longer|after)\b)/iu,
  /^[^\p{L}\p{N}]*(it|this|that|there|this one|the (key|token|password|credential|provider))\s+(never|cannot|can ?not|can't|does ?n[o']t|does not|is ?n[o']t|is not|is no|is none|has no|has none|will not|won't|no|nunca)(?![\p{L}\p{N}])/iu
]
const saysNothing = (text: string) => nothing.some((one) => one.test(text))

/** R7: only an explicit null says the owner gave no day. */
export const datesFault = ({ name, rotation }: NeededCredential): ReadonlyArray<string> => {
  const { due, how, expires } = rotation ?? {}
  // One that expires by itself answers with that alone, as before
  if (expires !== undefined) return when(saysNothing(expires), `${name} says in \`expires\` that it does not expire`)
  if (due === undefined) return [`${name} needs the owner's date and \`how\`, \`due: null\` if none, or \`expires\`. Never make up a date`]
  return when(due !== null && how === undefined, `${name} has a date and does not say how it is changed`)
}

/** R8: the log that says who used it. */
export const logFault = ({ logged_in, name }: NeededCredential): ReadonlyArray<string> =>
  when(saysNothing(logged_in ?? ""), `${name} does not name the log of its use`)

/** A person's own, and one that opens nothing of production, have no date and no log. */
const isHeld = ({ what }: Credential) => what !== "test-key" && what !== "owner-account"

// `lives_in` begins with the store, and after it, behind a comma, comes the name there. That name may look like a path or be the
// one of a variable, so what a place is, is said by how it begins.

const secretFile = String.raw`\.(env|npmrc|netrc|pypirc|envrc)\b`
const dataFile = String.raw`\.(env|pem|key|p12|pfx|p8|json|ya?ml|toml|ini|conf|cfg|txt|xml|tfvars|tfstate|properties|jks|keystore)`
const codeFile = String.raw`\.(tsx?|jsx?|[cm][jt]s|py|rb|go|rs|java|kt|swift|php|cs|sh|sql|tf)`

/** Wherever they are, these words say a place that a role of this computer could reach. */
const anywhere = [
  /(^|[\s("'`=:])(~|\$HOME|\/(Users|home|root|etc|var|private|tmp|opt|usr))\//,
  /(^|[\s("'`])\.{1,2}\/\S/,
  new RegExp(String.raw`(^|[\s("'\`/\w-])${secretFile}`, "i"),
  new RegExp(String.raw`[\w-]\/[\w./-]*${codeFile}\b`, "i"),
  // A copy of what the store has
  new RegExp(String.raw`\b(in|to|into|from)\s+((the|a) )?(file )?[\w./-]*[\w-]${dataFile}\b`, "i"),
  /\b(this|the|a|our|my|his|her|their|local|roles['’]?|owner['’]s|team['’]s) (computer|mac|macbook|laptop)\b|\b(this|our|my|his|her|their|local) (machine|disk|folder)\b/i,
  /\b(keychain|keyring)\b/i,
  /\b(in|inside|on) (the|this|our) (code|repo|repository|base|branch|workspace)\b(?!['’]s| secrets| settings)/i,
  /\b(of|in) (the|its|an|a) shell\b|shell profile|exported in\b|process\.env/i
]

const article = String.raw`^((kept|stored|written|hard-?coded) )?((in|inside|at|on) )?((the|a|an|one|our|this|its) )?`
/** The store is no store: the repository, a file, or an environment with nobody's name. */
const asStore = [
  new RegExp(String.raw`${article}((git )?(repo|repository|code ?base)|(source )?code(?! sign)|working (copy|tree)|project['’]s folder|folder of the project)\b(?!['’]s| secrets?| settings| variables?)`, "i"),
  /^(in )?(the|this|our|a) (base|branch|workspace)\b(?!['’]s| secrets?| settings| variables?)/i,
  new RegExp(String.raw`${article}((local|config|configuration|settings|env|environment|text|plain|source|json|yaml) )?files?\b`, "i"),
  new RegExp(String.raw`${article}(environment variables?|env(ironment)? vars?|variables? of (the|its|an) environment|environment of)\b`, "i"),
  /^\$\w/,
  // The name of a file, or a path to one
  new RegExp(String.raw`${article}[\w.@-]*(${dataFile}|${codeFile})$`, "i"),
  new RegExp(String.raw`${article}[\w.@-]+(\/[\w.@-]+)*\/[\w.@-]*(${dataFile}|${codeFile})\b`, "i"),
  // One with no ending. `Provider/Service` is a name, and `host.example/me/shop` an address
  /^((in|at) )?(?![\w-]+(\.[\w-]+)+\/)[a-z0-9_.@-]+(\/[\w.@-]+)+\/?$/
]
/** A name at a provider may end as a file does, so a page of the provider is not one. */
const isAddress = /^https?:\/\/\S+$/

/** Whether the words say a place that a role of this computer could reach. */
const isHere = (place: string) => {
  const its = place.trim().replaceAll("`", "")
  const store = its.split(/[,;]/)[0]!.trim()
  return !isAddress.test(its) && (anywhere.some((one) => one.test(its)) || asStore.some((one) => one.test(store)))
}

/** What mstack itself uses lives in its store. A provider that cannot run the job of a measure has one that only reads it, in a closed file. */
const mayLiveHere = (one: Credential, { packages, tools }: Credentials) => {
  if (one.what === "test-key") return true
  if (isOfProduction(one) && one.what !== "measure-identity") return false
  const inStore = one.lives_in.includes("~/.mstack/keys/") || one.lives_in.includes("~/.mstack/credentials/")
  if (one.what === "measure-identity") return inStore || tools.some(({ token_files }) => token_files.some((file) => one.lives_in.includes(file)))
  if (one.what === "model-access" || one.what === "git-host" || packages === one.name) return inStore
  return environmentsOf(one).every((environment) => environment === "test")
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

const rulesOfCredentials: ReadonlyArray<Rule<RecordOf<Credentials>>> = [
  {
    id: "credential-dates",
    satisfy: "Write `rotation: { due: <the day that the owner gave>, how: <how it is changed> }`, `{ due: null }` when the owner gave none, or `{ expires: <what ends it> }` for one that ends by itself. Never make up a date",
    broken: ({ header }) => header.credentials.filter(isHeld).flatMap(datesFault)
  },
  {
    id: "credential-log",
    satisfy: "Name in `logged_in` the log of the provider that says who used it and when. If there is none, it has to be turned on first",
    broken: ({ header }) => header.credentials.filter(isHeld).flatMap(logFault)
  },
  {
    id: "credential-place",
    satisfy: "Keep it in the store of the provider, and write here that store and, after a comma, the name that it has there: `Vercel, environment variable DATABASE_URL`. If it was ever in a file of this computer, change it at the provider",
    broken: ({ header }) =>
      header.credentials.flatMap((one) =>
        when(!mayLiveHere(one, header) && isHere(one.lives_in), `${one.name} lives where a role can get to: the repository, a file of this computer or an environment of it`)
      )
  },
  {
    id: "credential-shared",
    satisfy: "Make one for each environment, each one with its own row",
    broken: ({ header: { credentials } }) => [
      ...credentials.flatMap((one) => when(isOfProduction(one) && environmentsOf(one).length > 1, `${one.name} opens production and ${environmentsOf(one).filter((each) => each !== "production").join(", ")}`)),
      ...credentials.filter(isOfProduction).flatMap((one) =>
        credentials
          .filter((other) => !isOfProduction(other) && other.name === one.name && same(other.lives_in, one.lives_in))
          .map((other) => `${one.name} is the same one in production and in ${environmentsOf(other).join(", ")}`)
      )
    ]
  },
  {
    id: "credential-name",
    satisfy: "Give each one its own name. The one of production and the one of the tests may have the same, each with its environment",
    broken: ({ header: { credentials } }) =>
      credentials.flatMap((one, at) =>
        when(
          credentials.slice(0, at).some((other) => same(other.name, one.name) && environmentsOf(other).some((each) => environmentsOf(one).includes(each))),
          `two rows are called ${one.name}, so nobody knows which one is meant`
        ))
  },
  {
    id: "credential-packages",
    satisfy: "Name in `packages` a row of `credentials` that is not of production, and whose `can` says that it only reads",
    broken: ({ header: { credentials, packages } }) => {
      if (packages === undefined) return []
      const rows = credentials.filter(({ name }) => name === packages)
      if (rows.length === 0) return [`\`packages\` names ${packages}, that has no row`]
      return when(rows.some(isOfProduction), `${packages} is of production, and the packages are read in the computer of the roles`)
    }
  }
]

export const credentialsRecord = recordKind({
  kind: "credentials",
  path: only("infrastructure/credentials.yaml"),
  form: "yaml",
  header: Credentials,
  headings: [],
  rules: rulesOfCredentials
})

const known = new Set(Object.keys(Credential.fields))
const rowsOf = (value: unknown): ReadonlyArray<unknown> => {
  const all = (value as { readonly credentials?: unknown } | null)?.credentials
  return Array.isArray(all) ? all : []
}

/** The refusal of a text that has a value: one that looks like it, or a field that is not of the inventory, which could be one. */
export const refuseValue = (text: string): Refused | undefined => {
  const found = refuseSecrets(text, "secret")
  if (found !== undefined) return found
  const parsed = parseYaml(text)
  const more = Result.isSuccess(parsed)
    ? rowsOf(parsed.success).flatMap((row, at) => row !== null && typeof row === "object" ? Object.keys(row).filter((key) => !known.has(key)).map((key) => `row ${at + 1} has a field \`${key}\``) : [])
    : []
  return more.length === 0 ? undefined : new Refused({
    rule: "secret",
    says: `${more.join("; ")}, and the inventory has names and no values`,
    satisfy: `Take it out. If it was the value of a credential, change it at the provider. The fields of a row are: ${[...known].join(", ")}`
  })
}
