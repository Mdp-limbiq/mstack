import { Effect } from "effect"
import { spawn } from "node:child_process"
import type { Caller } from "../../core/program/caller.ts"
import { projectIfHere } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import { Misused, Refused, Unavailable } from "../../core/schema/errors.ts"
import type { AccountId, ProviderId } from "../../core/schema/ids.ts"
import { Accounts } from "../../core/services/accounts.ts"
import { OwnerText } from "../../core/services/owner-text.ts"
import type { OwnerTexts } from "../../core/services/owner-text.ts"
import { Files } from "../../core/services/platform.ts"
import { onlyTheOwner } from "./add.ts"
import { codexFolder } from "./left/codex-app-server.ts"

/** Codex speaks to the terminal itself. All mstack gets is how it ended. */
const login = (folder: string, texts: OwnerTexts["accounts"]) =>
  Effect.callback<void, Unavailable>((resume) => {
    const failed = (says: string) => Effect.fail(new Unavailable({ needs: "codex login", says }))
    const child = spawn("codex", ["login"], { env: { ...process.env, CODEX_HOME: folder }, stdio: "inherit" })
    child.once("error", (error: NodeJS.ErrnoException) => resume(failed(error.code === "ENOENT" ? texts.noCodex : texts.noLogin)))
    child.once("exit", (code) => resume(code === 0 ? Effect.void : failed(texts.noLogin)))
    return Effect.sync(() => void child.kill())
  })

/** The owner opens only the folder that the reader will use for this account. */
export const signIn = Effect.fnUntraced(function*(caller: Caller, named: ProviderId, id: AccountId) {
  yield* onlyTheOwner(caller, undefined)
  yield* projectIfHere
  const accounts = yield* Accounts
  const { account, provider } = yield* accounts.now(id)
  if (provider.id !== named) {
    return yield* new Refused({ rule: "other-provider", says: `${id} is an account of ${provider.id}`, satisfy: `Name an account of ${named}` })
  }
  if (provider.left?.source !== "codex-app-server") return yield* new Misused({ says: `${named} does not read its quota through Codex` })
  const texts = yield* (yield* OwnerText).group("accounts")
  const folder = codexFolder((yield* Place).mstackHome, account)
  const files = yield* Files
  yield* files.makeFolder(folder, 0o700)
  if (account.quota_from === undefined) {
    const info = yield* files.info(folder)
    if (info?.kind !== "folder" || info.mode !== 0o700) return yield* new Unavailable({ needs: folder, says: texts.privateFolder })
  }
  yield* login(folder, texts)
  // On a failed read the old figures stay beside the error. They say nothing of this sign-in.
  const rows = (yield* accounts.readLeft(id)).filter(({ source }) => source === "codex-app-server")
  const why = rows.find(({ error }) => error !== null)?.error
  if (why != null || rows.length === 0) return yield* new Unavailable({ needs: "Codex", says: texts.noQuota(id, why ?? "it gave no window") })
  return { account: id, says: texts.quota(rows) }
})
