import { sha256 } from "../schema/hash.ts"
import type { Account } from "../schema/machine/index.ts"

/** An address of mail that says to its owner which one it is, and nothing to anybody else: `b***@example.com`. */
export const cutIdentity = (mail: string): string => {
  const text = mail.trim()
  const at = text.lastIndexOf("@")
  return at < 1 ? text : `${text.slice(0, 1)}***${text.slice(at)}`
}

/** What the file keeps of an address: how it is shown, and how it is told from another one. */
export const identityOf = (mail: string): Required<Pick<Account, "identity" | "identity_sha256">> => ({
  identity: cutIdentity(mail),
  identity_sha256: sha256(mail.trim().toLowerCase())
})
