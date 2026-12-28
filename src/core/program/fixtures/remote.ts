import { Effect, Layer, Stream } from "effect"
import { Remote } from "../../services/remote.ts"
import type { RemoteOutput } from "../../services/remote.ts"

// A server that prints the command that it got, says one line, and answers no.

const bytes = (text: string) => new TextEncoder().encode(text)

export default Layer.succeed(Remote, {
  run: ({ caller, input, project, ...rest }) =>
    Stream.fromIterable<RemoteOutput>([
      {
        _tag: "Out",
        bytes: bytes(JSON.stringify({
          ...rest,
          host: project.host,
          caller: caller._tag,
          input: input === undefined ? null : new TextDecoder().decode(input)
        }))
      },
      { _tag: "Err", bytes: bytes("from the server\n") },
      { _tag: "End", code: 1 }
    ]),
  version: () => Effect.succeed("2.0.0"),
  sendPending: () => Effect.succeed([])
})
