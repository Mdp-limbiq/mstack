import { parseCredentialsDocument } from "@deepseek-ai/dsh-credentials-local"
import { Effect } from "effect"
import { Files } from "../../../core/services/platform.ts"
import { documentOf } from "../document.ts"

/** What the document of the computer has for an account, read from the disk with the code of dsh. */
export const recordAt = Effect.fnUntraced(function*(mstackHome: string, account: string) {
  const path = documentOf(mstackHome)
  const text = yield* (yield* Files).readIfThere(path)
  return text === undefined ? undefined : parseCredentialsDocument(text, path).records.get(`mstack/${account}`)
})
