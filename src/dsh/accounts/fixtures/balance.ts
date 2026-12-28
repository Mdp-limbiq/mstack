import { Effect } from "effect"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { redirectFetch } from "./redirect.ts"

/** The provider of a key, that answers this to whoever asks what is left. Gives what it was asked. */
export const balanceIs = Effect.fnUntraced(function*(status: number, body: unknown) {
  const asked: Array<string> = []
  const server = createServer(({ headers, method, url }, answer) => {
    asked.push(`${method} ${url} ${headers.authorization}`)
    answer.writeHead(status, { "content-type": "application/json" }).end(typeof body === "string" ? body : JSON.stringify(body))
  })
  yield* Effect.acquireRelease(
    Effect.promise(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))),
    () => Effect.promise(() => new Promise((resolve) => server.close(resolve)))
  )
  const models = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ models })), (restore) => Effect.sync(restore))
  return asked
})
