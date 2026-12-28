import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { makeWorld } from "../../../test/support/world.ts"
import { hasSshd, startHost } from "../../core/infrastructure/fixtures/ssh-host.ts"
import { Place } from "../../core/program/place.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { Processes } from "../../core/services/platform.ts"
import { ownerText } from "../../owner-text/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import { makeComputer, of } from "./fixtures/computer.ts"
import { environmentRows, makeKeys, printsHere, pushRows } from "./production.ts"

// The rows of `setup` about the credentials of production, with a host of its own by SSH. Each secret is made up.

const variable = "MADE_UP_PAYMENTS_KEY"
const inventory = printYaml({
  format: "2.0", rev: 1, test_keys: null,
  tools: [{ name: "the cloud", token_files: ["~/.cloud/token"], prints: ["cloud print-token"] }],
  credentials: [{
    name: variable, what: "runtime-secret", environment: "production", created_by: "owner", lives_in: "The store of the provider", used_by: ["api"], can: "Charge",
    rotation: { due: "2030-01-01", how: "by hand" }, revoke: { by: "owner", how: "Its page" }, logged_in: "The log of the store"
  }]
})

const scene = Effect.gen(function*() {
  const world = yield* makeWorld({ mstackYaml: { merge: { push: "origin" } }, records: { "infrastructure/credentials.yaml": inventory } })
  const project = { name: "facturas", path: world.project, host: null, controller: undefined }
  const place = Layer.succeed(Place, {
    project: Effect.succeed(project), projects: Effect.succeed([project]), controller: Effect.succeed(undefined), folder: world.project, mstackHome: world.mstackHome, env: world.env
  })
  return { ...world, project, layer: Layer.mergeAll(place, layerSystem, ownerText("es")) }
})

