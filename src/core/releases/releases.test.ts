import { describe, expect, it } from "@effect/vitest"
import { Clock, Effect } from "effect"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { pass } from "../../../test/support/clock.ts"
import answer from "../../programs/answer.ts"
import askOwner from "../../programs/ask-owner.ts"
import progress from "../../programs/progress.ts"
import record from "../../programs/record.ts"
import release from "../../programs/release.ts"
import status from "../../programs/status.ts"
import { cto, header, infra } from "../architectures/fixtures/method.ts"
import { one } from "../architectures/fixtures/programs.ts"
import { writeReleases } from "../infrastructure/releases.ts"
import { inboxItems } from "../owner/index.ts"
import type { Time } from "../schema/ids.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { Computer, news } from "../stages/fixtures/team.ts"
import { testKey, token } from "./fixtures/other-side.ts"
import { approves, comesBack, enters, inChat, key, layerOther, layerReleases, Other, proposes, runs, runsAll, shows, theCase } from "./fixtures/project.ts"
import { finishRelease } from "./propose.ts"
import { readSending, sendApproval } from "./sending.ts"

const test = (name: string, body: Effect.Effect<unknown, unknown, any>) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(layerReleases as any)) as Effect.Effect<unknown>, 90_000)

const releaseOf = (id: string) => header("release", id)
const refused = (work: Effect.Effect<unknown, unknown, any>) => Effect.map(Effect.flip(work), (error) => error as { readonly rule?: string; readonly says: string; readonly message: string })
const dates = enters("dates", "Las facturas salen con la fecha del cliente", { "src/dates.txt": "ten\n" })
const drops = enters("phones", "Ya no se guarda el teléfono", { "db/migrations/2.sql": "ALTER TABLE customers\n  DROP COLUMN phone;\n" })
const asksAgain = Effect.andThen(pass("1 minute"), proposes())
const approval = "The owner approved this release for production. This version of mstack does not dispatch it."

