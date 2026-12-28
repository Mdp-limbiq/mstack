import { Context } from "effect"
import type { Effect } from "effect"

/**
 * The ports of this computer, as a product that runs needs them. `src/core` has no network, so whoever runs this code gives
 * it: `src/programs/serve/ports.ts`.
 */
export class Ports extends Context.Service<Ports, {
  /** Nobody listens on any of the ten that start there. */
  readonly areFree: (base: number) => Effect.Effect<boolean>
  /** Asks for that path at 127.0.0.1. From 200 to 399 is yes, and nothing else is. */
  readonly answers: (port: number, path: string) => Effect.Effect<boolean>
  /** Another address of this computer where one of the ten answers. Somebody in the same network can open it. */
  readonly openAt: (base: number) => Effect.Effect<string | undefined>
}>()("mstack/Ports") {}

/** `MSTACK_PORT_BASE` and the nine after it. */
export const tenFrom = (base: number): ReadonlyArray<number> => Array.from({ length: 10 }, (_, at) => base + at)
