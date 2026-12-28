import { wholeNames } from "../../core/program/contracts/index.ts"

type FormOf<Name> = Name extends `account ${infer Form}` ? Form : never
export type AccountForm = FormOf<(typeof wholeNames)[number]>

/** Each account form has its own contract and module. */
export const accountForms: ReadonlyArray<AccountForm> = wholeNames
  .filter((name) => name.startsWith("account "))
  .map((name) => name.slice("account ".length) as AccountForm)

export const accountHelp = `Usage: mstack account <${accountForms.join("|")}>

\`mstack account <one of these> --help\` says the rest.
`
