import { Effect } from "effect"
import { printYaml } from "../../schema/codec.ts"
import { Address } from "../../schema/address.ts"
import { Slug, Time, Uuid } from "../../schema/ids.ts"
import { Store } from "../../services/store.ts"
import { subjectOfRunbook } from "../flags.ts"

// An area with its runbooks, over a service that nobody has: none of them is real.

export const nights = Address.make("operator/nights")
export const copies = Slug.make("copies")
export const hour = Time.make("2026-12-23T03:00:00.000Z")
export const nextHour = Time.make("2026-12-24T03:00:00.000Z")
export const session = Uuid.make("11111111-0000-4000-8000-000000000000")

export const runbookFile = (name: string, over: Readonly<Record<string, unknown>> = {}, text = `# The runbook ${name}\n\n1. Look at the state.\n\n## Then\n\n2. Copy it.\n`) => ({
  [`runbooks/${name}.md`]: `---\n${printYaml({
    format: "2.0", rev: 1, area: "nights", cto: "general-cto", schedule: { cron: "0 3 * * *", time_zone: "UTC" }, ...over
  })}---\n${text}`
})

/** As the supervisor raises it, or as one that came from the board with this subject. */
export const flagFor = (runbook: Slug, text: string, { isOfBoard = false }: { readonly isOfBoard?: boolean } = {}) =>
  Effect.gen(function*() {
    const store = yield* Store
    const kept = yield* store.keepText(text)
    const id = Uuid.make(isOfBoard ? "22222222-0000-4000-8000-000000000000" : "33333333-0000-4000-8000-000000000000")
    const subject = subjectOfRunbook(runbook)
    yield* store.transaction((tx) =>
      Effect.gen(function*() {
        yield* tx.insert("flag", { id, subject, text_path: kept.path, text_sha256: kept.sha256, state: "open", settled_by: null, at: tx.at })
        if (!isOfBoard) yield* tx.send({ kind: "flag", from: "supervisor", to: Address.make("general-cto"), subject, body: { flag: id, text } })
      }))
    return id
  })

/** Its session, in a turn. */
export const working = Effect.flatMap(Store, (store) =>
  store.transaction((tx) =>
    tx.insert("session", {
      id: session, address: nights, role: "operator", change: null, account: "sub-1" as never, model: "model-a", effort: "high" as never, workspace: "/a",
      wanted: "run", state: "busy", dsh_session: session, brief_path: null, brief_sha256: null, turn: 1, tokens: 0, last_seen_at: null, end_reason: null
    })))

export const runsNow = Effect.flatMap(Store, (store) =>
  Effect.map(store.rows("runbook_run", {}, { order: ["due_at", "runbook"] }), (rows) => rows.map(({ due_at, runbook, session: its, state }) => ({ due_at, runbook, session: its, state }))))
