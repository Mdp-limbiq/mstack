import { Effect, Stream } from "effect"

/** What comes from a stream, and also something each so many milliseconds, asked for each time. */
export const orEvery = <A, E, R, E2, R2>(stream: Stream.Stream<A, E, R>, millis: Effect.Effect<number, E2, R2>) =>
  Stream.merge(
    Stream.map(stream, () => undefined),
    Stream.fromEffectRepeat(Effect.flatMap(millis, (time) => Effect.sleep(time)))
  )
