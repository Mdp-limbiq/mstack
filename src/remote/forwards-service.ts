import { Context } from "effect"
import type { Effect } from "effect"
import type { Project } from "../core/program/place.ts"
import type { Unavailable } from "../core/schema/errors.ts"
import type { ChangeName } from "../core/schema/ids.ts"
import type { ForwardRow } from "../core/schema/tables/index.ts"

// Apart from what does it, because the notifier loads that only for a project of a server.

export interface Product {
  readonly change: ChangeName
  readonly side: ForwardRow["side"]
}

export class Forwards extends Context.Service<Forwards, {
  /** The port of this computer where it opens. Asked twice it is the same one. */
  readonly open: (project: Project, product: Product, port: number) => Effect.Effect<number, Unavailable>
  readonly close: (project: Project, product: Product) => Effect.Effect<void, Unavailable>
  /**
   * With what the server says that it is serving now: takes away the ones that are not there, and makes again the others,
   * that ended with the connection if it broke.
   */
  readonly follow: (project: Project, serving: ReadonlyArray<number>) => Effect.Effect<void, Unavailable>
}>()("mstack/remote/Forwards") {}
