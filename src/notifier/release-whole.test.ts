import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Scope } from "effect"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { defaultProject } from "../../test/support/world.ts"
import type { Caller } from "../core/program/caller.ts"
import { findPlace } from "../core/program/find-place.ts"
import { Place } from "../core/program/place.ts"
import { token } from "../core/releases/fixtures/other-side.ts"
import { enters, readyRecords } from "../core/releases/fixtures/project.ts"
import { DatedId } from "../core/schema/ids.ts"
import { Records } from "../core/services/records.ts"
import { Computer } from "../core/stages/fixtures/team.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { layerSystem } from "../platform/layer.ts"
import { actOnce } from "../programs/owner-side/fixtures/desk.ts"
import release from "../programs/release.ts"
import { build, makeComputer } from "./fixtures/computer.ts"

const scope = Effect.runSync(Scope.make())
let dist: string
beforeAll(async () => {
  dist = await Effect.runPromise(build.pipe(Effect.provideService(Scope.Scope, scope), Effect.provide(layerSystem)))
}, 120_000)
afterAll(() => Effect.runPromise(Scope.close(scope, Exit.void)))

const infra: Caller = { _tag: "Role", role: "infrastructure-cto", address: "infrastructure-cto", session: "s-1" }

const readText = (path: string) => readFileSync(path, "latin1")
const publishTemp = /^\.(.+\.html)\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/
const textsIn = (folder: string, { board, listed, read = readText }: {
  readonly board?: string
  readonly listed?: ReadonlyArray<string>
  readonly read?: typeof readText
} = {}): ReadonlyArray<readonly [string, string]> => {
  if (!existsSync(folder)) return []
  return (listed ?? readdirSync(folder, { recursive: true, encoding: "utf8" }))
    .map((entry) => {
      const path = join(folder, entry)
      const name = board !== undefined && dirname(path) === board ? publishTemp.exec(basename(path))?.[1] : undefined
      return { path, sibling: name === undefined ? undefined : join(dirname(path), name) }
    })
    .filter(({ path, sibling }) => sibling !== undefined || statSync(path, { throwIfNoEntry: false })?.isFile())
    .flatMap(({ path, sibling }): ReadonlyArray<readonly [string, string]> => {
      if (sibling === undefined) return [[path, read(path)]]
      try {
        return statSync(path).isFile() ? [[path, read(path)]] : []
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
      }
      // Publication can replace a board we already read, or make one absent from the listing.
      return [[sibling, read(sibling)]]
    })
}