describe("a release", () => {
  test("keeps the owner's exact words once, and what came back is told", Effect.gen(function*() {
    yield* dates
    const asked = yield* proposes()
    expect(asked).toMatchObject({ id: "2026-12-23-production", decision: "2026-12-23-release-production", environment: "production", destructive: false })
    expect(yield* releaseOf(asked.id)).toMatchObject({ state: "pending", destructive: false, head: null, approved_at: null })
    expect(yield* header("decision", asked.decision)).toMatchObject({ kind: "release", state: "asked", release: asked.id, asked_by: infra })
    const text = yield* theCase(asked.decision)
    expect(text).toContain("Las facturas salen con la fecha del cliente")
    expect(text).toContain("porque aún no salió ninguna versión a `production`")
    expect(text).not.toContain("borra")
    expect((yield* news(asked.decision)).map(({ kind, to }) => `${kind} to ${to}`)).toEqual(["decision.asked to controller"])

    const words = "  Sí, que salga.\nAsí como está.  "
    yield* shows(asked.decision)
    expect(yield* approves(asked.id, words)).toMatchObject({ release: asked.id, state: "approved" })
    const its = yield* releaseOf(asked.id)
    expect(its).toMatchObject({ state: "approved", approved_at: expect.any(String), approved_by: "owner", words })
    expect(yield* header("decision", asked.decision)).toMatchObject({ state: "answered", answer: { key: "A", at: its.approved_at, words } })
    const told = yield* news(asked.decision)
    expect(told).toMatchObject([{ kind: "decision.answered", to: infra, copy_to: cto, body: { option: "A", words, note: approval } }])
    expect((yield* (yield* Records).get("release", asked.id)).value.before).toContain(approval)
    expect((yield* (yield* Records).decisionLog).at(-1)).toMatchObject({ actor: "controller", subject: asked.id, decision: approval, why: words })

    expect(yield* approves(asked.id, "Otra vez")).toMatchObject({ release: asked.id, state: "approved" })
    expect(yield* releaseOf(asked.id)).toEqual(its)
    expect(yield* news(asked.decision)).toEqual([])

    // The next one says only what came after
    yield* comesBack(asked.id, { state: "finished", head: its.shown, result: "It went out" })
    expect((yield* refused(proposes())).rule).toBe("release-open")
    yield* enters("tax", "El IVA se redondea bien", { "src/tax.txt": "1\n" })
    const next = yield* proposes()
    expect(next).toMatchObject({ id: "2026-12-23-production-2", decision: "2026-12-23-release-production-2" })
    const later = yield* theCase(next.decision)
    expect(later).toContain("El IVA se redondea bien")
    expect(later).toContain("desde la última vez que salió a `production`")
    expect(later).not.toContain("Las facturas salen con la fecha del cliente")
  }))

  test("that drops a column with an ordinary change is one, and says first what is lost", Effect.gen(function*() {
    yield* dates
    yield* drops
    const asked = yield* proposes()
    expect(asked.destructive).toBe(true)
    const text = yield* theCase(asked.decision)
    expect(text).toContain("# ¿Apruebas para production una versión que borra datos o cambia permisos?")
    const [lost, rest] = ["    ALTER TABLE customers\n      DROP COLUMN phone;", "Las facturas salen con la fecha del cliente"].map((one) => text.indexOf(one))
    expect(lost).toBeGreaterThan(0)
    expect(rest).toBeGreaterThan(lost!)

    yield* shows(asked.decision)
    expect(yield* approves(asked.id)).toMatchObject({ destructive: true, state: "approved" })
  }))

  test("that deletes by the code of a migration names each thing that is lost, and the other side stops it when that was not signed", Effect.gen(function*() {
    yield* dates
    yield* enters("clean", "Se limpia lo que ya no se usa", {
      "app/migrations/0002_auto.py": "operations = [\n    migrations.RemoveField(\n        model_name='user',\n        name='phone',\n    ),\n    migrations.DeleteModel(\n        name='Invoice',\n    ),\n]\n",
      "database/migrations/2_old.php": "Schema::dropIfExists('notes');\nSchema::drop($name);\n",
      "db/migrations/0007_drop_ab_test.sql": "ALTER TABLE customers DROP COLUMN email, DROP COLUMN address;\ndrop table \"public\".\"payments\";\ndrop table \"public\".\"marks\";\n"
    })
    const { take } = yield* Other
    const { signs } = key
    const signed = JSON.stringify({ project: "facturas", release: "r", environment: "production", destructive: false, nonce: "n", expires: new Date((yield* Clock.currentTimeMillis) + 60_000).toISOString() })
    expect(yield* Effect.promise(() => take(JSON.stringify({ signed, signature: signs(signed) })))).toMatchObject({ refused: "destructive" })

    const asked = yield* proposes()
    expect(asked.destructive).toBe(true)
    const text = yield* theCase(asked.decision)
    for (const lost of ["Borra datos, o puede borrarlos:\n\n`app/migrations/0002_auto.py`", "migrations.RemoveField(\n            model_name='user',\n            name='phone',", "migrations.DeleteModel(\n            name='Invoice',", "    Schema::dropIfExists('notes');\n    Schema::drop($name);", "    ALTER TABLE customers DROP COLUMN email, DROP COLUMN address;", "    drop table \"public\".\"payments\";\n    drop table \"public\".\"marks\";"]) {
      expect(text).toContain(lost)
    }
    yield* shows(asked.decision)
    expect(yield* approves(asked.id)).toMatchObject({ destructive: true, state: "approved" })
  }).pipe(Effect.provide(layerOther)))

  test("whose head moves while it waits ends with `release-expired`, and the next one has the two", Effect.gen(function*() {
    yield* dates
    const first = yield* proposes()
    yield* drops
    expect(yield* refused(approves(first.id))).toMatchObject({ rule: "release-expired" })

    const second = yield* proposes()
    expect(second.destructive).toBe(true)
    const text = yield* theCase(second.decision)
    expect(text).toContain("DROP COLUMN phone;")
    expect(text).toContain("Las facturas salen con la fecha del cliente")
    expect(yield* releaseOf(first.id)).toMatchObject({ state: "expired" })
    expect(yield* header("decision", first.decision)).toMatchObject({ state: "withdrawn" })
    expect(yield* refused(approves(first.id))).toMatchObject({ rule: "release-expired" })
    yield* shows(second.decision)
    expect(yield* approves(second.id)).toMatchObject({ release: second.id, state: "approved" })
  }))

  test("is refused while another one of the same head waits, or when there is nothing new", Effect.gen(function*() {
    expect((yield* refused(proposes())).rule).toBe("not-reviewed")
    yield* dates
    const first = yield* proposes()
    expect((yield* refused(asksAgain)).rule).toBe("release-open")
    // Another environment has its own
    const other = yield* proposes("test")
    expect(yield* releaseOf(first.id)).toMatchObject({ state: "pending" })
    yield* shows(first.decision)
    expect(yield* approves(first.id)).toMatchObject({ release: first.id, state: "approved" })
    expect(yield* releaseOf(other.id)).toMatchObject({ state: "pending" })
  }))

  test("needs a stage, and a runbook of the leak that says something", Effect.gen(function*() {
    yield* dates
    const { commitRecords } = yield* Computer
    const runbook = readFileSync(join((yield* Computer).records, "runbooks/leak.md"), "utf8")
    yield* commitRecords({ "runbooks/leak.md": runbook.replace(/(## Revoke, at once\n)[^#]*/, "$1\n- To fill: the page of each provider\n") })
    expect((yield* refused(proposes())).rule).toBe("leak-runbook")
    yield* commitRecords({ "runbooks/leak.md": runbook, "architecture/target.md": null, "architecture/stages/1-launch.md": null })
    expect((yield* refused(proposes())).rule).toBe("no-stage")
  }))

  test("with a commit that did not enter by the queue is refused, until the general CTO read it", Effect.gen(function*() {
    yield* dates
    const { commit } = yield* Computer
    const stray = yield* commit({ "src/dates.txt": "eleven\n" }, "By hand")
    const no = yield* refused(proposes())
    expect(no.rule).toBe("not-reviewed")
    expect(no.message).toContain("By hand")
    expect(no.message).toContain(stray)
    yield* one(cto, record, "log", { subject: stray, decision: "It can go out", why: "I read it whole", evidence: stray })
    const asked = yield* proposes()
    expect(yield* theCase(asked.decision)).toContain("Un cambio entró sin pasar por la revisión de siempre")
  }))

  test("is of the head that the host has, and not of the one of this computer", Effect.gen(function*() {
    const { git, root } = yield* Computer
    const host = join(root, "host of the repository.git")
    yield* git("init", "--quiet", "--bare", "--initial-branch=main", host)
    yield* git("remote", "add", "origin", host)
    yield* dates
    yield* git("push", "--quiet", "--set-upstream", "origin", "main")
    const there = yield* git("rev-parse", "main")
    // It entered here, and it is not there yet
    yield* enters("tax", "El IVA se redondea bien", { "src/tax.txt": "1\n" })
    const first = yield* proposes()
    expect(yield* releaseOf(first.id)).toMatchObject({ shown: there })
    expect(yield* theCase(first.decision)).not.toContain("El IVA")
    yield* git("push", "--quiet", "origin", "main")
    expect(yield* refused(approves(first.id))).toMatchObject({ rule: "release-expired" })
    const next = yield* proposes()
    expect(yield* releaseOf(next.id)).toMatchObject({ shown: yield* git("rev-parse", "main") })
    // One that does not answer proposes nothing
    yield* git("remote", "set-url", "origin", join(root, "nowhere.git"))
    yield* Effect.flip(proposes())
    expect(yield* releaseOf(next.id)).toMatchObject({ state: "pending" })
  }))

  test("that went out with nobody's yes is not taken as approved because its code has an address", Effect.gen(function*() {
    yield* enters("clean", "Se limpia lo que ya no se usa", { "db/migrations/4.sql": "DELETE FROM links WHERE url LIKE 'https://old%';\n" })
    const asked = yield* proposes()
    expect(asked.destructive).toBe(true)
    const at = new Date(yield* Clock.currentTimeMillis).toISOString() as Time
    const { shown } = yield* releaseOf(asked.id)
    yield* writeReleases([{ at, release: asked.id, environment: "production", commit: shown, state: "finished", result: "finished", health: null, log: null }])
    expect(yield* releaseOf(asked.id)).toMatchObject({ approved_at: null, unapproved: true })
    expect((yield* (yield* Records).get("decision", asked.decision)).value.header).toMatchObject({ state: "asked", answer: null })
  }))

  test("of a file that only moved to where the migrations run deletes what it says", Effect.gen(function*() {
    const text = "remove_column :users, :phone\n".repeat(20)
    yield* enters("ready", "Se prepara la limpieza", { "db/ready/1.rb": text })
    const first = yield* proposes()
    expect(first.destructive).toBe(false)
    yield* comesBack(first.id, { state: "finished", approved_at: "2026-12-23T09:00:00.000Z" as Time, head: (yield* releaseOf(first.id)).shown, result: "finished" })
    yield* enters("clean", "Se limpia lo que ya no se usa", { "db/ready/1.rb": null, "db/migrate/1.rb": text })
    expect((yield* proposes()).destructive).toBe(true)
  }))

  test("approved at the provider cannot be approved in chat", Effect.gen(function*() {
    yield* dates
    const asked = yield* proposes("production", { page: "https://example.com/deployments/7" })
    const text = yield* theCase(asked.decision)
    expect(text).toContain("https://example.com/deployments/7")
    expect((yield* refused(asksAgain)).rule).toBe("release-open")

    expect(yield* refused(approves(asked.id))).toMatchObject({ rule: "release-expired" })
    // That it went out is his yes: nobody asks him any more, and nobody says that it went out alone
    const at = new Date(yield* Clock.currentTimeMillis).toISOString() as Time
    const { shown } = yield* releaseOf(asked.id)
    yield* writeReleases([{ at, release: asked.id, environment: "production", commit: shown, state: "finished", result: "finished", health: null, log: null }])
    const after = yield* releaseOf(asked.id)
    expect(after).toMatchObject({ state: "finished", approved_at: at })
    expect(after).not.toHaveProperty("unapproved")
    expect((yield* (yield* Records).get("decision", asked.decision)).value.header).toMatchObject({ state: "answered", answer: { key: "A", at } })
    expect(yield* (yield* Store).rows("inbox", { subject: asked.decision, state: { in: ["waiting", "given"] } })).toEqual([])
  }))
})

describe("the other side", () => {
  /** What the owner's computer signs, with a change. */
  const sent = (values: Readonly<Record<string, unknown>> = {}) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      const { signs } = key
      const signed = JSON.stringify({
        project: "facturas", release: "2026-12-23-production", environment: "production", destructive: false,
        nonce: "6d0f5c1e-6d2a-4b0e-9c1e-000000000001", expires: new Date(now + 5 * 60_000).toISOString(), ...values
      })
      return JSON.stringify({ signed, signature: signs(signed) })
    })
  const takes = (approval: string) => Effect.flatMap(Other, ({ take }) => Effect.promise(() => take(approval)))

  test("refuses what the owner did not sign, what is old, what is of another environment, and what was used", Effect.gen(function*() {
    yield* dates
    const good = yield* sent()
    const now = yield* Clock.currentTimeMillis
    const forged = JSON.parse(good) as { signed: string; signature: string }
    for (const approval of [
      "hello", "{}", "null", JSON.stringify({ ...forged, signature: "" }), JSON.stringify({ signed: forged.signed, signature: testKey().signs(forged.signed) }),
      JSON.stringify({ ...forged, signed: forged.signed.replace("\"destructive\":false", "\"destructive\":true") }),
      // Signed by him, and no release
      JSON.stringify({ signed: "hello", signature: key.signs("hello") }),
      yield* sent({ nonce: "" }), yield* sent({ destructive: "no" })
    ]) {
      expect(yield* takes(approval), approval).toMatchObject({ refused: "forged" })
    }
    expect(yield* takes(yield* sent({ expires: new Date(now - 1000).toISOString() }))).toMatchObject({ refused: "expired" })
    expect(yield* takes(yield* sent({ expires: new Date(now + 48 * 3600_000).toISOString() }))).toMatchObject({ refused: "expired" })
    expect(yield* takes(yield* sent({ expires: "tomorrow" }))).toMatchObject({ refused: "expired" })
    expect(yield* takes(yield* sent({ environment: "test" }))).toMatchObject({ refused: "other-environment" })
    expect(yield* takes(yield* sent({ project: "otro" }))).toMatchObject({ refused: "other-project" })
    // None of those used it
    expect(yield* takes(good)).toMatchObject({ release: "2026-12-23-production", state: "running" })
    expect(yield* takes(good)).toMatchObject({ refused: "used", did: "running" })
    // The same release with another nonce, and the same nonce with another name
    expect(yield* takes(yield* sent({ nonce: "another" }))).toMatchObject({ refused: "used" })
    expect(yield* takes(yield* sent({ release: "2026-12-23-production-2" }))).toMatchObject({ refused: "used" })
  }).pipe(Effect.provide(layerOther)))

  test("stops a head that deletes when the owner signed one that does not", Effect.gen(function*() {
    yield* dates
    yield* drops
    const { answers, ends } = yield* Other
    expect(yield* takes(yield* sent())).toMatchObject({ refused: "destructive", says: expect.stringContaining("db/migrations/2.sql") })
    expect(yield* takes(yield* sent({ destructive: true }))).toMatchObject({ destructive: true, state: "running" })
    ends("finished")
    // It is compared with what went out, so the next one is an ordinary one
    yield* enters("tax", "El IVA se redondea bien", { "src/tax.txt": "1\n" })
    expect(yield* takes(yield* sent({ release: "2026-12-23-production-2", nonce: "two" }))).toMatchObject({ destructive: false, state: "running" })
    expect(answers).toHaveLength(3)
  }).pipe(Effect.provide(layerOther)))

  test("has an address that is refused, and the question stays open", Effect.gen(function*() {
    yield* dates
    const asked = yield* proposes()
    const { answersWith, requests, answers, ends, take } = yield* Other
    const approval = yield* sent()
    const send = sendApproval((yield* readSending("facturas"))!, approval, "production")
    answersWith(403)
    const no = yield* refused(send)
    expect(no.message).toContain("403")
    expect(no.message).not.toContain(token)
    expect(yield* releaseOf(asked.id)).toMatchObject({ state: "pending" })
    answersWith(204)
    yield* send
    expect(requests.map(({ authorization }) => authorization)).toEqual([`Bearer ${token}`, `Bearer ${token}`])
    expect(answers).toEqual([{ release: asked.id, nonce: expect.any(String), destructive: false, head: yield* (yield* Computer).git("rev-parse", "main"), state: "running" }])
    ends("finished")
    expect(yield* Effect.promise(() => take(requests[0]!.approval))).toMatchObject({ refused: "used", did: "finished" })
  }).pipe(Effect.provide(layerOther)))
})

describe("the yes", () => {
  test("requires the owner to have seen the current question", Effect.gen(function*() {
    yield* dates
    const asked = yield* proposes()
    const records = yield* Records
    const unseen = {
      rule: "never-shown",
      says: `The owner did not see \`${asked.decision}\` as it is now`,
      satisfy: "Show it whole, as `mstack inbox` prints it, and mark it with `mstack inbox --shown <mark>`. Then the owner answers"
    }
    expect(yield* refused(approves(asked.id))).toMatchObject(unseen)
    yield* shows(asked.decision)
    const { value } = yield* records.get("decision", asked.decision)
    yield* records.write({
      records: [{ kind: "decision", id: asked.decision, rev: value.header.rev, value: { ...value, before: "# ¿Apruebas también el cambio de fecha?\n\n" } }],
      message: "Clarify the question",
      by: infra
    })
    expect(yield* refused(approves(asked.id))).toMatchObject(unseen)
    expect(yield* releaseOf(asked.id)).toMatchObject({ state: "pending", approved_at: null })
    expect(yield* header("decision", asked.decision)).toMatchObject({ state: "asked", answer: null })
    expect(yield* (yield* Store).rows("intent", { kind: "release", done_at: null })).toEqual([])
    yield* shows(asked.decision)
    expect(yield* approves(asked.id)).toMatchObject({ state: "approved" })
  }))

  test("is not given by `mstack answer`, that ends with 1, and the no is", Effect.gen(function*() {
    yield* dates
    const asked = yield* proposes()
    const says = (option: string, words: string) => runs(inChat, answer, "only", { decision: asked.decision, option, words })
    expect(yield* refused(says("A", "Sí"))).toMatchObject({ _tag: "Refused", rule: "no-such-option" })
    expect(yield* releaseOf(asked.id)).toMatchObject({ state: "pending" })
    expect(yield* news(asked.decision)).toHaveLength(1)

    yield* shows(asked.decision)
    expect(yield* refused(says("A", "Sí"))).toMatchObject({ rule: "no-such-option" })
    yield* says("B", "No, todavía no.")
    expect(yield* releaseOf(asked.id)).toMatchObject({ state: "refused", approved_at: null })
    expect(yield* header("decision", asked.decision)).toMatchObject({ state: "answered", answer: { key: "B" } })
    const [told] = yield* news(asked.decision)
    expect(told).toMatchObject({ kind: "decision.answered", to: infra, body: { option: "B", words: "No, todavía no." } })
    expect(yield* refused(approves(asked.id))).toMatchObject({ rule: "release-expired" })
  }))

  test("of an ordinary decision of the kind `release` is given by `mstack answer`", Effect.gen(function*() {
    const { id } = yield* one(cto, askOwner, "only", {
      kind: "release",
      question: "¿Sale la primera versión a tus clientes este mes?",
      case: "La página ya hace facturas con su fecha.",
      options: [{ key: "A", text: "Sale este mes", cost: "0", recommended: true }, { key: "B", text: "Espera", cost: "0" }]
    })
    yield* shows(id)
    yield* runs(inChat, answer, "only", { decision: id, option: "A", words: "Dale, que salga" })
    expect(yield* header("decision", id)).toMatchObject({ kind: "release", state: "answered", answer: { key: "A" } })
  }))

  it.effect("refuses role sessions, other chats, services and missing or blank words", () =>
    Effect.gen(function*() {
      const id = "2026-12-23-production"
      const words = "Sí, que salga"
      const role = { _tag: "Role", role: "infrastructure-cto", address: infra, session: "s-1" } as const
      for (const caller of [role, { _tag: "Chat", chats: [] }, { _tag: "Service" }, { _tag: "Supervisor" }] as const) {
        expect(yield* refused(runs(caller, release, "approve", { release: id, words }))).toMatchObject({ rule: "not-yours" })
        expect(yield* refused(runs(caller, answer, "only", { decision: id, option: "A", words }))).toMatchObject({ rule: "not-yours" })
      }
      const terminal = { _tag: "Owner", inputIsTerminal: true } as const
      expect(yield* refused(runs(terminal, release, "approve", { release: id, words }))).toMatchObject({ rule: "not-the-owner" })
      for (const caller of [inChat, terminal] as const) {
        for (const input of [{}, { words: "" }, { words: "  " }]) {
          expect(yield* refused(runs(caller, release, "approve", { release: id, ...input }))).toMatchObject({ rule: "not-the-owner" })
        }
      }
    }) as Effect.Effect<void>)

  test("refuses secrets before keeping the words", Effect.gen(function*() {
    yield* enters("links", "Abre https://example.com", { "src/links.txt": "new\n" })
    const asked = yield* proposes()
    yield* shows(asked.decision)
    expect(yield* refused(approves(asked.id, "sk-" + "a".repeat(30)))).toMatchObject({ rule: "no-key" })
    expect(yield* releaseOf(asked.id)).toMatchObject({ state: "pending", approved_at: null })
    expect(yield* (yield* Store).rows("intent", { done_at: null })).toEqual([])
    expect(yield* approves(asked.id)).toMatchObject({ state: "approved" })
  }))
})

describe("where it is told", () => {
  test("is the inbox, the line of progress and `status`, from the question to the result", Effect.gen(function*() {
    yield* dates
    const asked = yield* proposes()
    const lines = Effect.map(runsAll(inChat, status, "only", {}), (all) => all.filter(({ about }) => about === "release"))
    const { line } = yield* runs(inChat, progress, "only", {})
    expect(line).toContain("Espera por ti: 1")
    expect(line).not.toContain("Salida")
    expect(yield* lines).toMatchObject([{ subject: asked.id, state: "pending", waits_for: "the owner's yes" }])
    const [item] = yield* inboxItems
    expect(item).toMatchObject({ class: "decision", next: `mstack release approve ${asked.id} or mstack answer ${asked.decision} --option <B|other>` })
    yield* shows(asked.decision)
    yield* approves(asked.id)
    const approved = (yield* runs(inChat, progress, "only", {})).line
    expect(approved.split(" · ")[0]).toBe(line.split(" · ")[0])
    expect(approved).toContain("Espera por ti: 0")
    expect(approved).toContain("Salida: a production, la aprobaste el 2026-12-23. Esta versión de mstack no la envía")
    expect(yield* lines).toEqual([])
    const named = yield* runs(inChat, status, "only", { name: asked.id })
    expect(named).toMatchObject({ state: "approved", since: (yield* releaseOf(asked.id)).approved_at, text: expect.stringContaining("This version of mstack does not dispatch it") })
    expect(named).not.toHaveProperty("waits_for")
    yield* comesBack(asked.id, { state: "running" })
    expect((yield* runs(inChat, progress, "only", {})).line).toContain("Salida: a production, está saliendo")
    expect(yield* lines).toMatchObject([{ state: "running" }])
    yield* comesBack(asked.id, { state: "failed", result: "The health check failed" })
    expect((yield* runs(inChat, progress, "only", {})).line).toContain("Salida: a production, falló")
    expect(yield* lines).toMatchObject([{ state: "failed" }])
    yield* comesBack(asked.id, { state: "finished", result: "It went out" })
    expect((yield* runs(inChat, progress, "only", {})).line).toContain("Salida: a production, salió bien")
    expect(yield* lines).toEqual([])
    yield* pass("25 hours")
    expect((yield* runs(inChat, progress, "only", {})).line).not.toContain("Salida")
  }))
})

/** Every file of a folder, with what it says. */
const textsIn = (folder: string): ReadonlyArray<readonly [string, string]> =>
  readdirSync(folder, { recursive: true, encoding: "utf8" }).map((path) => join(folder, path)).filter((path) => statSync(path).isFile()).map((path) => [path, readFileSync(path, "latin1")])

describe("what is left written", () => {
  test("has the token in its closed file and in no other place", Effect.gen(function*() {
    yield* dates
    const asked = yield* proposes()
    yield* shows(asked.decision)
    yield* approves(asked.id)
    const { mstackHome, project } = yield* Computer
    const store = yield* Store
    const rows = JSON.stringify([
      yield* store.rows("event"), yield* store.rows("intent"), yield* store.rows("outbox"), yield* store.rows("call")
    ])
    expect(rows).not.toContain(token)
    const files = [...textsIn(mstackHome), ...textsIn(join(project, ".mstack"))]
    expect(files.filter(([, text]) => text.includes(token)).map(([path]) => path)).toEqual([join(mstackHome, "keys", "release-facturas")])
  }).pipe(Effect.provide(layerOther)))
})

describe("a cut", () => {
  test("after the records of a proposal leaves its message to the recovery, once", Effect.gen(function*() {
    yield* dates
    const store = yield* Store
    const asked = yield* proposes()
    yield* news(asked.decision)
    // As it is when the process ended before its last transaction
    const row = yield* store.transaction((tx) => tx.intend({ kind: "release", subject: asked.id, data: { does: "propose" } }))
    const intent = (yield* store.row("intent", { id: row }))!
    yield* finishRelease(intent)
    yield* finishRelease(intent)
    expect((yield* news(asked.decision)).map(({ kind }) => kind)).toEqual(["decision.asked"])
    expect(yield* store.rows("intent", { done_at: null })).toEqual([])

    // And one with no records is settled
    const none = yield* store.transaction((tx) => tx.intend({ kind: "release", subject: "2026-12-23-other", data: { does: "propose" } }))
    yield* finishRelease((yield* store.row("intent", { id: none }))!)
    expect(yield* store.rows("intent", { done_at: null })).toEqual([])
  }))

  /** The owner answered, but the process stopped before writing either record. */
  const interrupted = Effect.fnUntraced(function*(key: string, words: string) {
    yield* dates
    const asked = yield* proposes()
    yield* shows(asked.decision)
    yield* news(asked.decision)
    const store = yield* Store
    const id = yield* store.transaction((tx) => tx.intend({ kind: "release", subject: asked.id, data: { does: "answer", key, words, at: tx.at } }))
    return { asked, store, intent: (yield* store.row("intent", { id }))! }
  })

  test("after the yes and before it was written is recovered once", Effect.gen(function*() {
    const words = "Sí, ahora"
    const { asked, store, intent } = yield* interrupted("A", words)
    yield* finishRelease(intent)
    yield* finishRelease(intent)
    expect(yield* releaseOf(asked.id)).toMatchObject({ state: "approved", words, approved_by: "owner", approved_at: intent.at })
    expect(yield* header("decision", asked.decision)).toMatchObject({ state: "answered", answer: { key: "A", words, at: intent.at } })
    expect((yield* (yield* Records).decisionLog).filter(({ subject }) => subject === asked.id)).toMatchObject([{ decision: approval, why: words }])
    expect(yield* news(asked.decision)).toMatchObject([{ kind: "decision.answered", to: infra, body: { option: "A", words, note: approval } }])
    expect(yield* store.rows("intent", { done_at: null })).toEqual([])
  }))

  test("settles an unwritten yes without approving or telling anyone if the head moved", Effect.gen(function*() {
    const { asked, store, intent } = yield* interrupted("A", "Sí, ahora")
    yield* drops
    const records = yield* Records
    const before = yield* records.commit
    yield* finishRelease(intent)
    expect(yield* records.commit).toBe(before)
    expect(yield* releaseOf(asked.id)).toMatchObject({ state: "pending", approved_at: null })
    expect(yield* header("decision", asked.decision)).toMatchObject({ state: "asked", answer: null })
    expect(yield* news(asked.decision)).toEqual([])
    expect(yield* store.rows("intent", { done_at: null })).toEqual([])
  }))

  test("still records the owner's no if the head moved", Effect.gen(function*() {
    const words = "No, todavía no."
    const { asked, store, intent } = yield* interrupted("B", words)
    yield* drops
    yield* finishRelease(intent)
    expect(yield* releaseOf(asked.id)).toMatchObject({ state: "refused", approved_at: null })
    expect(yield* header("decision", asked.decision)).toMatchObject({ state: "answered", answer: { key: "B", words, at: intent.at } })
    expect(yield* news(asked.decision)).toMatchObject([{ kind: "decision.answered", to: infra, body: { option: "B", words } }])
    expect(yield* store.rows("intent", { done_at: null })).toEqual([])
  }))
})
