import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { pass } from "../../../../test/support/clock.ts"
import architecture from "../../../programs/architecture.ts"
import askOwner from "../../../programs/ask-owner.ts"
import record from "../../../programs/record.ts"
import { Place } from "../../program/place.ts"
import { Address } from "../../schema/address.ts"
import { printYaml } from "../../schema/codec.ts"
import { Time } from "../../schema/ids.ts"
import type { DatedId } from "../../schema/ids.ts"
import { recordKinds } from "../../schema/records/index.ts"
import type { RecordKindName } from "../../schema/records/index.ts"
import { Git } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import type { Asked } from "../../stages/fixtures/team.ts"
import { architectOf } from "../messages.ts"
import { one, submits } from "./programs.ts"

// A target, its stages and its points, as an architect writes them.

export const cto = Address.make("general-cto")
export const infra = Address.make("infrastructure-cto")
export const web = Address.make("line-cto/web")

type Header = Readonly<Record<string, unknown>>
const page = (header: Header, headings: Readonly<Record<string, string>>) =>
  `---\n${printYaml(header)}---\n${Object.entries(headings).map(([heading, text]) => `## ${heading}\n${text}\n`).join("")}`

export const targetText = (header: Header = {}, headings: Readonly<Record<string, string>> = {}) =>
  page({
    format: "2.0",
    rev: 0,
    goal: "Que un estudio facture sin errores",
    goal_source: "2026-12-20-grande",
    read_at: { cron: "0 9 * * 1", time_zone: "UTC" },
    conditions: [],
    doors: [{ id: "customer", decided: "A number of its own", point: "customer-key" }],
    stages: [
      { n: 1, slug: "launch", because: "behaviour", line: "One firm, in one place" },
      { n: 2, slug: "growth", because: "amount", line: "Ten firms, with a copy" },
      { n: 3, slug: "country", because: "amount", line: "All of them" }
    ],
    meanings: [],
    ...header
  }, { "The goal": "Every firm of the country.", "What it needs at the goal": "Ten invoices each second.", "The doors": "The key of a customer.", "The way there": "Three stages.", ...headings })

/** What a stage says of its security. */
export const answers = {
  secrets_live: "In the store of the provider",
  identities: "One for the page, that reads and writes the invoices",
  reaches_production: "The production job, after the yes of the owner",
  revoking: "None, because each one is of the provider",
  debugging: "With an anonymous copy that a runbook makes",
  backup_keys: "In the account of the copies"
}

export const writes = { id: "writes", measure: "db-writes", unit: "per second", when: "over", near: 40, full: 60, lead: "The copy takes two weeks to build, and the use grows by a half in a month" }

export const stageText = (n: number, header: Header = {}, headings: Readonly<Record<string, string>> = {}) =>
  page({
    format: "2.0",
    rev: 0,
    n,
    // Whatever it says here, a program writes it
    state: "past",
    serves: { says: "One firm uses it", source: "the request of the owner" },
    triggers: [writes],
    replaced: [],
    security: answers,
    cost: [],
    ...header
  }, { "What runs": "One process.", Security: "Nothing is open.", "The next transition": "A copy.", ...headings })

export const pointText = (states: ReadonlyArray<Header>, header: Header = {}, decision = "One line for each notice.") =>
  page({ format: "2.0", door: false, irreversible: false, novel: false, states, reopens: null, question: null, rests_on: [], means: [], ...header }, {
    "The point": "A notice is sent twice.",
    "What has to hold": "",
    "What is accepted when it cannot hold": "",
    Options: "",
    Decision: decision,
    Attack: ""
  })

/** The owner said it here, and the project has what `init` leaves of a leak. */
export const ownerSaid = {
  "runbooks/leak.md": readFileSync(new URL("../../../../guidance/templates/leak.md", import.meta.url), "utf8"),
  "requests/2026-12-20-grande.md": page({ format: "2.0", rev: 1, state: "confirmed", items: [], limit: null, limit_draft: null, evidence: null, tried: null }, {}) +
    "# Todo el país\n\n## Pedido\nQue lo use todo el país.\n"
}

export const asks = (slug: string, by: Address = web, given: Readonly<Record<string, unknown>> = {}) =>
  Effect.andThen(
    pass("1 minute"),
    one(by, architecture, "ask", { slug, items: [], problem: `What ${slug} needs.`, must_hold: ["A PDF that was sent does not change"], left_out: "The receipts", ...given })
  )
export const asked = (...given: Parameters<typeof asks>) => Effect.map(asks(...given), ({ id }) => id as DatedId)

export const puts = (id: DatedId, point: string, text: string, rev = 0) =>
  Effect.andThen(pass("1 minute"), one(architectOf(id), record, "put", { kind: "architecture-point", id: point, rev, record: text }))

const least = "It is the least that holds"
export const approveTarget = Effect.fnUntraced(function*(id: DatedId) {
  const { id: decision } = yield* one(cto, askOwner, "only", { architecture: id })
  yield* ownerAnswers(decision, "Sí, este diseño.")
  return decision as DatedId
})
export const decides = Effect.fnUntraced(function*(id: DatedId, by: Address = web, why = least, more: Asked = {}) {
  yield* pass("1 minute")
  if (by === cto && (yield* header("architecture", id)).kind === "target") {
    const decision = yield* approveTarget(id)
    return yield* one(by, architecture, "decide", { slug: id, decision }, more)
  }
  return yield* one(by, architecture, "decide", { slug: id, why }, more)
})
export const drops = (id: DatedId, by: Address = web) => Effect.andThen(pass("1 minute"), one(by, architecture, "drop", { slug: id, why: "Nobody needs it" }))

/** Handed over. */
export const passes = (id: DatedId, given: Readonly<Record<string, unknown>> = {}) => submits(architectOf(id), id, given)

/** From the question to the decision. */
export const decided = Effect.fnUntraced(function*(slug: string, by: Address, given: Readonly<Record<string, unknown>>, handed: Readonly<Record<string, unknown>>) {
  const id = yield* asked(slug, by, given)
  yield* passes(id, handed)
  yield* decides(id, by)
  return id
})
export const target = (handed: Readonly<Record<string, unknown>> = {}, slug = "target") => decided(slug, cto, { kind: "target" }, { target: targetText(), ...handed })

export const find = <K extends RecordKindName>(kind: K, id = "") => Effect.flatMap(Records, (records) => records.find(kind, id))
export const header = <K extends RecordKindName>(kind: K, id = "") => Effect.map(Effect.flatMap(Records, (records) => records.get(kind, id)), ({ value }) => value.header)

/** What git has of one record in the branch, and undefined when it is not there. */
export const inGit = Effect.fnUntraced(function*(kind: RecordKindName, id = "", back = 0) {
  const { path } = yield* (yield* Place).project
  const git = yield* Git
  const commit = yield* git.resolve(path, `refs/heads/mstack/records~${back}`)
  return yield* git.readFile(path, commit!, recordKinds[kind].path(id))
})

/** What `answer` leaves in the decision. */
export const ownerAnswers = Effect.fnUntraced(function*(id: DatedId, words: string, state: "answered" | "withdrawn" = "answered", key = "A") {
  const records = yield* Records
  const at = Time.make(yield* pass("1 minute"))
  const { value } = yield* records.get("decision", id)
  const answer = state === "answered" ? { key, at, words } : null
  yield* records.write({ records: [{ kind: "decision", id, rev: value.header.rev, value: { ...value, header: { ...value.header, state, answer } } }], message: "The owner answers", by: "owner" })
})
