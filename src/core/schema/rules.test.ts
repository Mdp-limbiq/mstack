import { Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  acceptRecord,
  checkYamlFile,
  Day,
  editHeader,
  editYaml,
  parseYaml,
  printRecord,
  readMessageBody,
  readRecord,
  readYamlFile,
  recordKinds,
  refusals,
  reviewerHasOtherModel,
  reviewRules,
  ReviewText,
  yamlFiles
} from "./index.ts"
import { nextExpiry } from "./records/rules-yaml.ts"
import type { RecordKindName, ReviewOf } from "./index.ts"

// Each rule about the content of a record is provoked here, starting from a record that breaks none.

const today = Day.make("2026-12-23")
const uuid = "7f1c0000-0000-4000-8000-000000000000"
const at = "2026-12-23T12:00:00Z"
const head = `---\nformat: "2.0"\nrev: 1\n`

const good = {
  project: `format: "2.0"
rev: 1
name: Facturas
goal: Facturar sin errores
reality_test: Tres estudios la usan un mes
level: pilot
owner_language: es
lines: [web, core]
roles:
  writer: { model: one, effort: high, pool: main, after_two_failures: { model: three } }
  reviewer: { model: two, effort: high, pool: main }
limits: { open_changes: none, review_rounds: 5 }
retention_days: 90
`,
  milestones: `format: "2.0"
rev: 1
milestones:
  - { id: m1, title: One, state: done, done_when: [a, b], evidence: [a holds, b holds], lesson: none }
  - { id: m2, title: Two, state: open, done_when: [a], evidence: null, lesson: null }
`,
  backlog: `${head}id: WEB-014
line: web
milestone: m2
priority: 140
state: open
request: upkeep
after: []
blocked_by: null
serves: The dates are right
opens: itself
kind: fix
goal: A goal
left_out: Something
proof: A proof
touches: [src/web]
---
# The date is one day less
`,
  change: `${head}name: invoice-dates
item: WEB-014
line: web
kind: fix
replaces: null
goal: A goal
left_out: Something
proof: A proof
touches: unknown
after: []
architecture: null
no_architecture: null
opened: { at: ${at}, by: line-cto/web, base: 1a2b3c4d }
outcome: open
---
## Reports
## Reviews
`,
  request: `${head}state: done
items: [WEB-014]
limit: { words: de noche no, not_between: ["22:00", "08:00"], time_zone: America/Argentina/Buenos_Aires, until_used_percent: null }
limit_draft: null
evidence: [it was run]
tried: null
---
## Pedido
Que las fechas salgan bien.
`,
  decision: `${head}kind: money
state: asked
asked_by: general-cto
blocks: [WEB-020]
options:
  - { key: A, text: One, cost: USD 20 por mes, recommended: true, sets: { account: key-1, monthly_usd: 60 } }
  - { key: B, text: Two, cost: nada }
answer: null
---
# ¿Qué proveedor?
## Caso
Una factura a Tokio.
`,
  pending: `${head}given_by: general-cto
given_at: ${at}
holder: line-cto/web
about: change/dates
by: null
state: open
closed: null
---
Check the dates.
`,
  notice: `${head}kind: milestone
evidence: [it holds]
---
# Listo
`,
  architecture: `${head}state: decided
asked_by: general-cto
items: [WEB-020]
must_hold: [one thing]
left_out: nothing
states: "no"
model: null
fresh_read: ${uuid}
kind: change
points: []
stage: null
conditions: []
closes_door: "None: it is a text"
takes_place_of: null
level: 1
signs: []
---
## Problem
x
## What already exists
- Dates: reuse, the library that is there
- Taxes: build, no library has the rules of the country
## Options
### One
x
### Two
x
## Decision
x
## Critical points
x
## Inventory
x
## Failures
x
## Plan
x
## Fresh read
x
`,
  "architecture-target": `${head}from: 2026-12-23-target
goal: Que un estudio facture sin errores
goal_source: product.md
stage: 1-launch
read_at: { cron: "0 9 * * 1", time_zone: UTC }
conditions: [{ id: c1, says: A file is kept five years, source: decisions/2026-12-20-files, affects: [data-storage], at: 2026-12-23 }]
doors: [{ id: customer, decided: A number of its own, point: customer-key }]
stages: [{ n: 1, slug: launch, because: behaviour, line: One firm }, { n: 2, slug: growth, because: amount, line: Ten firms }]
meanings: [{ word: customer, means: The firm that pays }]
---
## The goal
x
## What it needs at the goal
x
## The doors
x
## The way there
x
## Inventory
x
`,
  "architecture-stage": `${head}n: 1
state: current
from: 2026-12-23-first
serves: { says: One firm uses it, source: product.md }
triggers: [{ id: writes, measure: db-writes, unit: per second, when: over, near: 40, full: 60, lead: It is built in a week }]
replaced: [{ part: the queue, at: 2-growth, seam: one file }]
security: { secrets_live: x, identities: x, reaches_production: x, revoking: x, debugging: x, backup_keys: "" }
cost: [{ provider: one, monthly: 20, currency: USD, source: "https://example.com" }]
---
## What runs
x
## Security
x
## The next transition
x
## Inventory
x
`,
  "architecture-point": `${head}from: 2026-12-23-target
door: true
irreversible: false
novel: false
states:
  - { at: 1-launch, state: closed }
  - { at: goal, state: to-confirm, confirm: { what: The time of a search, passes: under a second, item: WEB-021, showed: null } }
decided: null
reopens: null
question: null
rests_on: [product.md]
means: [{ word: customer, means: The firm that pays }]
---
## The point
x
## What has to hold
## What is accepted when it cannot hold
## Options
## Decision
## Attack
`,
  research: `${head}state: answered
asked_by: line-cto/web
commit: 1a2b3c4d
group: ${uuid}
decides: Whether the library stays
known: ""
enough: A run that shows it
model: any
---
## Question
Can it?
## Answer
Yes.
## Sources
lib.ts:41
## Against
A run that fails. None did.
`,
  rules: `format: "2.0"
rev: 1
rules:
  - { id: no-float-money, rule: Money is never a float., held_by: { check: scripts/check-money.ts } }
  - { id: names, rule: Names are whole., held_by: review }
exceptions:
  - { rule: names, path: src/legacy, until: 2027-01-31, approved_by: general-cto, reason: old }
`,
  runbook: `${head}area: billing
cto: general-cto
schedule: { cron: "0 9 * * 1", time_zone: UTC }
---
Look at the invoices.
`,
  system: `${head}---\nWhat there is.\n`,
  costs: `${head}services: [{ name: Hosting, paid_by_month: 20, account: the owner, how_to_close: null }]\n---\n`,
  note: `${head}---\nA note.\n`,
  credentials: `format: "2.0"
rev: 1
credentials:
  - name: DATABASE_URL
    what: runtime-secret
    environment: production
    created_by: owner
    lives_in: The store of secrets of the provider, database-url
    used_by: [api]
    can: Read and write every invoice
    rotation: { due: 2027-03-01, how: runbooks/rotate-database.md }
    revoke: { by: owner, how: "The page of the store, with Disable" }
    logged_in: The log of access of the store
  - name: DATABASE_URL
    what: test-key
    environment: test
    created_by: team
    lives_in: config/test.env
    used_by: [api]
    can: Read and write the invoices of the tests
    revoke: { by: pipeline, how: Write another one }
tools:
  - { name: the cloud, token_files: [~/.config/cloud/token], prints: [cloud auth print] }
test_keys: config/test.env
`,
  product: `${head}state: draft
ask: 2026-12-23-cenas
round: 1
closed: null
doubts: ["¿Por dónde empezamos? A. Los datos (recomiendo). B. El prototipo."]
users: [{ who: Ana, kind: person, owner: true, job: Saber qué cocinar }]
appetite: Una etapa
places: [{ place: Menú, area: null, does: Ver las cenas, needs: Recetas, from: own }]
risks: [value, usability, feasibility, viability]
ideas: []
start: null
areas: []
---
## El mapa
x
`,
  "product-ask": `${head}for: question
state: answered
asked_by: architect/2026-12-23-dates
commit: 1a2b3c4d
requests: []
milestone: null
closed: null
---
## Qué se pide
Qué tiene que poder hacer Ana en el menú.
## Respuesta
Ver qué cocina cada noche.
`,
  "product-round": `${head}ask: 2026-12-23-cenas
by: owner
request: null
at: 2026-12-23T15:20:00.000Z
state: sent
understood: null
start: null
---
## Palabras
Faltan los mercados.
## Cambios
`,
  "infrastructure-state": `${head}stage: 1-launch
moves: [{ to: 2-growth, architecture: 2026-12-23-growth, says: The database gets another disk }]
waits_for_owner: [2026-12-23-plan]
promised: [Say to the CTO of web when the queue is there]
answered: [{ event: 0c7f6d0e-52b9-4a43-9d0b-6b1f0e8a7c15, did: Asked for the stage 2-growth }]
---
## Now
The web and its database, at one provider.
## What is under way
Nothing.
`,
  release: `${head}state: finished
environment: test
destructive: false
shown: 1a2b3c4d
head: 1a2b3c4d
approved_at: ${at}
result: The provider applied it
health: The page answers
log: https://provider.example/run/1
---
`
} satisfies Record<RecordKindName, string>

