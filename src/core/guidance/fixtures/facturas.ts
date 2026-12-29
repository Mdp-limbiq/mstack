import { Effect, Layer } from "effect"
import { layerRecords } from "../../../../test/support/records.ts"
import { layerMachineStore, layerStore } from "../../../../test/support/store.ts"
import { ownerText } from "../../../owner-text/index.ts"
import { layer as layerFiles } from "../../../platform/files.ts"
import { printYaml } from "../../schema/codec.ts"
import { Address } from "../../schema/address.ts"
import type { Reader } from "../../schema/address.ts"
import { ChangeName, Commit, Sha256, Time, TreeKey, Uuid } from "../../schema/ids.ts"
import type { Line } from "../../schema/ids.ts"
import type { MstackYaml } from "../../schema/records/mstack-yaml.ts"
import { ctoOfLine } from "../../schema/records/project.ts"
import type { Project as ProjectRecord } from "../../schema/records/project.ts"
import type { ReviewScope, ReviewText } from "../../schema/records/review.ts"
import { Refused } from "../../schema/errors.ts"
import { Place } from "../../program/place.ts"
import type { ControllerFolder } from "../../program/place.ts"
import { Duties } from "../../services/duties.ts"
import type { OwedNow } from "../../services/duties.ts"
import { Git } from "../../services/platform.ts"
import { Stages } from "../../services/stages.ts"
import type { ChangeFacts, ChangeNow, ChecksNow } from "../../services/stages.ts"
import type { Stage } from "../../schema/stages.ts"
import type { ReviewRow } from "../../schema/tables/index.ts"
import { Store } from "../../services/store.ts"
import { Workspaces } from "../../services/workspaces.ts"
import { defaultProject } from "../../../../test/support/world.ts"
import { layerGuidance } from "../index.ts"
import { filledOf } from "../brief.ts"
import { textOf } from "../template.ts"

/** Read facts without depending on the wording around them. */
export const valuesOf = (who: string) => Effect.map(filledOf(address(who), new Set()), ({ slots }) =>
  Object.fromEntries(Object.entries(slots).flatMap(([name, value]) =>
    value !== undefined && "text" in value ? [[name, textOf(value)] as const] : [])))

export const base = Commit.make("1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d")
export const today = "2026-12-23"
export const at = (hour: string, day = today) => Time.make(`${day}T${hour}:00Z`)
export const uuid = (number: number) => Uuid.make(`00000000-0000-4000-8000-${String(number).padStart(12, "0")}`)
export const address = (text: string) => Address.make(text)

const page = (header: object, body: string) => `---\n${printYaml({ format: "2.0", rev: 1, ...header })}---\n${body}`

export const changeFile = (
  name: string,
  header: Readonly<Record<string, unknown>> = {}
): Readonly<Record<string, string>> => ({
  [`changes/${name}.md`]: page({
    name,
    item: "WEB-014",
    line: "web",
    kind: "fix",
    replaces: null,
    goal: "an invoice shows the date of the customer's time zone, in the list and in the PDF.",
    left_out: "the format of the date, and any invoice already sent.",
    proof:
      "open an invoice of a customer in Tokyo made at 23:30 UTC. The list and the PDF show the next day. A test with that case fails on `main`.",
    touches: ["web/lib/dates.ts", "web/pdf/invoice.ts"],
    after: [],
    architecture: null,
    no_architecture: null,
    opened: { at: at("09:00"), by: "line-cto/web", base },
    outcome: "open",
    ...header
  }, "## Reports\n\n## Reviews\n")
})

