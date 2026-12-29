import { Effect, Option, Redacted } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { changeAccounts, freeId, identityOf, providerNamed, readProjects, today, twinOf, withAccount, withAgain } from "../../core/accounts/index.ts"
import { isTheOwner } from "../../core/program/caller.ts"
import type { Caller } from "../../core/program/caller.ts"
import { Place } from "../../core/program/place.ts"
import { readOpened } from "../../core/records/machine-files.ts"
import type { Opened } from "../../core/records/machine-files.ts"
import { Misused, Refused, Unavailable } from "../../core/schema/errors.ts"
import type { PoolId, ProviderId } from "../../core/schema/ids.ts"
import { KeyName } from "../../core/schema/machine/accounts.ts"
import type { Account, Provider } from "../../core/schema/machine/index.ts"
import { Credentials } from "../../core/services/accounts.ts"
import type { Credential } from "../../core/services/accounts.ts"
import { OwnerText } from "../../core/services/owner-text.ts"
import { Files } from "../../core/services/platform.ts"
import { signInCommand } from "./left/codex-app-server.ts"
import { mailIn, signIn } from "./pi.ts"
import { Terminal } from "./terminal.ts"

// The owner opens an account: 10-accounts.md. What cannot be is refused before anything is asked, and what is asked and
// the provider's page are before the lock of the file, that is held only while it is written.

export interface ToAdd {
  readonly provider: ProviderId
  readonly pool: PoolId | undefined
  readonly projects: ReadonlyArray<string> | undefined
  readonly monthly_usd: number | undefined
  readonly words: string | undefined
}

export const onlyTheOwner = (caller: Caller, words: string | undefined): Effect.Effect<void, Refused> =>
  isTheOwner(caller, words) ? Effect.void : Effect.fail(
    new Refused({
      rule: "not-the-owner",
      says: "The accounts are of the owner",
      satisfy: "Run it in a terminal, or from the registered chat with what the owner wrote on standard input"
    })
  )

/** What the owner runs in a terminal, with all that was asked here. */
const commandOf = ({ monthly_usd, pool, projects, provider }: ToAdd) =>
  [
    "`mstack account add", provider,
    ...(pool === undefined ? [] : ["--pool", pool]),
    ...(projects === undefined ? [] : ["--projects", projects.join(",")]),
    ...(monthly_usd === undefined ? [] : ["--monthly-usd", monthly_usd])
  ].join(" ") + "`"

/** The owner said yes to it for every plan: while there is quota and approved work, the team works. */
const given: ReadonlySet<string> = new Set(["background-work"])

/** Each one is put to the owner and answered by them. Words of a chat answer nothing that they were not asked. */
const askConsents = Effect.fnUntraced(function*(provider: Provider, isAtTerminal: boolean, command: string) {
  const terminal = yield* Terminal
  const texts = yield* (yield* OwnerText).group("accounts")
  const day = yield* today
  for (const consent of provider.consent) {
    if (given.has(consent)) continue
    const no = (satisfy: string) => new Refused({ rule: "no-consent", says: `${provider.id} needs a yes of the owner to \`${consent}\`: ${texts.consent(consent)}`, satisfy })
    if (!isAtTerminal) return yield* no(`The owner answers it in a terminal: ${command}`)
    if (!texts.isYes(yield* terminal.ask(texts.yesOrNo(texts.consent(consent))))) return yield* no("Run it again when the answer is yes")
  }
  return Object.fromEntries(provider.consent.map((consent) => [consent, day]))
})

// ---------------------------------------------------------------- with a browser

/** This computer, for a provider that asks which one it is. It is not a secret, and it is always the same. */
const deviceId = Effect.gen(function*() {
  const files = yield* Files
  const path = join((yield* Place).mstackHome, "device-id")
  const before = (yield* files.readIfThere(path))?.trim()
  if (before !== undefined && before !== "") return before
  const made = randomUUID()
  yield* files.write(path, `${made}\n`)
  return made
})

const signInLasts = "15 minutes"

const withBrowser = Effect.fnUntraced(function*(provider: Provider, isAtTerminal: boolean) {
  const terminal = yield* Terminal
  const texts = yield* (yield* OwnerText).group("accounts")
  if (provider.app_cap !== undefined) yield* terminal.say(texts.cap)
  const quotaFrom = isAtTerminal && provider.left !== null && provider.left.source !== "codex-app-server"
    ? yield* terminal.ask(texts.quotaFrom(provider.left.source)) : ""
  yield* terminal.say(texts.signIn)
  const open = Effect.runForkWith(yield* Effect.context<never>())
  const credential = yield* signIn(provider, yield* deviceId, {
    notify: (event) => {
      if (event.type === "auth_url") open(terminal.openPage(event.url))
    },
    // Of the ways to sign in, the browser of this computer. Nobody types a code: the page comes back by itself
    prompt: (asked) => asked.type === "select" ? Promise.resolve(asked.default ?? asked.options[0]!.id) : new Promise(() => {})
  }).pipe(Effect.timeoutOrElse({
    duration: signInLasts,
    orElse: () => Effect.fail(new Unavailable({ needs: provider.id, says: `nobody signed in within ${signInLasts}` }))
  }))
  const mail = mailIn(credential) ?? (isAtTerminal ? yield* terminal.ask(texts.mail) : "")
  if (mail === "") return yield* new Unavailable({ needs: "whose account it is", says: `${provider.id} did not say it, so the owner says it in a terminal. Nothing was kept` })
  yield* terminal.say(texts.signedIn)
  return { credential, more: { ...identityOf(mail), ...(quotaFrom === "" ? {} : { quota_from: quotaFrom }) } }
})

