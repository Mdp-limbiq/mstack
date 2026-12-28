import { Effect } from "effect"
import { printAddress } from "../../schema/address.ts"
import { ChangeName } from "../../schema/ids.ts"
import type { BacklogItem } from "../../schema/records/backlog.ts"
import { Stages } from "../../services/stages.ts"

/** Of an item that nobody opened yet: the one of its change, that a writer will write. */
export const ctoOfItem = ({ id, line }: Pick<BacklogItem, "id" | "line">) =>
  Effect.flatMap(Stages, ({ ctoOf }) => ctoOf({ line, writer: printAddress({ role: "writer", change: ChangeName.make(id.toLowerCase()) }) }))