const broken = (name: RecordKindName, text: string) =>
  Result.match(acceptRecord(recordKinds[name] as (typeof recordKinds)["note"], text, today), {
    onFailure: (all) => all.map(({ rule }) => rule),
    onSuccess: () => []
  })

const isYaml = (name: RecordKindName) => recordKinds[name].form === "yaml"
const header = (name: RecordKindName, changes: Record<string, unknown>, from: string = good[name]) =>
  Result.getOrThrow((isYaml(name) ? editYaml : editHeader)(from, changes))
const without = (name: RecordKindName, text: string) => {
  expect(good[name]).toContain(text)
  return good[name].replace(text, "")
}

const option = { key: "A", text: "One", cost: "nada", recommended: true }
const other = { key: "B", text: "Two", cost: "nada" }
const rule = { id: "names", rule: "Names are whole.", held_by: "review" }
const exception = { rule: "names", path: "src", until: "2027-01-31", approved_by: "general-cto", reason: "old" }
const milestone = { id: "m1", title: "One", state: "done", done_when: ["a", "b"], evidence: ["a", "b"], lesson: "none" }
const door = { id: "a", decided: "x", point: "a" }
const live = {
  name: "BUCKET_KEY",
  what: "runtime-secret",
  environment: "production",
  created_by: "provider",
  lives_in: "The store of secrets, bucket-key",
  used_by: ["api"],
  can: "Write files",
  rotation: { expires: "with each job" },
  revoke: { by: "pipeline", how: "Run the job" },
  logged_in: "The log of the store"
}
const inventory = (more: Record<string, unknown>, rest: Record<string, unknown> = {}) => header("credentials", { credentials: [{ ...live, ...more }], ...rest })
/** Put together here, so that no scan takes it for one. */
const madeUp = `${"sk"}-${"a1".repeat(16)}`
const limit = { words: "x", not_between: null, time_zone: "UTC", until_used_percent: null }

