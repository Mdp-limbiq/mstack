import { Effect } from "effect"
import { join } from "node:path"
import { constants, zstdDecompressSync } from "node:zlib"
import { AccountId } from "../../src/core/schema/ids.ts"
import { monthRow } from "../../src/core/accounts/monthly.ts"
import { Accounts } from "../../src/core/services/accounts.ts"
import { Files } from "../../src/core/services/platform.ts"
import { MachineStore, Store } from "../../src/core/services/store.ts"
import { layerComputer } from "../path/computer.ts"
import { startDsh } from "../path/dsh.ts"
import { layerStoreAt } from "../path/layer.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import type { Result, Trial } from "./trials.ts"

// One turn of a writer that searches the web once, with a real key: that the provider takes the request, that its search
// has the form that its document gives, and that the month counts what the provider charges. The owner compares it with the
// provider's page. What it can cost is the limit of the account: the key makes no request over it.

interface ToolResult {
  readonly type: string
  readonly data: { readonly message: { readonly content: ReadonlyArray<{ readonly text?: string }> }; readonly meta?: { readonly sources?: ReadonlyArray<unknown> } }
}

/** What the tool gave to the role, from the log of dsh. The writer calls no other one. */
const saidBySearch = Effect.fnUntraced(function*(project: string) {
  const files = yield* Files
  const under = (folder: string) => Effect.map(files.list(folder), (names) => names.map((name) => join(folder, name)))
  const inside = (folders: ReadonlyArray<string>) => Effect.map(Effect.forEach(folders, under), (all) => all.flat())
  const logs = (yield* under(join(project, ".mstack", "host", "sessions")).pipe(Effect.flatMap(inside), Effect.flatMap(inside))).filter((path) => path.endsWith(".jsonl.zstd"))
  const texts = yield* Effect.forEach(logs, (path) =>
    Effect.map(files.readBytes(path), (bytes) => zstdDecompressSync(bytes, { finishFlush: constants.ZSTD_e_flush }).toString("utf8")))
  return texts.flatMap((text) => text.split("\n")).filter((line) => line.includes("\"tool/result\"")).map((line) => JSON.parse(line) as ToolResult).map(({ data }) => ({
    text: data.message.content.map(({ text }) => text ?? "").join("\n"),
    sources: data.meta?.sources?.length ?? 0
  }))
})

export const trySearch = Effect.fnUntraced(function*({ account, effort, env, home, model }: Trial) {
  const world = { ...yield* makeWorld({ inside: outsideTemporary }), home, mstackHome: join(home, ".mstack") }
  const inComputer = Effect.provide(layerComputer(world.mstackHome))
  const spent = Effect.flatMap(MachineStore, (machine) => machine.row("account_window", monthRow(AccountId.make(account)))).pipe(
    Effect.map((row) => row?.amount ?? 0),
    inComputer
  )
  const before = yield* spent
  const { end, failed, inReport, said } = yield* Effect.gen(function*() {
    const store = yield* Store
    const dsh = yield* startDsh(world, "", join(import.meta.dirname, "../path/plugin/try-search.ts"), {
      providers: Effect.flatMap(Accounts, (accounts) => accounts.providers).pipe(Effect.orDie, inComputer),
      env: { ...env, MSTACK_TRY_ACCOUNT: account, MSTACK_TRY_MODEL: model, MSTACK_TRY_EFFORT: effort }
    })
    yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
    const seen = JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json"))) as { readonly end?: { readonly _tag: string }; readonly cost?: number | null }
    return { end: seen.end, inReport: seen.cost ?? null, failed: seen, said: yield* saidBySearch(world.project) }
  }).pipe(Effect.provide(layerStoreAt(world.project)))
  const cost = (yield* spent) - before
  return {
    isGood: end?._tag === "Ended" && said.length > 0 && said.every(({ sources }) => sources > 0),
    lines: [`the turn: ${JSON.stringify(end ?? failed)}`, ...said.map((one) => `the search said:\n${one.text.slice(0, 2000)}`), `mstack counted USD ${cost.toFixed(5)} in the month, and \`account report\` says USD ${inReport ?? "?"}. Compare it with the page of the provider`]
  } satisfies Result
}, Effect.scoped)
