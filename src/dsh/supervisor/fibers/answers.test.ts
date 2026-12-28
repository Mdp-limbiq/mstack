import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import research from "../../../programs/research.ts"
import { one, run } from "../../../core/architectures/fixtures/programs.ts"
import { facturas } from "../../../core/guidance/fixtures/facturas.ts"
import { researcherOf } from "../../../core/questions/messages.ts"
import { Records } from "../../../core/services/records.ts"
import { Store } from "../../../core/services/store.ts"
import { cto } from "../../../core/stages/fixtures/team.ts"
import { modulesIn } from "../../../modules.ts"
import answers from "./answers.ts"

const question = (text: string) => ({ question: text, known: "nothing" })
const answer = { answer: "In the table." }

it.effect("a researcher that is killed between its answer and its message leaves nobody asleep: the supervisor tells it", () =>
  Effect.gen(function*() {
    const store = yield* Store
    const records = yield* Records
    // The supervisor runs each file of the folder
    expect((yield* Effect.promise(() => modulesIn("dsh/supervisor/fibers")))["answers"]?.default).toBe(answers)
    const [first, second] = yield* run(cto, research, "ask", { questions: [question("Where is the zone?"), question("Who makes the PDF?")] })
    yield* one(researcherOf(first.id), research, "answer", { id: first.id, ...answer })
    // The last thing that the other one did
    const { value } = yield* records.get("research", second.id)
    const sections = value.sections.map((its) => its.heading === "Question" ? its : { ...its, text: "\nIn src/pdf.txt.\n" })
    yield* records.write({ records: [{ kind: "research", id: second.id, rev: value.header.rev, value: { ...value, header: { ...value.header, state: "answered" }, sections } }], message: "Answer", by: "a test" })
    expect(yield* store.rows("outbox", { kind: "research.answered" })).toMatchObject([{ subject: first.id, address: cto }])

    yield* Effect.forkScoped(answers.run as Effect.Effect<void, unknown, any>)
    const told = yield* store.waitFor(store.row("outbox", { kind: "research.answered", subject: second.id }))
    expect(told).toMatchObject({ address: cto, from_address: "supervisor", wakes: "yes" })
    expect(yield* store.rows("outbox", { kind: "research.answered" })).toHaveLength(2)
  }).pipe(Effect.scoped, Effect.provide(facturas())), 10_000)