describe("`mstack setup`, with a project that has credentials", () => {
  it.live.skipIf(!hasSshd)("makes its key, tries the host and says what is left, with the programs of the owner that have one in sight", () =>
    Effect.gen(function*() {
      const its = yield* scene
      const host = yield* startHost(join(its.root, "ssh host"))
      yield* its.git("remote", "add", "origin", host.repository("shop.git").address)
      const computer = yield* makeComputer()
      cpSync(its.project.path, computer.known[0]!.path, { recursive: true })
      const { pid } = yield* (yield* Processes).start(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { env: { [variable]: "made up" } })
      const setup = (flags: object = {}) =>
        Effect.map(computer.run(flags, { path: `${computer.bin}:/usr/bin:/bin` }), (rows) => {
          expect(of(rows, "una clave de producción a la vista").map(({ says }) => says)).toEqual([expect.stringContaining(`(proceso ${pid}) se abrió con ${variable}`)])
          const [push, ...others] = of(rows, "la clave con la que se sube")
          expect(others).toEqual([])
          return push
        })
      const key = join(computer.mstackHome, "keys", "git-facturas")

      expect(yield* setup()).toMatchObject({ state: "missing", says: expect.stringContaining("todavía no tiene una clave propia"), fix: "mstack setup --install" })
      expect(computer.isolation).toMatchObject({ homes: ["made up"], prints: ["cloud print-token"] })
      expect(existsSync(key)).toBe(false)

      expect(yield* setup({ install: true })).toMatchObject({ state: "missing", fix: `mstack setup --install --host-key ${host.fingerprint}` })
      expect(computer.isolation).toMatchObject({ homes: ["made up", "own"], prints: ["cloud print-token"] })
      expect(readFileSync(key, "utf8")).toContain("OPENSSH")
      expect(computer.read(".mstack/closed.yaml")).toContain("~/.cloud/token")
      // The host does not take it
      const refused = yield* setup({ install: true, host_key: host.fingerprint })
      expect(refused).toMatchObject({ state: "missing", says: expect.stringContaining("claves de despliegue") })
      expect(yield* setup()).toMatchObject({ state: "missing", says: expect.stringContaining("todavía no la aceptó") })

      host.allow(/ssh-ed25519 \S+/.exec(refused!.says)![0])
      expect(yield* setup({ install: true })).toMatchObject({ state: "there" })
      expect(yield* setup()).toMatchObject({ state: "there", says: expect.stringContaining("solo de este proyecto") })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 120_000)
})

describe("the credentials in `setup`", () => {
  it.live.skipIf(!hasSshd)("the key: the host to compare, the step of the owner, and that it counts", () =>
    Effect.gen(function*() {
      const its = yield* scene
      const host = yield* startHost(join(its.root, "ssh host"))
      yield* its.git("remote", "add", "origin", host.repository("shop.git").address)
      yield* Effect.gen(function*() {
        const projects = [its.project]
        expect(yield* pushRows(projects)).toMatchObject([{ state: "missing", needed: false, says: expect.stringContaining("todavía no tiene una clave propia"), fix: "mstack setup --install" }])
        const [asks] = yield* makeKeys(projects, undefined)
        expect(asks).toMatchObject({ state: "missing", says: expect.stringContaining(host.fingerprint), fix: `mstack setup --install --host-key ${host.fingerprint}` })
        const [step] = yield* makeKeys(projects, host.fingerprint)
        const publicKey = /ssh-ed25519 \S+/.exec(step!.says)![0]
        expect(step).toMatchObject({ state: "missing", says: expect.stringContaining("claves de despliegue") })
        expect(step!.says).not.toContain("PRIVATE")
        expect(yield* pushRows(projects)).toMatchObject([{ state: "missing", says: expect.stringContaining("todavía no la aceptó") }])
        host.allow(publicKey)
        expect(yield* makeKeys(projects, undefined)).toMatchObject([{ state: "there" }])
        expect(yield* pushRows(projects)).toMatchObject([{ state: "there", says: expect.stringContaining("solo de este proyecto") }])
        // The one of the user has it no more than before
        expect(readFileSync(join(its.mstackHome, "known_hosts"), "utf8")).toContain("127.0.0.1")
      }).pipe(Effect.provide(its.layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live("a remote where SSH cannot be used, and a project that sends nothing", () =>
    Effect.gen(function*() {
      const its = yield* scene
      yield* Effect.gen(function*() {
        expect(yield* pushRows([its.project])).toEqual([])
        expect(yield* makeKeys([its.project, { ...its.project, name: "none", path: its.root }], undefined)).toEqual([])
        yield* its.git("remote", "add", "origin", "git://127.0.0.1/shop")
        // The remote is of the owner: it is said as their decision, and never as a command to run
        const [row] = yield* makeKeys([its.project], undefined)
        expect(row).toMatchObject({ state: "missing", fix: expect.stringMatching(/^Es tu decisión.*cambia tú la dirección de origin/) })
        expect(row!.fix).not.toContain("git remote")
        expect((yield* pushRows([its.project])).map(({ fix }) => fix)).toEqual([row!.fix])
        expect(yield* printsHere).toEqual(["cloud print-token"])
      }).pipe(Effect.provide(its.layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live("a program of the owner with a credential in sight: its name, and not what it is worth", () =>
    Effect.gen(function*() {
      const its = yield* scene
      const value = `made-up-${"Zz9".repeat(5)}`
      mkdirSync(join(its.root, "apart"), { recursive: true })
      const file = join(its.root, "apart", "wait.mjs")
      writeFileSync(file, "setInterval(() => {}, 1000)\n")
      yield* Effect.gen(function*() {
        expect(yield* environmentRows([its.project])).toEqual([])
        const { pid } = yield* (yield* Processes).start(process.execPath, [file], { env: { [variable]: value } })
        const rows = yield* environmentRows([its.project])
        expect(rows).toMatchObject([{ state: "missing", says: expect.stringContaining(`«node» (proceso ${pid}) se abrió con ${variable}`) }])
        expect(JSON.stringify(rows)).not.toContain(value)
      }).pipe(Effect.scoped, Effect.provide(its.layer))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
})