describe("a board that is published during the release scan", () => {
  const tempOf = (name: string) => `board/.${name}.html.00000000-0000-4000-8000-000000000001.tmp`
  const inBoard = (work: (folder: string, board: string) => void) => {
    const folder = mkdtempSync(join(tmpdir(), "release-scan-"))
    try {
      const board = join(folder, "board")
      mkdirSync(board)
      work(folder, board)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }

  it("reads a board first published after listing and still scans a temporary that remains", () =>
    inBoard((folder, board) => {
      const temp = join(folder, tempOf("first"))
      const stillThere = join(folder, tempOf("other"))
      const published = join(board, "first.html")
      writeFileSync(temp, "first published text")
      writeFileSync(stillThere, "synthetic temporary marker")
      const listed = readdirSync(folder, { recursive: true, encoding: "utf8" })
      renameSync(temp, published)
      assert.deepEqual(Object.fromEntries(textsIn(folder, { board, listed })), {
        [published]: "first published text",
        [stillThere]: "synthetic temporary marker"
      })
    }))

  it("keeps both versions when publication happens at open after the board was already read", () =>
    inBoard((folder, board) => {
      const listed = ["board/first.html", tempOf("first")]
      const published = join(folder, "board/first.html")
      const temp = join(folder, tempOf("first"))
      writeFileSync(published, "old board text")
      writeFileSync(temp, "new board text")
      const read = (path: string) => {
        if (path === temp) renameSync(temp, published)
        return readText(path)
      }
      assert.deepEqual(textsIn(folder, { board, listed, read }), [[published, "old board text"], [published, "new board text"]])
    }))

  it("fails if the replacement is missing or the read error is not a publication", () =>
    inBoard((folder, board) => {
      const listed = [tempOf("first")]
      assert.throws(() => textsIn(folder, { board, listed }), { code: "ENOENT" })
      writeFileSync(join(folder, tempOf("first")), "still here")
      const denied = Object.assign(new Error("synthetic read denial"), { code: "EACCES" })
      assert.throws(() => textsIn(folder, { board, listed, read: () => { throw denied } }), { code: "EACCES" })
      const ordinary = "board/ordinary.tmp"
      writeFileSync(join(folder, ordinary), "ordinary temporary")
      const read = (path: string) => {
        rmSync(path)
        return readText(path)
      }
      assert.throws(() => textsIn(folder, { board, listed: [ordinary], read }), { code: "ENOENT" })
    }))
})

describe.each(["claude", "codex"] as const)("the owner, in a chat of %s", (tool) => {
  it.live("approves a single release with the words of the owner", () =>
    Effect.gen(function*() {
      const computer = yield* makeComputer(dist, { project: defaultProject, records: readyRecords })
      const { world } = computer
      const { home, mstackHome, project, root } = world
      mkdirSync(join(home, ".claude"))
      mkdirSync(join(home, ".codex"))
      yield* computer.hooks.put
      let releaseId: string
      const chat = yield* computer.chat({
        tool,
        obeys: async (words, { run }) => {
          if (words === "Sé el controlador.") {
            await run(`controller here --tool ${tool} --project '${project}'`)
            await run("brief controller")
          }
          if (words === "Sí, que salga") await run(`release approve ${releaseId}`, words)
          // The hook does not print how the work goes: the chat asks for it when the owner does
          if (words === "¿Salió?") await run("progress")
        }
      })
      const write = (words: string) => Effect.promise(() => chat.write(words))
      const fromHooks = () => chat.lines.filter(({ by, turn }) => by === "hook" && turn === chat.lines.at(-1)!.turn).map(({ text }) => text).join("\n")
      yield* Effect.promise(() => chat.open())
      yield* write("Sé el controlador.")
      // It is who writes in the queue of Codex. The wait of Claude looks by itself
      if (tool === "codex") computer.launchNotifier()

      mkdirSync(join(mstackHome, "keys"), { recursive: true, mode: 0o700 })
      writeFileSync(join(mstackHome, "keys", "release-facturas"), token, { mode: 0o600 })

      const inProject = <A, E, R>(work: Effect.Effect<A, E, R>) =>
        work.pipe(Effect.provide(layerOf(layerSystem) as never), Effect.provideServiceEffect(Place, findPlace({ folder: project, project: undefined, env: world.env }))) as Effect.Effect<A, unknown>
      yield* enters("dates", "Las facturas salen con la fecha del cliente", { "src/dates.txt": "ten\n" }).pipe(Effect.provideService(Computer, world))
      const asked = yield* inProject(actOnce(release, "propose", { environment: "production" }, { caller: infra }).pipe(Effect.provide(release.layer as never)))
      releaseId = (asked as { readonly id: string }).id
      yield* write("¿Qué hay?")
      expect(chat.lines.some(({ text }) => text.includes(`mstack release approve ${releaseId}`))).toBe(true)
      yield* write("Sí, que salga")
      const now = yield* inProject(Effect.flatMap(Records, (records) => records.get("release", DatedId.make(releaseId))))
      expect(now.value.header).toMatchObject({ state: "approved", words: "Sí, que salga", approved_by: "owner" })
      yield* write("¿Salió?")
      expect(fromHooks()).not.toContain("production")
      expect(chat.lines.filter(({ by, turn }) => by === "command" && turn === chat.lines.at(-1)!.turn).map(({ text }) => text).join("\n")).toContain("production")

      const files = [...textsIn(mstackHome, { board: join(mstackHome, "board") }), ...textsIn(join(project, ".mstack")), ...textsIn(join(root, "tmp"))]
      expect(files.filter(([, text]) => text.includes(token)).map(([path]) => path)).toEqual([join(mstackHome, "keys", "release-facturas")])
      expect(chat.lines.some(({ text }) => text.includes(token))).toBe(false)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 120_000)
})
