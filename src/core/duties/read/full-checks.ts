import type { ChangeFacts } from "../../services/stages.ts"

/** `null` until they end. */
export const fullChecks = ({ full }: ChangeFacts): "passed" | "failed" | null => (full === "passed" || full === "failed" ? full : null)
