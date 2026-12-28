import { readFileSync } from "node:fs"
import { Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { assetPath } from "../program/assets.ts"
import {
  Capabilities,
  checkRecord,
  checkYamlFile,
  Day,
  decodeWith,
  encodeWith,
  parseMarkdown,
  parseYaml,
  printRecord,
  printYamlFile,
  readRecord,
  readYamlFile,
  recordKinds,
  ReviewText,
  RoleRow,
  yamlFiles
} from "./index.ts"
import type { RecordKind, YamlFile } from "./index.ts"
import type { Header } from "./records/record.ts"

const today = Day.make("2026-12-23")

describe("records", () => {
  /** A stored record must survive a round trip, even when a content rule would refuse a new write. */
  const record = <S extends Header>(one: RecordKind<S>, text: string, breaks: ReadonlyArray<string> = []) =>
    it(`${one.kind} decodes, and encodes back with nothing lost`, () => {
      const parse = one.form === "yaml" ? parseYaml : parseMarkdown
      const value = Result.getOrThrow(readRecord(one, text))
      const printed = Result.getOrThrow(printRecord(one, value))
      expect(Result.getOrThrow(parse(printed))).toEqual(Result.getOrThrow(parse(text)))
      expect(checkRecord(one, value, today).map(({ rule }) => rule)).toEqual(breaks)
    })

  record(recordKinds.project, `format: "2.0"
rev: 7
name: Facturas
goal: "Que un estudio contable facture sin errores de fecha."
reality_test: "Tres estudios la usan un mes sin pedir ayuda."
level: pilot
environments: [Development, Staging, Production]
owner_language: es
lines: [web, core, infrastructure]
roles:
  general-cto:  { model: <model>,          effort: high,   pool: main }
  infrastructure-cto: { model: <model>,    effort: high,   pool: main }
  line-cto:     { model: <model>,          effort: medium, pool: main }
  writer:       { model: <model>,          effort: high,   pool: main,
                  by_kind: { question: { effort: medium } } }
  reviewer:     { model: <another model>,  effort: high,   pool: main }
  line-cto/web: { model: <model>,          effort: medium, pool: main }
  researcher:   { model: <model>,          effort: medium, pool: main }
  architect:    { model: <model>,          effort: high,   pool: main }
capabilities:
  browser: { command: [npx, "<package>@<exact version>"], roles: [writer, reviewer] }
  mcp: []
limits:
  open_changes: none
retention_days: 90
`)

  record(recordKinds.backlog, `---
format: "2.0"
rev: 3
id: WEB-014
line: web
milestone: m2
priority: 140
state: open
request: 2026-12-23-invoice-dates
after: [WEB-012]
blocked_by: null
serves: "Las fechas de las facturas salen bien."
opens: itself
kind: fix
goal: "An invoice shows the date of the customer's time zone, in the list and in the PDF."
left_out: "The format of the date, and any invoice already sent."
proof: "Open an invoice of a customer in Tokyo made at 23:30 UTC: list and PDF show the next day."
touches: [src/web/lib/dates.ts, src/pdf]
marked_at: 1a2b3c4d
---
# La fecha de la factura sale con un día menos para clientes de Asia
`)

  record(recordKinds.change, `---
format: "2.0"
rev: 2
name: invoice-dates
item: WEB-014
line: web
kind: fix
replaces: null
goal: "An invoice shows the date of the customer's time zone, in the list and in the PDF."
left_out: "The format of the date, and any invoice already sent."
proof: "Open an invoice of a customer in Tokyo made at 23:30 UTC: list and PDF show the next day. A test with that case fails on main."
touches: [src/web/lib/dates.ts, src/pdf]
after: []
architecture: null
no_architecture: null
opened: { at: 2026-12-23T10:04:00Z, by: line-cto/web, base: 1a2b3c4d }
outcome: merged
merged: { at: 2026-12-23T12:00:00Z, commit: 1a2b3c4d, reviewed_commit: 1a2b3c4d, rounds: 1, batch: b-0192 }
---
## Reports
Changed the date in the list and PDF.
## Reviews
Passed the date check in both places.
`)

  record(recordKinds.request, `---
format: "2.0"
rev: 1
state: taken
items: [WEB-014]
risk: Medium
limit:
  words: "no de noche, y hasta la mitad del plan"
  not_between: ["22:00", "08:00"]
  time_zone: America/Argentina/Buenos_Aires
  until_used_percent: 50
limit_draft: null
product_asked: null
evidence: null
tried: null
---
## Pedido
Quiero que se vea la fecha local.
`)

  record(recordKinds.decision, `---
format: "2.0"
rev: 1
kind: money
state: asked
asked_by: general-cto
blocks: [WEB-020]
replaces: 2026-12-01-invoice-provider
options:
  - { key: A, text: "…", cost: "USD 20 por mes", recommended: true }
  - { key: B, text: "…", cost: "nada" }
answer: null
---
# ¿Pagamos por el proveedor?
## Caso
El proveedor cobra por mes.
`)

  record(recordKinds.notice, `---
format: "2.0"
rev: 1
kind: milestone
evidence: ["…"]
---
# Facturas sin errores de fecha
`)

  record(recordKinds.milestones, `format: "2.0"
rev: 1
milestones:
  - { id: m2, title: "Facturas sin errores de fecha", state: open, done_when: ["…"], evidence: null, lesson: null }
`)

  record(recordKinds.research, `---
format: "2.0"
rev: 1
state: asked
asked_by: line-cto/web
commit: 1a2b3c4d
group: 7f1c0000-0000-4000-8000-000000000000
decides: "Whether the PDF library can take a time zone"
known: "The library is at version 4.1 and draws the date itself"
enough: "A run that shows it, or its code"
model: any
quotes:
  - { says: "It takes a zone since version 4", rests: true, url: "https://…", quote: "…", version: "4.1" }
remembered:
  - { says: "Version 3 had none", rests: false }
---
## Question
## Answer
## Sources
Library manual, version 4.1.
## Against
Test with two time zones.
`, ["research-question"])

  record(recordKinds.rules, `format: "2.0"
rev: 1
rules:
  - id: no-float-money
    rule: Money is never a float.
    held_by: { check: scripts/check-money.ts }
exceptions:
  - { rule: no-float-money, path: src/legacy/tax.ts, until: 2027-01-31, approved_by: general-cto, reason: "…" }
`)

  record(recordKinds["architecture-target"], `---
format: "2.0"
rev: 5
from: 2026-12-23-target
goal: "…"
goal_source: product.md
stage: 1-lanzamiento
read_at: { cron: "0 9 * * 1", time_zone: UTC }
conditions:
  - { id: c1, says: "…", source: "decisions/…", affects: [data-storage, aviso-duplicado], at: 2026-12-23 }
doors:
  - { id: identidad-del-cliente, decided: "…", point: identidad-del-cliente }
stages:
  - { n: 1, slug: lanzamiento, because: behaviour, line: "…" }
  - { n: 2, slug: crecimiento, because: amount, line: "…" }
meanings:
  - { word: "cliente", means: "…" }
---
## The goal
## What it needs at the goal
## The doors
## The way there
## Inventory
`)

  record(recordKinds["architecture-stage"], `---
format: "2.0"
rev: 2
n: 1
state: current
from: 2026-12-23-first-stage
serves: { says: "…", source: "…" }
triggers:
  - { id: escrituras, measure: db-writes, unit: per second, when: over, near: 40, full: 60, lead: "…" }
replaced: [{ part: "…", at: 2-crecimiento, seam: "…" }]
security: { secrets_live: "…", identities: "…", reaches_production: "…", revoking: "…", debugging: "…", backup_keys: "…" }
cost: [{ provider: "…", monthly: 20, currency: "…", source: "…" }]
---
## What runs
## Security
## The next transition
## Inventory
`)

  record(recordKinds["architecture-point"], `---
format: "2.0"
rev: 3
from: 2026-12-23-target
door: true
irreversible: false
novel: false
states:
  - { at: 1-lanzamiento, state: closed }
  - { at: goal, state: to-confirm, confirm: { what: "…", passes: "…", item: CORE-021, showed: null } }
decided: null
reopens: null
question: null
rests_on: []
means: []
---
## The point
## What has to hold
## What is accepted when it cannot hold
## Options
## Decision
## Attack
`)

  record(recordKinds.credentials, `format: "2.0"
rev: 4
credentials:
  - name: DATABASE_URL
    what: runtime-secret
    environment: production
    created_by: owner
    lives_in: "…"
    used_by: [api]
    can: "…"
    rotation: { due: 2027-03-01, how: runbooks/rotate-database.md }
    revoke: { by: owner, how: "…" }
    logged_in: "The log of access of the store"
  - name: npm-read
    what: publish-token
    environment: none
    created_by: owner
    lives_in: ~/.mstack/keys/npm-<project>
    used_by: [prepare]
    can: "Read the private packages"
    rotation: { due: 2027-03-01, how: "…" }
    revoke: { by: owner, how: "…" }
    logged_in: "The log of access of the store"
tools:
  - { name: "…", token_files: ["~/…"], prints: ["<command that prints a token>"] }
test_keys: config/test.env
packages: npm-read
`)

  record(recordKinds.product, `---
format: "2.0"
rev: 4
state: draft
ask: 2026-12-23-cenas
round: 3
closed: null
doubts:
  - "¿Por dónde empezamos? A. Las recetas rápido, después el prototipo (recomiendo). B. El prototipo primero."
users:
  - { who: "Ana", kind: person, owner: true, job: "Saber qué cocinar cada noche y qué comprar, sin pensarlo cada día" }
  - { who: "El agente que Ana conecta por MCP", kind: agent, owner: false, job: "Armar la lista de compras sin abrir la pantalla" }
appetite: "Una etapa hasta que Ana pruebe el prototipo"
places:
  - place: Menú
    area: null
    does: "Ver qué cocina cada noche para 6 personas, con sus cantidades"
    needs: "Recetas con ingredientes y cantidades, por porción"
    from: source-not-looked
risks: [feasibility, usability, value, viability]
ideas:
  - idea: "Las 40 recetas guardadas dicen para cuántas personas son"
    check: "Una muestra: ¿cuáles dicen las porciones?"
    changes: "El selector de recetas y la lista de compras"
    state: wrong
start: null
areas: []
---
`)

  record(recordKinds["product-ask"], `---
format: "2.0"
rev: 2
for: sheet
state: answered
asked_by: general-cto
commit: 1a2b3c4d
requests: [2026-12-23-cenas]
milestone: null
closed: null
---
## Qué se pide
## Respuesta
La ficha está lista.
`, ["product-asked"])

  record(recordKinds["product-round"], `---
format: "2.0"
rev: 2
ask: 2026-12-23-cenas
by: owner
request: null
at: 2026-12-23T15:04:00.000Z
state: answered
understood: null
start: null
---
## Palabras
Quiero armar las cenas por cantidad de personas.
## Cambios
Agregué la cantidad de personas al menú.
`)
})

describe("configuration", () => {
  /** Compare the YAML values so formatting changes cannot hide a missing field. */
  const file = <S extends Schema.Codec<unknown, unknown>>(one: YamlFile<S>, text: string) =>
    it(one.name, () => {
      const value = Result.getOrThrow(readYamlFile(one, text))
      expect(checkYamlFile(one, value, today)).toEqual([])
      const printed = Result.getOrThrow(printYamlFile(one, value))
      expect(Result.getOrThrow(parseYaml(printed))).toEqual(Result.getOrThrow(parseYaml(text)))
    })

  file(yamlFiles.mstack, `format: "2.0"
base: main
prepare: npm ci
prepare_inputs: [package.json, package-lock.json]
checks:
  quick: npm run check:quick
  full: npm run check
  target_minutes: 5
  timeout_minutes: 20
judges: [package.json, scripts/, vitest.config.ts]
start: docs/run-the-product.md
serve:
  command: npm run dev -- --port "$MSTACK_PORT_BASE"
  ready: { path: /health }
  timeout_seconds: 60
product: [web]
danger: [src/payments, src/auth]
documents: [docs/, README.md]
ignore_paths: [docs/]
infrastructure_read_at: { cron: "0 9 * * *", time_zone: UTC }
merge:
  push: origin
`)

  file(yamlFiles.controller, `format: "2.0"
project: /Users/…/facturas
host: null
chat: { tool: claude, id: 5f2c…, registered_at: 2026-12-23T09:00:00Z }
`)

  file(yamlFiles.accounts, `format: "2.0"
accounts:
  - { id: plan-1, provider: chatgpt-plan, identity: "b***@example.com", identity_sha256: 2dcfeb08714aad9f9651dd6aa245dd07aabdf27d0ae9c84fc867ac29093531a6, quota_from: ~/.codex, consent: { background-work: 2027-01-04, keep-paid-credits-off: 2027-01-04 } }
  - { id: plan-2, provider: chatgpt-plan, identity: "c***@example.com", identity_sha256: 997661eecb574111f6dba41985ff89694db2f8213e37ef8a2160159f7b05bb61, consent: { background-work: 2027-01-04, keep-paid-credits-off: 2027-01-04 } }
  - { id: key-1,  provider: deepseek-key, key: file:mstack-key-1, monthly_usd: 40 }
pools:
  main:  { account: plan-1, projects: all }
  spare: { account: key-1, projects: [facturas] }
used: { facturas: { chatgpt-plan: plan-2 } }
`)

  file(yamlFiles.providers, readFileSync(assetPath("providers.yaml"), "utf8"))


  it("the verdict of a review", () => {
    const yaml = parseYaml(`answers:
  - { row: danger, ran: "…", base: "what the base showed", branch: "what the branch showed" }
findings:
  - { id: f1, text: "src/x.ts:41 gives the 30th for the 31st in normal use: …" }
backlog: []
`)
    const review = Result.getOrThrow(Result.flatMap(yaml, decodeWith(ReviewText, "test")))
    expect(Result.getOrThrow(encodeWith(ReviewText, "test")(review))).toEqual(Result.getOrThrow(yaml))
  })

  it("a row of the table of models, and the tools of a project", () => {
    const writer = `writer: { model: <model>, effort: high, pool: main,
          by_kind: { question: { effort: medium } } }
`
    const tools = `capabilities:
  browser:       { command: [mstack-browser], roles: [writer, reviewer] }
  ios-simulator: { command: [mstack-simulator], roles: [writer, reviewer], slots: 1 }
  mcp:
    - { name: sentry, command: [sentry-mcp], roles: [operator, writer], writes: false }
`
    const Part = Schema.Struct({ writer: Schema.optionalKey(RoleRow), capabilities: Schema.optionalKey(Capabilities) })
    for (const text of [writer, tools]) {
      const value = Result.getOrThrow(Result.flatMap(parseYaml(text), decodeWith(Part, "test")))
      expect(Result.getOrThrow(encodeWith(Part, "test")(value))).toEqual(Result.getOrThrow(parseYaml(text)))
    }
  })
})