// ---------------------------------------------------------------- with a key

const noAmount = (provider: Provider) =>
  new Refused({
    rule: "no-monthly-cap",
    says: `${provider.id} is paid by use, and nobody said how much it may spend`,
    satisfy: "Give `--monthly-usd` with the most for each month"
  })

const readKeyName = (name: string) =>
  KeyName.make(`file:${name}`, { disableChecks: true }).match(/^file:[a-z0-9]+([._-][a-z0-9]+)*$/) === null
    ? Effect.fail(new Misused({ says: `${name} is not a name for a key. Use small letters and numbers, such as mstack-key-1, and never the key` }))
    : Effect.succeed(KeyName.make(`file:${name}`))

/** The account that has the key of this name. Its owner gives it another one. */
const withThisKey = ({ accounts: { accounts } }: Opened, { id }: Provider, key: KeyName) =>
  accounts.find((one) => one.provider === id && one.key === key)

const withKey = Effect.fnUntraced(function*(opened: Opened, provider: Provider, monthly_usd: number, isAtTerminal: boolean, command: string) {
  if (!isAtTerminal) {
    return yield* new Unavailable({ needs: "the key", says: `one is never given in a chat. The owner writes it in a terminal: ${command}` })
  }
  const terminal = yield* Terminal
  const texts = yield* (yield* OwnerText).group("accounts")
  const own = freeId(opened, provider)
  const key = yield* readKeyName((yield* terminal.ask(texts.keyName(own))) || own)
  // Before the key is asked. It is looked at again when the file is written, because another terminal may add it meanwhile
  if (withThisKey(opened, provider, key) === undefined) {
    yield* withAccount(opened, { account: { id: own, provider: provider.id, key }, provider, pool: undefined, projects: "all" })
  }
  const text = (yield* terminal.secret(texts.key)).trim()
  if (text === "") return yield* new Misused({ says: `the key ${key} is empty` })
  return { credential: { secret: Redacted.make(text), renew_at: null } satisfies Credential, more: { key, monthly_usd } }
})

// ---------------------------------------------------------------- both

/** Of a provider that signs in, the account whose sign-in is over: this one may be its new sign-in. */
const isOver = Effect.fnUntraced(function*(account: Account | undefined) {
  return account !== undefined && !(yield* (yield* Credentials).isThere(account))
})

/** The account that has this key with another name. Its month would be counted twice. */
const sameSecret = Effect.fnUntraced(function*({ accounts: { accounts } }: Opened, { secret }: Credential) {
  const credentials = yield* Credentials
  for (const one of accounts.filter(({ key }) => key !== undefined)) {
    const its = yield* Effect.option(credentials.current(one, () => Effect.fail(new Unavailable({ needs: one.id, says: "a key is not renewed" }))))
    if (Option.isSome(its) && Redacted.value(its.value.secret) === Redacted.value(secret)) {
      return yield* new Refused({ rule: "same-identity", says: `${one.id} has the same key, with the name ${one.key}`, satisfy: "Make another key in the page of the provider" })
    }
  }
})

export const addAccount = Effect.fnUntraced(function*(caller: Caller, toAdd: ToAdd) {
  const { monthly_usd, pool, projects: named, provider: id, words } = toAdd
  const command = commandOf(toAdd)
  yield* onlyTheOwner(caller, words)
  const isAtTerminal = caller._tag === "Owner"
  if (pool === undefined && named !== undefined) return yield* new Misused({ says: "`--projects` says who may use a pool, so it needs `--pool`" })
  const credentials = yield* Credentials
  const opened = yield* readOpened
  const provider = yield* providerNamed(opened, id)
  const projects = yield* readProjects(opened, named ?? ["all"])
  const isKey = provider.sign_in === "key"
  if (!isKey && monthly_usd !== undefined) return yield* new Misused({ says: `${id} is a plan, and \`--monthly-usd\` is for a key` })

  const ofPool = opened.accounts.accounts.find((one) => one.id === (pool === undefined ? undefined : opened.accounts.pools[pool]?.account))
  const isAgain = ofPool?.provider === id && !isKey && (yield* isOver(ofPool))
  if (!isAgain) yield* withAccount(opened, { account: { id: freeId(opened, provider), provider: id }, provider, pool, projects })

  if (isKey && monthly_usd === undefined) return yield* noAmount(provider)
  const consent = yield* askConsents(provider, isAtTerminal, command)
  const { credential, more } = isKey ? yield* withKey(opened, provider, monthly_usd!, isAtTerminal, command) : yield* withBrowser(provider, isAtTerminal)

  const added = yield* changeAccounts((now) =>
    Effect.gen(function*() {
      const twin = "key" in more ? withThisKey(now, provider, more.key) : twinOf(now, { provider: id, ...more })
      const again = twin !== undefined && (isKey || (yield* isOver(twin)))
      const account: Account = again
        ? { ...twin, ...more, consent: { ...twin.consent, ...consent } }
        : { id: freeId(now, provider), provider: id, ...more, consent }
      const accounts = yield* (again ? withAgain : withAccount)(now, { account, provider, pool, projects })
      if (isKey) yield* sameSecret(now, credential)
      // Before the file names it: an account that is there and has no credential would stop who works
      yield* credentials.keep(account, credential)
      return [accounts, { account: account.id, provider: id, pool: pool ?? null, projects: pool === undefined ? [] : projects === "all" ? ["all"] : projects }] as const
    }))
  if (provider.left?.source === "codex-app-server") {
    const texts = yield* (yield* OwnerText).group("accounts")
    yield* (yield* Terminal).say(texts.quotaAfter(signInCommand(id, added.account)))
  }
  return added
})
