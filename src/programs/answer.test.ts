import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll } from "vitest"
import { setClock, someDay } from "../../test/support/clock.ts"
import { RecordFiles } from "../../test/support/records.ts"
import { keepMonth } from "../core/accounts/monthly.ts"
import type { Key } from "../core/accounts/monthly.ts"
import { setMonthly } from "../core/accounts/fixtures/limit.ts"
import { finishIntent } from "../core/owner/index.ts"
import { accounts, providers } from "../core/records/fixtures/machine.ts"
import { parseYaml, printYaml } from "../core/schema/codec.ts"
import { Place } from "../core/program/place.ts"
import { AccountId, Uuid } from "../core/schema/ids.ts"
import { readRecord, recordKinds } from "../core/schema/records/index.ts"
import { Files } from "../core/services/platform.ts"
import { Records } from "../core/services/records.ts"
import { MachineStore, Store } from "../core/services/store.ts"
import answer from "./answer.ts"
import inbox from "./inbox.ts"
import { act, actOnce, chat, decisionFile, desk, messages, refusal } from "./owner-side/fixtures/desk.ts"
import type { Desk } from "./owner-side/fixtures/run.ts"

const id = "2026-12-20-precio"
const path = `decisions/${id}.md`
const given = { decision: id, option: "B", words: "Dale, $1500 está bien\n" }

/** As the controller does: what the inbox prints, and then its mark. */
const show = Effect.gen(function*() {
  const [item] = yield* act(inbox, "only", {})
  yield* act(inbox, "only", { shown: item!["mark"] })
})
const answerOf = Effect.map(Effect.flatMap(Records, (records) => records.get("decision", id)), ({ value }) => value.header.answer)

describe("the answer from a shell", () => {
  const run = fileURLToPath(new URL("./owner-side/fixtures/run.ts", import.meta.url))
  let folder: string
  let file: string
  beforeAll(() => {
    folder = realpathSync(mkdtempSync(join(tmpdir(), "mstack owner ")))
    mkdirSync(join(folder, "facturas"))
    writeFileSync(join(folder, "facturas", "mstack.yaml"), "")
    file = join(folder, "desk.json")
    writeFileSync(file, JSON.stringify({ files: { [path]: decisionFile() }, shown: [], sent: [] } satisfies Desk))
  })
  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  const shell = (script: string) => {
    const { status, stderr, stdout } = spawnSync("/bin/sh", ["-c", script], {
      cwd: join(folder, "facturas"),
      env: { PATH: process.env["PATH"], HOME: folder, DESK: file, NODE: process.execPath, RUN: run },
      encoding: "utf8"
    })
    return { code: status, out: stdout, err: stderr }
  }

  it("`$1500` arrives whole, and so does all that a shell would change", () => {
    const listed = shell(`"$NODE" "$RUN" inbox --json`)
    expect(listed).toMatchObject({ code: 0, err: "" })
    const { mark } = JSON.parse(listed.out) as { mark: string }
    expect(shell(`"$NODE" "$RUN" inbox --shown '${mark}'`)).toMatchObject({ code: 0, err: "" })

    const words = "Cobra $1500 por mes, no `$HOME`.\n  \"Con comillas\" y 'así' \\ $(date) ¿sí? ñ"
    const answered = shell(`"$NODE" "$RUN" answer ${id} --option B <<'WORDS'\n${words}\nWORDS\n`)
    expect(answered).toMatchObject({ code: 0, err: "" })

    const { files, sent } = JSON.parse(readFileSync(file, "utf8")) as Desk
    const read = readRecord(recordKinds.decision, files[path]!)
    expect(read).toMatchObject({ _tag: "Success", success: { header: { state: "answered", answer: { key: "B", words } } } })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain("Cobra $1500 por mes, no `$HOME`.")
  })
})

