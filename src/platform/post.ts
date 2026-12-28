import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { Post } from "../core/releases/sending.ts"
import { Unavailable } from "../core/schema/errors.ts"

const post = Effect.fnUntraced(function*({ body, headers, url }: Parameters<Post["Service"]["send"]>[0]) {
  const { execute } = yield* HttpClient.HttpClient
  // An address that sends to another one would take the token there
  const response = yield* HttpClientRequest.post(url).pipe(
    HttpClientRequest.bodyText(body, "application/json"),
    HttpClientRequest.setHeaders(headers),
    execute,
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
  )
  return response.status
})

/** What fails is said with no part of the request: its headers have the token. */
export const layerPost: Layer.Layer<Post> = Layer.succeed(Post, {
  send: (request) =>
    post(request).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError(() => new Unavailable({ needs: new URL(request.url).host, says: "it did not answer" })),
      Effect.provide(FetchHttpClient.layer)
    )
})