const cases: ReadonlyArray<readonly [rule: string, kind: RecordKindName, text: string]> = [
  ["no-key", "note", `${good.note}password: hunter2hunter2\n`],
  ["no-key", "note", header("note", { format: 2, more: [{ nested: madeUp }] })],
  ["record-schema", "credentials", inventory({}, { more: true })],
  ["record-schema", "credentials", inventory({ rotation: { expires: "each job", extra: true } })],
  ["record-schema", "release", header("release", { more: 1 })],
  ["record-schema", "decision", header("decision", { options: [{ ...option, extra: 1 }] })],
  ["record-schema", "request", header("request", { risk: "minor" })],
  ["record-not-recorded", "backlog", header("backlog", { request: "not recorded" })],
  ["record-headings", "request", `${good.request}## Pedido\n`],
  ["record-headings", "product-ask", without("product-ask", "## Respuesta\n")],
  ["record-header", "note", "A note."],
  ["yaml", "note", "---\na: [\n---\n"],
  ["record-schema", "note", header("note", { format: 2 })],
  ["project-role-line", "project", header("project", { roles: { "writer/ios": { model: "one", effort: "high", pool: "main" } } })],
  ["milestone-once", "milestones", header("milestones", { milestones: [milestone, milestone] })],
  ["backlog-opens-itself", "backlog", without("backlog", "goal: A goal\n")],
  ["backlog-opens-itself", "backlog", header("backlog", { touches: "unknown" })],
  ["backlog-blocked", "backlog", header("backlog", { state: "blocked" })],
  ["backlog-blocked", "backlog", header("backlog", { blocked_by: "a reason" })],
  ["backlog-request", "backlog", header("backlog", { request: null })],
  ["change-item", "change", header("change", { item: null })],
  ["change-item", "change", header("change", { kind: "document" })],
  ["change-outcome", "change", header("change", { outcome: "merged" })],
  ["change-outcome", "change", header("change", { abandoned: { at, by: "general-cto", reason: "x" } })],
  ["request-text", "request", without("request", "Que las fechas salgan bien.\n")],
  ["request-limit", "request", header("request", { limit })],
  ["request-limit", "request", header("request", { limit_draft: { ...limit, not_between: ["08:00", "08:00"] } })],
  ["request-items", "request", header("request", { items: [] })],
  ["decision-options", "decision", header("decision", { options: [option, { ...other, key: "A" }] })],
  ["decision-open-complete", "decision", header("decision", { origin: "v1", kind: "not recorded" })],
  ["decision-answer", "decision", header("decision", { state: "answered" })],
  ["decision-answer", "decision", header("decision", { state: "answered", answer: { key: "C", at, words: "La C" } })],
  ["decision-sets", "decision", header("decision", { kind: "product" })],
  ["record-schema", "architecture-target", header("architecture-target", { stages: [{ n: 2, slug: "b", because: "amount", line: "x" }, { n: 1, slug: "a", because: "amount", line: "x" }] })],
  ["record-schema", "architecture-target", header("architecture-target", { stage: "0-launch" })],
  ["research-question", "research", without("research", "Can it?\n")],
  ["rule-once", "rules", header("rules", { rules: [rule, rule] })],
  ["rule-holder", "rules", header("rules", { rules: [{ id: "names", rule: "Names are whole." }] })],
  ["rule-exception-past", "rules", header("rules", { exceptions: [{ ...exception, until: "2026-12-22" }] })],
  ["rule-exception-unknown", "rules", header("rules", { exceptions: [{ ...exception, rule: "nothing" }] })],
  ["credential-dates", "credentials", inventory({ rotation: undefined })],
  ["credential-dates", "credentials", inventory({ rotation: null })],
  ["credential-dates", "credentials", inventory({ rotation: { how: "by hand" } })],
  ["credential-dates", "credentials", inventory({ rotation: { due: "2027-01-01" } })],
  ["credential-dates", "credentials", inventory({ rotation: { expires: "Never" } })],
  ["credential-log", "credentials", inventory({ logged_in: undefined })],
  ["credential-log", "credentials", inventory({ logged_in: " " })],
  ...["-", "?", "it never expires", "It does not expire", "nunca"].map((expires) => ["credential-dates", "credentials", inventory({ rotation: { expires } })] as const),
  ["credential-log", "credentials", inventory({ logged_in: "none" })],
  ...["-", "?", "nadie", "no log", "The provider does not log it", "there is none"].map((logged_in) => ["credential-log", "credentials", inventory({ logged_in })] as const),
  ["secret", "credentials", inventory({ can: madeUp })],
  ["secret", "credentials", inventory({ value: "any words" })],
  ["credential-place", "credentials", inventory({ lives_in: "~/.config/cloud/token" })],
  ["credential-place", "credentials", inventory({ lives_in: "/Users/one/keys/bucket" })],
  ["credential-place", "credentials", inventory({ lives_in: "config/production.env" })],
  ["credential-place", "credentials", inventory({ lives_in: "a file in the repository" })],
  ["credential-place", "credentials", inventory({ lives_in: "the environment variable BUCKET_KEY" })],
  ...[
    "src/secrets.ts", "The repository, src/secrets.ts", "The file src/config/production.ts", "deploy/id_ed25519", "A file of the computer of the roles", "keychain of this Mac",
    "Hardcoded in src/db.py", "our code", "A local file, bucket", "in `config/keys.json`", "The store of the provider, and a copy in config/prod.json", "variable of the environment", "$BUCKET_KEY",
    "GitHub, me/shop/src/keys.ts", "The store of the provider, exported in the shell"
  ].map((lives_in) => ["credential-place", "credentials", inventory({ lives_in })] as const),
  ["credential-place", "credentials", inventory({ what: "publish-token", environment: "none", lives_in: "~/.npmrc" })],
  ["credential-shared", "credentials", inventory({ environment: ["production", "test"] })],
  ["credential-shared", "credentials", header("credentials", { credentials: [live, { ...live, environment: "test" }] })],
  ["credential-name", "credentials", header("credentials", { credentials: [live, { ...live, lives_in: "The store of secrets, another-key" }] })],
  ["credential-packages", "credentials", inventory({}, { packages: "READ" })],
  ["credential-packages", "credentials", header("credentials", { credentials: [{ ...live, environment: "test", lives_in: "The store, test" }, live], packages: "BUCKET_KEY" })],
  ["credential-packages", "credentials", inventory({}, { packages: "BUCKET_KEY" })],
  ["record-schema", "credentials", inventory({ created_by: "mstack" })],
  ["record-schema", "credentials", inventory({ created_by: "team" })],
  ["record-schema", "credentials", inventory({}, { tools: [{ name: "x", token_files: ["/etc/token"], prints: [] }] })],
  ["record-schema", "credentials", inventory({}, { tools: [{ name: "x", token_files: ["~/a/../../b"], prints: [] }] })],
  ["product-asked", "product-ask", without("product-ask", "Qué tiene que poder hacer Ana en el menú.\n")],
  ["product-ask-for", "product-ask", header("product-ask", { requests: ["2026-12-23-cenas"] })],
  ["product-ask-for", "product-ask", header("product-ask", { milestone: "m1" })],
  ["product-ask-for", "product-ask", header("product-ask", { for: "trial" })],
  ["decision-release", "decision", header("decision", { release: "2026-12-23-production" })],
  ["decision-release", "decision", header("decision", { kind: "release", release: "2026-12-23-production", options: [option, { ...other, key: "C" }] })],
  ["release-approved", "release", header("release", { approved_at: null })],
  ["release-approved", "release", header("release", { state: "pending" })],
  ["release-result", "release", header("release", { result: null })],
  ["release-approved", "release", header("release", { approved_at: null, ended_at: at })]
]