describe("an answer", () => {
  it.effect("keeps extra fields after the known ones when it rewrites the decision", () => {
    const more = { zeta: { pair: [null, 2] }, alpha: false }
    return Effect.gen(function*() {
      yield* setClock()
      yield* show
      yield* actOnce(answer, "only", given)
      const { text, value } = yield* (yield* Records).get("decision", id)
      expect(value.header).toMatchObject({ ...more, rev: 2, answer: { key: "B", words: given.words.trim() } })
      expect(text).toContain(printYaml(more) + "---\n")
    }).pipe(Effect.provide(desk({ [path]: decisionFile(more) })))
  })

  it.effect("goes to who asked, with a copy for the general CTO, and leaves the inbox", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* show
      const said = yield* actOnce(answer, "only", given)
      expect(said).toMatchObject({ decision: id, option: "B", state: "answered" })
      expect(said["progress"]).toContain("Espera por ti: 0")
      expect(yield* answerOf).toEqual({ key: "B", at: someDay, words: "Dale, $1500 está bien" })
      expect(yield* messages).toMatchObject([{ kind: "decision.answered", address: "line-cto/web", copy_to: "general-cto", subject: id }])
      expect(yield* act(inbox, "only", {})).toEqual([])
      expect(yield* (yield* Records).decisionLog).toMatchObject([{ subject: id, decision: "B: Un precio por factura", evidence: path }])
    }).pipe(Effect.provide(desk({ [path]: decisionFile() }))))

  it.effect("may be none of the options, in the owner's words", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* show
      yield* actOnce(answer, "only", { ...given, option: "other" })
      expect(yield* answerOf).toMatchObject({ key: "other", words: "Dale, $1500 está bien" })
      expect(yield* messages).toMatchObject([{ address: "general-cto", copy_to: null }])
    }).pipe(Effect.provide(desk({ [path]: decisionFile({ asked_by: "supervisor" }) }))))

  it.effect("is one when it is repeated, with the same id or with another", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* show
      const as = { id: Uuid.make("00000000-0000-4000-8000-000000000001") }
      const first = yield* act(answer, "only", given, as)
      expect(yield* act(answer, "only", given, as)).toEqual(first)
      expect(yield* act(answer, "only", given)).toEqual(first)
      expect(yield* messages).toHaveLength(1)
    }).pipe(Effect.provide(desk({ [path]: decisionFile() }))))
})