export const itemFile = (id: string, title: string, header: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, string>> => ({
  [`backlog/${id}.md`]: page({
    id,
    line: "web",
    milestone: "m1",
    priority: 1,
    state: "open",
    request: "2026-12-20-invoice-dates",
    after: [],
    blocked_by: null,
    serves: "invoices with no mistake in the date",
    opens: "cto",
    ...header
  }, `# ${title}\n`)
})

export const decisionFile = (id: string, question: string, header: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, string>> => ({
  [`decisions/${id}.md`]: page({
    kind: "product",
    state: "asked",
    asked_by: "general-cto",
    blocks: [],
    options: [{ key: "A", text: "Una", cost: "nada", recommended: true }, { key: "B", text: "Otra", cost: "5 USD por mes" }],
    answer: null,
    ...header
  }, `# ${question}\n\n## Caso\nUna factura de Tokio.\n`)
})

export const architectureText = `# The dates

## Problem
An invoice of Tokyo has the date of the day before.

## What already exists
- The time zone of a customer: reuse, web/lib/zones.ts

## Options
### On the server
It costs nothing.
### In the browser
It costs nothing, and the PDF stays wrong.

## Decision
On the server.

## Critical points
There is none.

## Inventory
- data-storage: decided, the dates stay as text

## Failures
A customer with no time zone gets the one of the company.

## Plan
1. web/lib/dates.ts
`

export const architectureFile = (
  id: string,
  header: Readonly<Record<string, unknown>> = {},
  text = "# The dates\n"
): Readonly<Record<string, string>> => ({
  [`architecture/adr/${id}.md`]: page({
    state: "drafting",
    asked_by: "line-cto/web",
    items: [],
    must_hold: [],
    left_out: "the rest",
    states: "no",
    model: null,
    fresh_read: null,
    kind: "change",
    points: [],
    stage: null,
    conditions: [],
    closes_door: null,
    takes_place_of: null,
    level: 1,
    signs: [],
    ...header
  }, text)
})

export const researchFile = (id: string, question: string, header: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, string>> => ({
  [`research/${id}.md`]: page({
    state: "asked",
    asked_by: "line-cto/web",
    commit: base,
    group: uuid(900),
    decides: "whether the date is made on the server",
    known: "the store keeps UTC",
    enough: "one file and line that shows it",
    model: "any",
    ...header
  }, `# ${question}\n\n## Question\n${question}\n`)
})

export const requestFile = (id: string, title: string, header: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, string>> => ({
  [`requests/${id}.md`]: page({
    state: "done",
    items: ["WEB-014"],
    limit: null,
    limit_draft: null,
    evidence: ["Se abrió la factura de Tokio y mostró el 4 de marzo"],
    tried: null,
    ...header
  }, `# ${title}\n\n## Pedido\nQue las facturas salgan con su fecha.\n`)
})

export interface Asked {
  readonly project?: Partial<typeof ProjectRecord.Encoded>
  readonly yaml?: Partial<typeof MstackYaml.Encoded>
  /** Files of the records, by path. */
  readonly records?: Readonly<Record<string, string>>
  readonly stage?: Partial<Record<string, StageNow | "none">>
  readonly owed?: ReadonlyArray<{ readonly address: string; readonly says: string; readonly since: Time; readonly waits_for?: "limit" | "cto" | "owner" | "reply" }>
  readonly controller?: ControllerFolder
  readonly mstackHome?: string
  readonly folder?: string
  readonly host?: string
  /** What git has. Without it, a base with no files. */
  readonly git?: Layer.Layer<Git>
}

export interface StageNow {
  readonly stage: Stage
  readonly highRisk?: boolean
  readonly quick?: ChecksNow
  readonly full?: ChecksNow
  readonly scope?: ReviewScope
  readonly passed?: Commit
}

const emptyGit = Layer.succeed(Git, {
  resolve: () => Effect.succeed(base),
  readFile: () => Effect.succeed(undefined),
  listFiles: () => Effect.succeed([])
} as unknown as Git["Service"])

/** It reads the submissions and the reviews of the store, and the test says the rest. */
const stagesOf = (known: Partial<Record<string, StageNow | "none">>, project: Partial<typeof ProjectRecord.Encoded>) =>
  Layer.effect(Stages, Effect.gen(function*() {
    const store = yield* Store
    const of = Effect.fnUntraced(function*(name: ChangeName) {
      const now = known[name] ?? { stage: "writing" as const }
      if (now === "none") return yield* new Refused({ rule: "no-such-change", says: `there is no change \`${name}\``, satisfy: "Look at `status`" })
      const submissions = yield* store.rows("submission", { change: name }, { order: ["number"] })
      const directions = yield* store.rows("direction", { change: name }, { order: ["at"] })
      const reviews = yield* store.rows("review", { subject_kind: "change", subject: name as never }, { order: ["round"] })
      const facts: ChangeFacts = {
        change: {
          name,
          item: null,
          line: "web" as Line,
          kind: "fix",
          writer: address(`writer/${name}`),
          opened_base: base,
          into: null,
          swarm: false,
          state: "open",
          touches: [],
          opened_at: at("09:00"),
          ended_at: null
        } as ChangeFacts["change"],
        level: project.level ?? "pilot",
        highRisk: now.highRisk ?? false,
        hasQuick: true,
        submissions,
        last: submissions.at(-1),
        quick: now.quick ?? "none",
        full: now.full ?? "none",
        attempts: [],
        reviews,
        directions,
        approvals: [],
        batches: []
      }
      const round = 1 + reviews.filter(({ state }) => state === "failed").length
      return {
        stage: now.stage,
        since: at("10:42"),
        owes: now.stage === "approving" ? null : address(`writer/${name}`),
        facts,
        round,
        scope: now.scope ?? (round === 1 ? "full" : "repair"),
        passed: now.passed
      } satisfies ChangeNow
    })
    return {
      of,
      open: Effect.forEach(Object.keys(known), (name) => of(ChangeName.make(name))),
      ctoOf: ({ line, writer }: { readonly line: string; readonly writer: string }) =>
        Effect.succeed(address(writer === "documenter" ? "general-cto" : ctoOfLine({ lines: (project.lines ?? defaultProject.lines) as ProjectRecord["lines"] }, line as Line)))
    } as unknown as Stages["Service"]
  }))

/** `Guidance` over the project of the test, with its stores empty. */
export const facturas = (asked: Asked = {}) => {
  const project = { ...defaultProject, lines: ["web", "api", "infrastructure"] as const, ...asked.project }
  const place = { name: "facturas", path: asked.folder ?? "/…/facturas", host: asked.host ?? null, controller: undefined }
  const others = Layer.mergeAll(
    layerStore,
    layerMachineStore,
    layerRecords({ files: { "project.yaml": printYaml(project), ...asked.records }, ...(asked.yaml === undefined ? {} : { mstackYaml: asked.yaml }) }),
    ownerText(project.owner_language),
    layerFiles,
    asked.git ?? emptyGit,
    Layer.succeed(Duties, {
      now: Effect.succeed((asked.owed ?? []).map((one) => ({ ...one, address: address(one.address) }) as unknown as OwedNow))
    } as unknown as Duties["Service"]),
    Layer.succeed(Workspaces, {
      folderOf: (one: Address) => `${place.path}/.mstack/workspaces/${one.split("/").at(-1)}`
    } as unknown as Workspaces["Service"]),
    Layer.succeed(Place, {
      project: Effect.succeed(place),
      projects: Effect.succeed([place]),
      controller: Effect.succeed(asked.controller),
      folder: "/",
      mstackHome: asked.mstackHome ?? "/home/.mstack",
      env: {}
    })
  )
  return layerGuidance.pipe(Layer.provideMerge(stagesOf(asked.stage ?? {}, project)), Layer.provideMerge(others))
}

/** What `submit` leaves in the state. */
export const submitted = Effect.fnUntraced(function*(name: string, number: number, commit: string, report = "nothing", keys: { readonly quick?: string; readonly full?: string } = {}) {
  const store = yield* Store
  const kept = yield* store.keepText(report)
  yield* store.transaction((tx) =>
    tx.insert("submission", {
      change: ChangeName.make(name),
      number,
      commit: Commit.make(commit),
      tree: Commit.make(commit),
      quick_key: keys.quick === undefined ? null : TreeKey.make(keys.quick),
      full_key: keys.full === undefined ? null : TreeKey.make(keys.full),
      conflict: null,
      report_path: kept.path,
      report_sha256: kept.sha256,
      at: tx.at
    }))
})

/** What `review` leaves in the state. */
export const reviewed = (name: string, round: number, state: "passed" | "failed", text: Partial<ReviewText> = {}, submission = round) =>
  verdictOf({ subject_kind: "change", subject: name as never, submission, architecture_rev: null, mode: null, point: null, id: uuid(100 + round), session: uuid(200 + round) }, round, state, text)

/** The same, of an architecture. `nth`: which one it is, when there are several. */
export const architectureReviewed = (id: string, rev: number, round: number, state: "passed" | "failed", text: Partial<ReviewText> = {}, nth = 0, reader: Reader = { mode: "fresh", point: null }) =>
  verdictOf({ subject_kind: "architecture", subject: id as never, submission: null, architecture_rev: rev, mode: reader.mode, point: reader.point, id: uuid(300 + 10 * nth + round), session: uuid(400 + 10 * nth + round) }, round, state, text)

type Its = Pick<ReviewRow, "id" | "subject_kind" | "subject" | "submission" | "architecture_rev" | "mode" | "point" | "session">
const verdictOf = Effect.fnUntraced(function*(its: Its, round: number, state: "passed" | "failed", text: Partial<ReviewText>) {
  const store = yield* Store
  const kept = yield* store.keepText(printYaml({ answers: [], findings: [], backlog: [], ...text }))
  yield* store.transaction((tx) =>
    tx.insert("review", {
      ...its,
      round,
      scope: "full",
      state,
      text_path: kept.path,
      text_sha256: Sha256.make(kept.sha256),
      at: tx.at
    }))
})
