import type { Accounts, Provider, Providers } from "../../schema/machine/index.ts"

// The accounts of a computer: two plans of one provider that allows one at once, and two keys.

const provider = (one: Partial<typeof Provider.Encoded> & Pick<typeof Provider.Encoded, "id">): typeof Provider.Encoded => ({
  reached_by: { adapter: "pi-ai", provider: "any" },
  sign_in: "key",
  paid: "use",
  active_accounts: null,
  consent: [],
  renew_minutes: null,
  left: null,
  left_why: "Nothing can be read",
  spent: { codes: null, back_at: "unknown", ask_again_minutes: 60 },
  runs_on: ["local"],
  credential: one.sign_in === "browser" ? "sign-in" : "key",
  search: false,
  cache: { read: null, write: null },
  prices: null,
  source: {},
  read: "2026-12-23",
  tried: null,
  ...one
})

export const providers: typeof Providers.Encoded = {
  format: "2.0",
  providers: [
    provider({ id: "plan", sign_in: "browser", paid: "plan", active_accounts: 1 }),
    provider({ id: "keys", prices: { "model-a": { input: 1, output: 2 }, "model-b": { input: 1, output: 2 } } }),
    provider({ id: "small", prices: { "model-a": { input: 1, output: 2 } } })
  ]
}

const key = (id: string, of = "keys") => ({ id, provider: of, key: `file:${id}`, monthly_usd: 20 })

export const accounts: typeof Accounts.Encoded = {
  format: "2.0",
  accounts: [
    { id: "plan-1", provider: "plan", identity: "b***@example.com" },
    { id: "plan-2", provider: "plan", identity: "c***@example.com" },
    key("key-1"),
    key("key-2"),
    key("small-1", "small")
  ],
  pools: {
    main: { account: "plan-1", projects: "all" },
    spare: { account: "key-1", projects: ["facturas"] },
    other: { account: "key-2", projects: ["facturas"] },
    theirs: { account: "small-1", projects: ["otro"] }
  }
}