describe("what an answer refuses", () => {
  const only = (more: object = {}, as = {}) => refusal(answer, "only", { ...given, ...more }, as)

  it.effect("no-such-decision: it is not there, or it was withdrawn", () =>
    Effect.gen(function*() {
      expect(yield* only({ decision: "2026-01-01-nada" })).toBe("no-such-decision")
      expect(yield* only()).toBe("no-such-decision")
    }).pipe(Effect.provide(desk({ [path]: decisionFile({ state: "withdrawn" }) }))))

  it.effect("already-answered: another answer to the same one", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* show
      yield* actOnce(answer, "only", given)
      expect(yield* only({ option: "A" })).toBe("already-answered")
      expect(yield* only({ words: "No" })).toBe("already-answered")
      expect(yield* messages).toHaveLength(1)
    }).pipe(Effect.provide(desk({ [path]: decisionFile() }))))

  it.effect("never-shown: nobody showed it, or it changed after", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* only()).toBe("never-shown")
      yield* show
      const records = yield* Records
      const { value } = yield* records.get("decision", id)
      yield* records.write({
        records: [{ kind: "decision", id, rev: value.header.rev, value: { ...value, before: "# ¿Y otra cosa?\n\n" } }],
        message: "Ask another thing",
        by: "line-cto/web"
      })
      expect(yield* only()).toBe("never-shown")
      yield* show
      yield* actOnce(answer, "only", given)
    }).pipe(Effect.provide(desk({ [path]: decisionFile() }))))

  it.effect("no-such-option, empty-words and no-key, and nothing is kept", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* show
      expect(yield* only({ option: "Z" })).toBe("no-such-option")
      expect(yield* only({ words: " \n" })).toBe("empty-words")
      expect(yield* only({ words: `Usa ghp_${"a1B2".repeat(9)}` })).toBe("no-key")
      expect((yield* RecordFiles).commits).toEqual([])
      expect(yield* (yield* Store).rows("intent")).toEqual([])
    }).pipe(Effect.provide(desk({ [path]: decisionFile() }))))

  it.effect("not-yours: a chat that is not the registered one", () =>
    Effect.gen(function*() {
      expect(yield* only({}, { caller: chat })).toBe("not-yours")
    }).pipe(Effect.provide(desk({ [path]: decisionFile() }))))

  it.effect("keeps the answer to a question about the level, that the general CTO writes after it", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* show
      yield* act(answer, "only", given)
      expect(yield* answerOf).toMatchObject({ key: "B" })
    }).pipe(Effect.provide(desk({
      [path]: decisionFile({
        kind: "product",
        options: [
          { key: "A", text: "Seguir en prueba", cost: "nada", sets: { level: "pilot" } },
          { key: "B", text: "Cobrar", cost: "nada", recommended: true, sets: { level: "product" } }
        ]
      })
    }))))

  const sets = { account: "key-1", monthly_usd: 50 }
  const asks = { [path]: decisionFile({
    kind: "money",
    asked_by: "supervisor",
    options: [
      { key: "A", text: "Dejarlo", cost: "nada" },
      { key: "B", text: "Subirlo", cost: "USD 50 al mes", recommended: true, sets }
    ]
  }) }
  /** The owner's side, on a computer with accounts. */
  const withAccounts = <A, E, R>(body: Effect.Effect<A, E, R>) =>
    Effect.gen(function*() {
      yield* setClock()
      const files = yield* Files
      const mstackHome = yield* files.temporaryFolder("mstack home ")
      yield* files.write(join(mstackHome, "accounts.yaml"), printYaml(accounts))
      yield* files.write(join(mstackHome, "providers.yaml"), printYaml(providers))
      return yield* Effect.andThen(show, body).pipe(Effect.provideService(Place, { ...yield* Place, mstackHome }))
    }).pipe(Effect.scoped)
  const limitNow = Effect.gen(function*() {
    const text = yield* (yield* Files).read(join((yield* Place).mstackHome, "accounts.yaml"))
    const file = (yield* Effect.fromResult(parseYaml(text))) as typeof accounts
    return file.accounts.find(({ id }) => id === "key-1")?.monthly_usd
  })

  it.effect("changes the limit of a key when the option says so, and opens it at once", () =>
    withAccounts(Effect.gen(function*() {
      const machine = yield* MachineStore
      yield* keepMonth({ id: AccountId.make("key-1"), monthly_usd: 20 } as Key, { usd: 21 })
      yield* act(answer, "only", given)
      expect(yield* limitNow).toBe(50)
      expect((yield* machine.row("account_state", { account: AccountId.make("key-1") }))?.state).toBe("unknown")
      expect(yield* answerOf).toMatchObject({ key: "B" })
    })).pipe(Effect.provide(desk(asks))))

  it.effect("no-such-option: another amount is not an answer, and it says the command that sets it", () =>
    withAccounts(Effect.gen(function*() {
      const no = yield* Effect.flip(act(answer, "only", { ...given, option: "other", words: "súbelo a 100" }))
      expect(no).toMatchObject({ rule: "no-such-option", satisfy: expect.stringContaining("`mstack account limit key-1 <usd>`") })
      expect(yield* answerOf).toBeNull()
      expect(yield* messages).toEqual([])
      expect(answer.contract.forms.only.input.option.doc).toContain("`mstack account limit`")
    })).pipe(Effect.provide(desk(asks))))

  it.effect("no-such-option: the owner set a higher limit since it was asked, and an answer does not lower it", () =>
    withAccounts(Effect.gen(function*() {
      yield* setMonthly(AccountId.make("key-1"), 200)
      const no = yield* Effect.flip(act(answer, "only", given))
      expect(no).toMatchObject({ rule: "no-such-option", says: expect.stringContaining("at USD 200 a month"), satisfy: expect.stringContaining("`mstack account limit key-1 50`") })
      expect(yield* limitNow).toBe(200)
      expect(yield* answerOf).toBeNull()
    })).pipe(Effect.provide(desk(asks))))

  // The question was with 20, and the answer is 50
  it.effect.each([200, 45, 10])("cut after the records, it does not go over the USD %i that the owner set before it was finished", (newer) =>
    withAccounts(Effect.gen(function*() {
      const real = yield* Records
      const dies = Records.of({ ...real, write: (what) => Effect.andThen(real.write(what), Effect.die("the power went out")) })
      yield* Effect.exit(act(answer, "only", given).pipe(Effect.provideService(Records, dies)))
      yield* setMonthly(AccountId.make("key-1"), newer)
      const [left] = yield* (yield* Store).rows("intent", { done_at: null })
      expect(yield* finishIntent(left!)).toBe(true)
      expect(yield* limitNow).toBe(newer)
    })).pipe(Effect.provide(desk(asks))))

  it.effect("leaves the limit of a key as it is when the option says nothing of it", () =>
    withAccounts(Effect.gen(function*() {
      yield* act(answer, "only", { ...given, option: "A" })
      expect(yield* limitNow).toBe(20)
    })).pipe(Effect.provide(desk(asks))))

  it.effect("is finished by the supervisor when it died after the records, and the limit changes once", () =>
    withAccounts(Effect.gen(function*() {
      const real = yield* Records
      const dies = Records.of({ ...real, write: (what) => Effect.andThen(real.write(what), Effect.die("the power went out")) })
      yield* Effect.exit(act(answer, "only", given).pipe(Effect.provideService(Records, dies)))
      expect(yield* answerOf).toMatchObject({ key: "B" })
      expect(yield* limitNow).toBe(20)
      const [left] = yield* (yield* Store).rows("intent", { done_at: null })
      expect(yield* finishIntent(left!)).toBe(true)
      expect(yield* limitNow).toBe(50)
      // The owner changes it by hand after it, and what is over does not come back
      yield* setMonthly(AccountId.make("key-1"), 70)
      yield* finishIntent(left!)
      expect(yield* limitNow).toBe(70)
    })).pipe(Effect.provide(desk(asks))))

  it.effect("could not run: the key is not there any more", () =>
    withAccounts(Effect.gen(function*() {
      const failed = yield* Effect.flip(act(answer, "only", given))
      expect(failed).toMatchObject({ _tag: "Unavailable", needs: "the monthly limit of a key" })
      expect(yield* answerOf).toBeNull()
    })).pipe(Effect.provide(desk({ [path]: asks[path]!.replaceAll("key-1", "key-9") }))))
})
