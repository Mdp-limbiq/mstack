import { isQuotaExceededError } from "@deepseek-ai/dsh-llm"
import type { Provider } from "../../core/schema/machine/index.ts"

/**
 * The code with which a provider says that an account ended. The row has only the ones that dsh does not know: it would take
 * them for a passing limit and try again. `null`: dsh knows by itself that it is spent.
 */
export const spentCode = ({ spent: { codes } }: Provider, message: string): string | null | undefined =>
  codes?.find((code) => message.includes(code)) ?? (isQuotaExceededError(message) ? null : undefined)