const kinds = Object.keys(recordKinds) as ReadonlyArray<RecordKindName>

describe("records", () => {
  it.each(kinds)("%s: the good one breaks nothing", (kind) => {
    expect(broken(kind, good[kind])).toEqual([])
  })

  it.each(cases)("%s refuses a %s", (id, kind, text) => {
    expect(broken(kind, text)).toEqual([id])
  })

  it.each(kinds.filter((kind) => kind !== "release" && kind !== "credentials"))("%s keeps new fields in order after its own", (name) => {
    const more = { zeta: [{ nested: ["not recorded", null, true, 2] }], alpha: "one\ntwo" }
    const kind = recordKinds[name] as typeof recordKinds.note
    const value = Result.getOrThrow(acceptRecord(kind, header(name, more), today))
    const text = Result.getOrThrow(printRecord(kind, value))
    const read = Result.getOrThrow(readRecord(kind, text))
    expect(read.header).toMatchObject(more)
    expect(Object.keys(read.header).slice(-2)).toEqual(["zeta", "alpha"])
    expect(text.indexOf("zeta:")).toBeLessThan(text.indexOf("alpha:"))
  })

  it("keeps numeric and inherited names after the known keys in source order", () => {
    const text = `---\nlast: 1\n"9": old\nrev: 1\n"2": next\nformat: "2.0"\n__proto__: { nested: true }\n---\n`
    const note = Result.getOrThrow(acceptRecord(recordKinds.note, text, today))
    const written = Result.getOrThrow(printRecord(recordKinds.note, note))
    expect(written).toContain("rev: 1\nlast: 1\n\"9\": old\n\"2\": next\n__proto__:\n  nested: true\n---")
    expect(Object.hasOwn(note.header, "__proto__")).toBe(true)
  })

  it("keeps the owner's sections mandatory", () => {
    expect(broken("request", without("request", "## Pedido\n"))).toEqual(["record-headings", "request-text"])
  })

  it("keeps free sections in place even when a heading is missing, repeated or new", () => {
    const kind = recordKinds["infrastructure-state"]
    const body = "## Now\nFirst\n## Now\nSecond\n## More\n" + "word ".repeat(601) + "\n"
    const text = good["infrastructure-state"].split("## Now")[0] + body
    const value = Result.getOrThrow(acceptRecord(kind, text, today))
    expect(Result.getOrThrow(printRecord(kind, value)).endsWith(body)).toBe(true)
    expect(broken("change", without("change", "## Reviews\n") + "## Reports\n")).toEqual([])
  })

  it("accepts prose and choices without imposing a writing procedure", () => {
    expect(broken("backlog", header("backlog", { serves: "not recorded" }).replace("# The", "The"))).toEqual([])
    expect(broken("product", header("product", { risks: ["trust"], places: [{ place: "Home", from: "feed" }], ideas: [{ idea: "One", state: "testing" }] }))).toEqual([])
    expect(broken("notice", without("notice", "# Listo\n"))).toEqual([])
    expect(broken("decision", header("decision", { kind: "visual", options: [other] }).replace("# ¿", "¿"))).toEqual([])
    expect(broken("decision", header("decision", { kind: "step", options: [option, { ...option, key: "C" }] }))).toEqual([])
    expect(broken("rules", header("rules", { exceptions: [], rules: Array.from({ length: 11 }, (_, n) => ({ ...rule, id: `rule-${n}` })) }))).toEqual([])
  })

  it("provokes every rule", () => {
    const provoked = new Set(cases.map(([id]) => id))
    expect(kinds.flatMap((kind) => recordKinds[kind].rules.map(({ id }) => id)).filter((id) => !provoked.has(id))).toEqual([])
  })

  it("reads old release headers without the code and touch fields", () => {
    const old = header("release", { code: "7K3F", code_sha256: "hash", nonce: "n", touch: true, fingerprint: "f", signature: "s" })
    expect(Result.getOrThrow(readRecord(recordKinds.release, old))).toEqual(Result.getOrThrow(readRecord(recordKinds.release, good.release)))
  })

  it("accepts what came from the old system with what it did not say", () => {
    expect(broken("backlog", header("backlog", { origin: "v1", serves: "not recorded", request: "not recorded" }))).toEqual([])
    const answered = { origin: "v1", state: "answered", kind: "not recorded", options: "not recorded", answer: { key: "not recorded", at: "not recorded", words: "Sí" } }
    expect(broken("decision", header("decision", answered).replace("## Caso\nUna factura a Tokio.\n", ""))).toEqual([])
    expect(broken("request", header("request", { origin: "v1", state: "taken", items: [] }))).toEqual([])
    expect(broken("architecture", `${header("architecture", { origin: "v1" }).split("## Problem")[0]}As it was.\n`)).toEqual([])
  })

  it("accepts an explicit null when the owner gave no rotation date, with or without how", () => {
    expect(broken("credentials", inventory({ rotation: { due: null } }))).toEqual([])
    expect(broken("credentials", inventory({ rotation: { due: null, how: "by hand" } }))).toEqual([])
  })

  it("one that expires by itself answers with that alone, as before, also beside a date", () => {
    expect(broken("credentials", inventory({ rotation: { due: null, expires: "Never" } }))).toEqual(["credential-dates"])
    expect(broken("credentials", inventory({ rotation: { due: "2027-01-01", expires: "with each job" } }))).toEqual([])
    expect(broken("credentials", inventory({ rotation: { due: null, expires: "with each job" } }))).toEqual([])
  })

  it("keeps in the inventory what is of a person, of mstack, of a provider and of the job that measures", () => {
    const own = { ...live, name: "owner", what: "owner-account", created_by: "owner", lives_in: "His password manager", rotation: undefined, logged_in: undefined }
    const git = { ...live, name: "git-host", what: "git-host", environment: "none", created_by: "mstack", lives_in: "~/.mstack/keys/git-facturas" }
    const measure = { ...live, name: "measures", what: "measure-identity", lives_in: "~/.config/cloud/measures" }
    const read = { ...live, name: "READ", what: "publish-token", environment: "none", lives_in: "~/.mstack/keys/npm-facturas" }
    const tools = [{ name: "the cloud", token_files: ["~/.config/cloud/measures"], prints: [] }]
    expect(broken("credentials", header("credentials", { credentials: [own, git, measure, read], tools, packages: "READ" }))).toEqual([])
    expect(broken("credentials", header("credentials", { credentials: [{ ...read, lives_in: "~/.npmrc" }], packages: "READ" }))).toEqual(["credential-place"])
    expect(broken("credentials", header("credentials", { credentials: [measure], tools: [] }))).toEqual(["credential-place"])
    for (const lives_in of ["AWS Secrets Manager, /facturas/database", "https://console.example.com/keys/a.json", "A secret of the pipeline, in the repository's secrets",
      "Vercel, environment variable DATABASE_URL of the project", "AWS Secrets Manager, prod/db.json", "Vercel environment variable DATABASE_URL", "AWS/SecretsManager, db", "github.com/me/shop, secret DATABASE_URL",
      "Environment secrets of GitHub, production", "Repository secrets of GitHub, DATABASE_URL", "arn:aws:secretsmanager:eu-west-1:1:secret:prod/db", "vault://prod/db", "Fly.io, DATABASE_URL", "Code signing at Apple"
    ]) {
      expect(broken("credentials", inventory({ lives_in })), lives_in).toEqual([])
    }
    for (const expires of ["with each job", "Not later than one hour after it is made", "No more than a day"]) {
      expect(broken("credentials", inventory({ rotation: { expires } })), expires).toEqual([])
    }
    for (const logged_in of ["No-IP audit log", "The log of the store", "Notary, its log of access"]) {
      expect(broken("credentials", inventory({ logged_in })), logged_in).toEqual([])
    }
  })

  it("never says the value that it refuses", () => {
    const all = Result.match(acceptRecord(recordKinds.credentials, inventory({ [madeUp]: madeUp, value: "words of nobody" }), today), {
      onFailure: (faults) => faults.map(({ satisfy, says }) => says + satisfy).join(),
      onSuccess: () => ""
    })
    expect(all).toMatch(/line \d+ has/)
    expect(all).not.toContain(madeUp)
    expect(all).not.toContain("words of nobody")
  })

  it("holds a draft of an architecture to nothing but its headings", () => {
    const empty = good.architecture.replace(/^(?!#|---|\w+:).+\n|^### .+\n|^- .+\n/gm, "")
    expect(broken("architecture", header("architecture", { state: "drafting", fresh_read: null }, empty))).toEqual([])
  })

  it("keeps old research fields as data when a 2.0.3 record is written again", () => {
    const said = { says: "It holds", rests: true }
    const extra = {
      quotes: [{ ...said, source: "s1" }, { ...said, url: "https://example.com", quote: "It holds.", version: null, source: null, why: "not found" }],
      remembered: [{ says: "It held before", rests: false }],
      checks: { point: "place", statements: [{ source: "s1", says: said.says, result: "supports" }] }
    }
    const kind = recordKinds.research
    const record = Result.getOrThrow(acceptRecord(kind, header("research", extra), today))
    const again = Result.getOrThrow(readRecord(kind, Result.getOrThrow(printRecord(kind, record))))
    expect(again.header).toMatchObject(extra)
    expect(again.sections).toEqual(record.sections)
  })

  it("a decision names the one that it replaces", () => {
    expect(broken("decision", header("decision", { replaces: "2026-12-01-provider" }))).toEqual([])
    expect(broken("decision", header("decision", { replaces: "the first one" }))).toEqual(["record-schema"])
  })

  it("reads a merged change from before the queue was required", () => {
    const merged = { at, commit: "1a2b3c4d", reviewed_commit: "2a3b4c5d", rounds: 1, batch: null }
    expect(broken("change", header("change", { outcome: "merged", merged }))).toEqual([])
  })

  it("drops retired fields from a 2.0.3 project.yaml and change, and refuses unknown nested keys", () => {
    const { header: project } = Result.getOrThrow(acceptRecord(recordKinds.project, good.project, today))
    const current = without("project", ", review_rounds: 5").replace(", after_two_failures: { model: three }", "")
    expect(project).toStrictEqual(Result.getOrThrow(acceptRecord(recordKinds.project, current, today)).header)
    expect(project.limits).toStrictEqual({ open_changes: "none" })
    expect(project.roles).toHaveProperty("writer", { model: "one", effort: "high", pool: "main" })
    expect(broken("project", good.project.replace("review_rounds", "review_round"))).toEqual(["record-schema"])
    expect(broken("project", good.project.replace("after_two_failures", "after_two_failure"))).toEqual(["record-schema"])
    const change = header("change", { no_product: "Already agreed" })
    expect(Result.getOrThrow(acceptRecord(recordKinds.change, change, today)).header).not.toHaveProperty("no_product")
    expect(Result.getOrThrow(acceptRecord(recordKinds.change, change.replace("no_product", "no_products"), today)).header).toHaveProperty("no_products", "Already agreed")
  })

  it("accepts the project's own environment names", () => {
    const check = (environments: string[]) => broken("project", header("project", { environments }))
    expect(broken("project", good.project)).toEqual([])
    expect(check(["Development", "Staging", "Production"])).toEqual([])
    expect(check(["Development", "Production"])).toEqual([])
    expect(check(["Development"])).toEqual([])
    expect(check(["Preview", "Production"])).toEqual([])
    expect(check([])).toEqual([])
  })

  it("opens a 2.0.3 project without using its retired role", () => {
    const row = { model: "one", effort: "high", pool: "main" }
    const roles = { writer: row, "swarm-lead": row, "swarm-lead/web": row }
    const capabilities = { browser: { command: ["browser"], roles: ["writer", "swarm-lead"] } }
    const project = Result.getOrThrow(acceptRecord(recordKinds.project, header("project", { roles, capabilities }), today))
    expect(project.header.roles).toEqual({ writer: row })
    expect(project.header.capabilities?.browser?.roles).toEqual(["writer"])
    expect(broken("project", header("project", { roles: { unknown: row } }))).toEqual(["record-schema"])
  })

  it("does not give the reviewer a model of the writer", () => {
    const check = (roles: Record<string, unknown>) => {
      const project = Result.getOrThrow(acceptRecord(recordKinds.project, header("project", { roles }), today))
      return refusals([reviewerHasOtherModel], project.header, today).map(({ says }) => says)
    }
    const row = (model: string, more = {}) => ({ model, effort: "high", pool: "main", ...more })
    expect(check({ writer: row("one"), reviewer: row("two") })).toEqual([])
    expect(check({ writer: row("one") })).toEqual([])
    expect(check({ writer: row("one", { by_kind: { fix: { model: "two" } } }), reviewer: row("two") })).toHaveLength(3)
    expect(check({ writer: row("one"), reviewer: row("two"), "reviewer/web": row("one") })).toEqual(["the reviewer of web has a model of the writer: one"])
  })
})

describe("files that are not records", () => {
  const accounts = `format: "2.0"
accounts:
  - { id: plan-1, provider: some-plan }
  - { id: key-1, provider: some-key, key: file:mstack-key-1, monthly_usd: 40 }
pools: { main: { account: plan-1, projects: all } }
`
  const mstack = `format: "2.0"
base: main
checks: { full: npm test, timeout_minutes: 20, slots: 1 }
product: [web]
merge: { push: none }
`
  const entry = { name: "facturas", path: "/x", host: null, controller: null }
  const edited = (text: string, changes: Record<string, unknown>) => Result.getOrThrow(editYaml(text, changes))
  it.each([
    [{ command: "npm run dev", ready: { path: "/health" } }, true],
    [{ command: "npm run dev", ready: { command: "npm run is-up" }, timeout_seconds: 90 }, true],
    [{ command: "npm run dev", ready: { path: "health" } }, false],
    [{ command: "npm run dev", ready: { path: "/health", command: "npm run is-up" } }, false],
    [{ command: "npm run dev" }, false],
    [{ command: "npm run dev", ready: { path: "/" }, timeout_seconds: 0 }, false],
    [{ command: "npm run dev", ready: { path: "/" }, keys: "x" }, false]
  ])("the `serve` %j is accepted: %s", (serve, accepted) => {
    expect(Result.isSuccess(readYamlFile(yamlFiles.mstack, edited(mstack, { serve })))).toBe(accepted)
  })

  it("ignores the old queue settings and refuses the removed merge mode", () => {
    const read = (merge: unknown) => readYamlFile(yamlFiles.mstack, edited(mstack, { merge }))
    expect(Result.getOrThrow(read({ with: "queue", command: null, push: "origin" })).merge).toStrictEqual({ push: "origin" })
    const refused = read({ with: "command", command: "exit 0", push: "none" })
    expect(Result.isFailure(refused) && refused.failure.says).toContain("merge.with")
  })

  it("drops checks.slots from a 2.0.3 mstack.yaml but refuses other unknown keys", () => {
    const file = Result.getOrThrow(readYamlFile(yamlFiles.mstack, mstack))
    expect(file).toStrictEqual(Result.getOrThrow(readYamlFile(yamlFiles.mstack, mstack.replace(", slots: 1", ""))))
    expect(file.checks).toStrictEqual({ full: "npm test", timeout_minutes: 20 })
    expect(Result.isFailure(readYamlFile(yamlFiles.mstack, mstack.replace("slots", "slot")))).toBe(true)
  })

  it("quick checks that nobody filled in are none", () => {
    const quickOf = (quick: unknown) => Result.map(readYamlFile(yamlFiles.mstack, edited(mstack, { checks: { quick, full: "npm test", timeout_minutes: 20 } })), ({ checks }) => checks)
    expect(Result.getOrThrow(quickOf(null))).toStrictEqual({ full: "npm test", timeout_minutes: 20 })
    expect(Result.getOrThrow(quickOf("npm run quick")).quick).toBe("npm run quick")
    for (const no of ["", 3]) expect(Result.isFailure(quickOf(no))).toBe(true)
  })

  const fileCases: ReadonlyArray<readonly [string, keyof typeof yamlFiles, string]> = [
    ["prepare-inputs", "mstack", edited(mstack, { prepare: "npm ci" })],
    ["account-once", "accounts", edited(accounts, { accounts: [{ id: "plan-1", provider: "a" }, { id: "plan-1", provider: "a" }] })],
    ["account-key", "accounts", edited(accounts, { accounts: [{ id: "plan-1", provider: "a", monthly_usd: 3 }] })],
    ["account-known", "accounts", edited(accounts, { pools: { main: { account: "nobody", projects: "all" } } })],
    ["account-known", "accounts", edited(accounts, { used: { facturas: { "some-key": "plan-1" } } })],
    ["project-once", "projects", edited(`format: "2.0"\n`, { projects: [entry, entry] })]
  ]
  const check = (name: keyof typeof yamlFiles, text: string) => {
    const file = yamlFiles[name] as (typeof yamlFiles)["machine"]
    return checkYamlFile(file, Result.getOrThrow(readYamlFile(file, text)), today).map((refused) => refused.rule)
  }

  it("the good ones break nothing", () => {
    expect(check("mstack", mstack)).toEqual([])
    expect(check("accounts", accounts)).toEqual([])
    expect(check("projects", edited(`format: "2.0"\n`, { projects: [entry] }))).toEqual([])
  })

  it("pool choices stay with their provider and a lift needs a known provider, words and a day", () => {
    const file = (id: string, provider: string, lift: object) => edited(accounts, {
      by_pool: { facturas: { main: id } }, several: { [provider]: lift }
    })
    const lift = { words: "Usa varias", day: today }
    expect(check("accounts", file("plan-1", "some-plan", lift))).toEqual([])
    expect(check("accounts", file("key-1", "some-plan", lift))).toEqual(["account-known"])
    expect(check("accounts", file("plan-1", "unknown", lift))).toEqual(["account-known"])
    for (const bad of [{ ...lift, words: "  " }, { words: "Usa varias" }]) {
      expect(Result.isFailure(readYamlFile(yamlFiles.accounts, file("plan-1", "some-plan", bad)))).toBe(true)
    }
  })

  it.each(fileCases)("%s refuses a file %s", (id, name, text) => {
    expect(check(name, text)).toEqual([id])
  })

  it("provokes every rule", () => {
    const provoked = new Set(fileCases.map(([id]) => id))
    const all = Object.values(yamlFiles).flatMap((file) => file.rules.map(({ id }) => id))
    expect(all.filter((id) => !provoked.has(id))).toEqual([])
  })

  it("has no place for a key, and does not repeat one that somebody wrote", () => {
    const key = "abcdef0123456789abcdef"
    const refused = readYamlFile(yamlFiles.accounts, edited(accounts, { accounts: [{ id: "k", provider: "p", key, monthly_usd: 1 }] }))
    expect(Result.isFailure(refused) && refused.failure.message).toContain("where the key is kept")
    expect(Result.isFailure(refused) && refused.failure.message).not.toContain(key)
  })

  it("reads a portfolio, and a controller with no chat yet", () => {
    for (const text of ['format: "2.0"\nprojects: [agenda, agenda-desktop]\n', 'format: "2.0"\nproject: /x\nchat: null\n']) {
      expect(Result.isSuccess(readYamlFile(yamlFiles.controller, text))).toBe(true)
    }
    expect(Result.isFailure(readYamlFile(yamlFiles.controller, 'format: "2.0"\nproject: /x\nprojects: [agenda]\n'))).toBe(true)
  })
})

describe("what a role hands over", () => {
  it("a report of before, in its fields, is one text", () => {
    const body = "commit: 1a2b3c4d\nround: 1\nreport:\n  changed: The date\n  not_done: nothing\n"
    expect(Result.getOrThrow(readMessageBody("review.requested", body))).toMatchObject({ report: "changed: The date\nnot_done: nothing\n" })
  })

  const finding = { id: "f1", text: "x" } as ReviewText["findings"][number]
  const reviews = (value: Partial<ReviewText>, more: Partial<ReviewOf> = {}) =>
    refusals(reviewRules, { verdict: "pass", rows: [], text: { answers: [], findings: [], backlog: [], ...value }, ...more }, today).map(
      (refused) => refused.rule
    )

  it("a verdict", () => {
    expect(reviews({})).toEqual([])
    expect(reviews({}, { rows: ["danger"] })).toEqual(["review-answers"])
    expect(reviews({}, { verdict: "fail", rows: ["danger"] })).toEqual(["review-finding"])
    expect(reviews({ findings: [finding] })).toEqual(["review-finding"])
    expect(reviews({ findings: [finding, finding] }, { verdict: "fail" })).toEqual(["review-finding-once"])
    expect(reviews({ findings: [finding] }, { verdict: "fail" })).toEqual([])
  })

  it("a finding of before, in four parts, is one text", () => {
    const { findings } = Schema.decodeUnknownSync(ReviewText)({ answers: [], findings: [{ id: "f1", blocks: "data-loss", where: "a.ts:1", ran: "it", saw: "one", expected: "two" }], backlog: [] })
    expect(findings).toEqual([{ id: "f1", blocks: "data-loss", text: "a.ts:1. Ran: it. Saw: one. Expected: two" }])
  })
})

it("reads YAML with no surprise", () => {
  expect(parseYaml("a: yes\nb: 22:00\nc: 2026-12-23\n")).toEqual(Result.succeed({ a: "yes", b: "22:00", c: "2026-12-23" }))
})

it("the results of the checks end with the first exception that is not past", () => {
  const until = (...days: ReadonlyArray<string>) => ({ rules: [], exceptions: days.map((day) => ({ ...exception, until: day })) }) as unknown as Parameters<typeof nextExpiry>[0]
  expect(nextExpiry(until("2020-01-01", "2027-03-01", "2027-01-31"), "2026-12-23")).toBe("2027-01-31")
  expect(nextExpiry(until("2026-12-23", "2027-01-31"), "2026-12-23")).toBe("2026-12-23")
  expect(nextExpiry(until("2020-01-01"), "2026-12-23")).toBeUndefined()
})
