import { Effect } from "effect"
import { createServer } from "node:https"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import type { World } from "../../../../test/support/world.ts"
import { Files, Processes } from "../../../core/services/platform.ts"

/** A server of https with a certificate made for the trial. It gives the repository of the project, `files` by their path, and `{}` for the rest. */
export const serveProject = Effect.fnUntraced(function*(world: World, given: Readonly<Record<string, Uint8Array>> = {}) {
  const files = yield* Files
  const processes = yield* Processes
  const [key, certificate] = [join(world.root, "key.pem"), join(world.root, "certificate.pem")]
  yield* processes.run("openssl", [
    ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost"],
    ...["-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", certificate]
  ])
  yield* world.git("update-server-info")
  const options = { key: yield* files.read(key), cert: yield* files.read(certificate) }
  const context = yield* Effect.context<never>()
  const server = yield* Effect.acquireRelease(
    Effect.callback<ReturnType<typeof createServer>>((resume) => {
      const made = createServer(options, ({ url = "/" }, response) => {
        const path = url.split("?")[0]!
        if (!path.startsWith("/project.git/")) return void response.end(given[path] ?? "{}")
        const file = join(world.project, ".git", path.slice("/project.git/".length))
        void Effect.runPromiseWith(context)(Effect.option(files.readBytes(file))).then((found) => {
          if (found._tag === "Some") response.end(found.value)
          else response.writeHead(404).end()
        })
      })
      made.listen(0, "127.0.0.1", () => resume(Effect.succeed(made)))
    }),
    (made) => Effect.sync(() => {
      made.close()
      made.closeAllConnections()
    })
  )
  return { url: `https://localhost:${(server.address() as AddressInfo).port}`, certificate }
})
