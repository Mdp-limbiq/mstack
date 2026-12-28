import { Effect } from "effect"
import { createServer } from "node:net"
import type { AddressInfo } from "node:net"
import { Unavailable } from "../../core/schema/errors.ts"

/** A port of this computer that nobody has now. Somebody else may take it before it is used. */
export const freePort = Effect.callback<number, Unavailable>((resume) => {
  const server = createServer()
  server.on("error", (error) => resume(Effect.fail(new Unavailable({ needs: "a free port", says: error.message }))))
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address() as AddressInfo
    server.close(() => resume(Effect.succeed(port)))
  })
})
