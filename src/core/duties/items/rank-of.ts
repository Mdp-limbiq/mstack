import type { BacklogItem } from "../../schema/records/backlog.ts"
import type { Rank } from "../../services/admission.ts"

/** What makes the work of an item go before other work of its class. */
export const rankOf = (item: BacklogItem, items: Iterable<BacklogItem>): Required<Rank> => {
  let unblocks = 0
  for (const { after, state } of items) if (state !== "done" && state !== "dropped" && after.some((one) => one === item.id)) unblocks += 1
  return { unblocks, order: item.priority }
}
