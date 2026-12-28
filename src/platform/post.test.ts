import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { Post } from "../core/releases/sending.ts"
import { layerPost } from "./post.ts"

const token = "ghp_of-the-test"

it.live("sends one request, follows no other address, and what fails has nothing of the token", () =>
  Effect.gen(function*() {
    const seen: Array<{ readonly url: string | undefined; readonly authorization: string | undefined; readonly type: string | undefined; readonly body: string }> = []
    const server = createServer((request, response) => {
      let body = ""
      request.on("data", (part) => (body += part)).on("end", () => {
        seen.push({ url: request.url, authorization: request.headers.authorization, type: request.headers["content-type"], body })
        if (request.url === "/away") response.writeHead(302, { location: "/other" }).end()
        else if (request.url === "/cut") request.socket.destroy()
        else response.writeHead(204).end()
      })
    })
    const url = yield* Effect.acquireRelease(
      Effect.promise(() => new Promise<string>((done) => server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))),
      () => Effect.sync(() => server.close().closeAllConnections())
    )
    const { send } = yield* Post
    const to = (path: string) => send({ url: `${url}${path}`, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{\"a\":1}" })
    expect(yield* to("/here")).toBe(204)
    expect(seen).toEqual([{ url: "/here", authorization: `Bearer ${token}`, type: "application/json", body: "{\"a\":1}" }])
    expect(yield* to("/away")).toBe(302)
    expect(seen.map((one) => one.url)).toEqual(["/here", "/away"])
    const error = yield* Effect.flip(to("/cut"))
    expect(error).toMatchObject({ _tag: "Unavailable", says: "it did not answer" })
    expect(JSON.stringify(error) + String(error.cause) + error.message).not.toContain(token)
  }).pipe(Effect.scoped, Effect.provide(layerPost)))
