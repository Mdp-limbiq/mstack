import { Effect } from "effect"
import { OwnerText } from "../../core/services/owner-text.ts"

export const texts = Effect.flatMap(OwnerText, (one) => one.group("setup"))
