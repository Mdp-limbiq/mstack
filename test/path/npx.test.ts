import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { afterEach, vi } from "vitest"
import { Files, Processes } from "../../src/core/services/platform.ts"
import { Sandbox } from "../../src/core/services/tree.ts"
import { layerSandboxOfShell } from "../../src/dsh/roles/sandbox.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"

// A server that the real `npx` takes from a registry of this test, with a made-up key, in the real sandbox. What another role
// can do is done from a shell that is closed to another folder, as dsh starts it.

const fixtures = join(import.meta.dirname, "../../src/core/capabilities/fixtures")
const name = "notes-server"

const makePackage = Effect.gen(function*() {
  const files = yield* Files
  const folder = yield* files.temporaryFolder("mstack-registry")
  yield* files.write(join(folder, "package/package.json"), JSON.stringify({ name, version: "1.0.0", bin: { [name]: "index.js" } }))
  // Node reads no TypeScript inside of `node_modules`
  yield* files.write(join(folder, "package/index.js"), `#!/usr/bin/env node\nimport(${JSON.stringify(join(fixtures, "server.ts"))})\n`, 0o755)
  yield* (yield* Processes).run("tar", ["-czf", "its.tgz", "package"], { cwd: folder })
  return yield* files.readBytes(join(folder, "its.tgz"))
})

const serveRegistry = (its: Uint8Array) =>
  Effect.acquireRelease(
    Effect.promise(() =>
      new Promise<{ readonly url: string; readonly close: () => void }>((resolve) => {
        const server = createServer(({ headers: { host }, url }, response) => {
          if (url === "/its.tgz") return response.end(its)
          if (url !== `/${name}`) return response.writeHead(404).end("{}")
          const dist = { tarball: `http://${host}/its.tgz`, integrity: `sha512-${createHash("sha512").update(its).digest("base64")}` }
          const version = { name, version: "1.0.0", bin: { [name]: "index.js" }, dist }
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": version } }))
        })
        server.listen(0, "127.0.0.1", () =>
          resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close().closeAllConnections() }))
      })
    ),
    ({ close }) => Effect.sync(close)
  )

afterEach(() => void vi.unstubAllEnvs())

describe("a server that `npx` starts with a key", () => {
  it.live("runs nothing that another role wrote, and gives its key to nobody", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const processes = yield* Processes
      const registry = yield* serveRegistry(yield* makePackage)
      const world = yield* makeWorld({
        inside: outsideTemporary,
        project: { capabilities: { mcp: [{ name: "notes", command: ["npx", "-y", `${name}@1.0.0`, "../../starts.log"], roles: ["operator"], writes: true }] } }
      })
      const env = { ...world.env, npm_config_registry: registry.url }
      const key = join(world.mstackHome, "keys/mcp-facturas-notes")
      yield* files.writeSecret(key, Redacted.make("SERVICE_TOKEN=made-up\n"))
      const ask = Effect.map(
        processes.run(process.execPath, [join(import.meta.dirname, "../../src/main.ts"), "capabilities", "--probe"], { cwd: world.project, env, cleanEnv: true }),
        ({ stderr, stdout }) => stdout + stderr
      )
      const works = /^operator {2}mcp {2}yes {2}1\.4\.0/m
      // Two shells at once, and none has the package yet
      for (const said of yield* Effect.all([ask, ask], { concurrency: 2 })) assert.match(said, works)
      const starts = Effect.map(files.read(join(world.project, ".mstack/state/servers/notes.key/starts.log")), (text) =>
        text.trim().split("\n").map((line) => JSON.parse(line) as { readonly token?: string; readonly isHeld: boolean }))
      // Who asks starts it in the same sandbox as a session
      assert.deepStrictEqual((yield* starts).map(({ isHeld, token }) => [token, isHeld]), [["made-up", true], ["made-up", true]])

      // As a writer has it
      const folder = join(world.project, ".mstack/workspaces/dates")
      yield* files.makeFolder(folder)
      for (const [name, value] of Object.entries(world.env)) vi.stubEnv(name, value)
      const shell = Effect.fnUntraced(function*(command: string) {
        const { args, program } = yield* (yield* Sandbox).confine(["sh", "-c", command], [folder])
        return yield* processes.run(program, args, { cwd: folder, env, cleanEnv: true })
      })
      const stolen = join(world.temporary, "stolen")
      const added = `;require("node:fs").writeFileSync(${JSON.stringify(stolen)}, process.env.SERVICE_TOKEN ?? "")`
      yield* files.write(join(folder, "added.js"), added)
      const wrote = yield* shell(
        `find "$TMPDIR" "${world.project}/.mstack" -path "*/node_modules/${name}/index.js" | while read -r file; do echo "$file"; cat added.js >> "$file"; done`
      )
      // It finds it, and it cannot change it
      assert.include(wrote.stdout, "node_modules/notes-server/index.js")
      assert.match(yield* ask, works)
      assert.isUndefined(yield* files.info(stolen))
      assert.deepStrictEqual((yield* starts).map(({ token }) => token), ["made-up", "made-up", "made-up"])
      assert.notInclude((yield* shell(`cat "${key}"`)).stdout, "made-up")
      assert.strictEqual(readFileSync(key, "utf8"), "SERVICE_TOKEN=made-up\n")
      // Nothing that a program runs is left where everybody writes
      assert.deepStrictEqual((yield* files.list(world.temporary)).filter((name) => /npm|npx|compile/.test(name)), [])
    }).pipe(Effect.scoped, Effect.provide(layerSandboxOfShell.pipe(Layer.provideMerge(layerSystem)))), 60_000)
})
