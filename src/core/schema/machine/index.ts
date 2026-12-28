import { Result } from "effect"
import type { Schema } from "effect"
import { decodeWith, encodeWith, parseYaml, printYaml } from "../codec.ts"
import type { Refused } from "../errors.ts"
import type { Day } from "../ids.ts"
import { MstackYaml, mstackYamlRules } from "../records/mstack-yaml.ts"
import { refusals } from "../rule.ts"
import type { Rule } from "../rule.ts"
import { Accounts, accountsRules } from "./accounts.ts"
import { Closed } from "./closed.ts"
import { Controller, Machine, Projects, projectsRules } from "./machine.ts"
import { Providers } from "./providers.ts"

/** A file of YAML that is not a record: of the product, of the computer, or of mstack itself. */
export interface YamlFile<S extends Schema.Codec<unknown, unknown>> {
  readonly name: string
  readonly schema: S
  readonly rules: ReadonlyArray<Rule<S["Type"]>>
}

const file = <S extends Schema.Codec<unknown, unknown>>(name: string, schema: S, rules: ReadonlyArray<Rule<S["Type"]>> = []): YamlFile<S> => ({ name, schema, rules })

export const yamlFiles = {
  mstack: file("mstack.yaml", MstackYaml, mstackYamlRules),
  accounts: file("accounts.yaml", Accounts, accountsRules),
  projects: file("projects.yaml", Projects, projectsRules),
  machine: file("machine.yaml", Machine),
  controller: file("controller.yaml", Controller),
  providers: file("providers.yaml", Providers),
  closed: file("closed.yaml", Closed)
} as const

export const readYamlFile = <S extends Schema.Codec<unknown, unknown>>(kind: YamlFile<S>, text: string): Result.Result<S["Type"], Refused> =>
  Result.flatMap(parseYaml(text), decodeWith(kind.schema, "file-schema"))

export const printYamlFile = <S extends Schema.Codec<unknown, unknown>>(kind: YamlFile<S>, value: S["Type"]): Result.Result<string, Refused> =>
  Result.map(encodeWith(kind.schema, "file-schema")(value), printYaml)

export const checkYamlFile = <S extends Schema.Codec<unknown, unknown>>(kind: YamlFile<S>, value: S["Type"], today: Day): ReadonlyArray<Refused> =>
  refusals(kind.rules, value, today)

export * from "./accounts.ts"
export * from "./closed.ts"
export * from "./machine.ts"
export * from "./providers.ts"
