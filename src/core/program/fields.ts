import { Schema } from "effect"
import type { Schema as S } from "effect"

// What a form of a program takes. Each field says where the command line finds it; a tool takes the same fields as JSON.

/** A schema with no services, which is all that an input can need. */
export type Plain = S.Codec<any, any, never, never>

/** How the command line reads the field. A tool always gives it as the schema says. */
export type Shape =
  | "text"
  | "number"
  | "flag"
  /** Given more than once, or once with commas. */
  | "list"
  /** The whole of standard input, byte for byte. */
  | "prose"
  /** The keys of the YAML at the start of a page, between two lines of `---`. The rest of the page is the prose. */
  | "header"
  /** One key of the YAML on standard input. */
  | "key"
  /** Standard input as NDJSON: one element for each line. */
  | "ndjson"

export interface About {
  /** What stands for the value in `--help`: `<time>`. */
  readonly value?: string
  /** In a session, the host fills it in: the role neither sees it nor can change it. */
  readonly filled?: boolean
  /** Only from a shell: the tool does not have it. */
  readonly shellOnly?: boolean
}

export interface Field<P extends Plain = Plain, Required extends boolean = boolean> extends About {
  readonly from: "argument" | "option" | "input"
  readonly shape: Shape
  readonly schema: P
  readonly required: Required
  readonly doc: string
  /** An argument that takes all the ones that are left. */
  readonly rest?: boolean
}

export type Fields = Readonly<Record<string, Field>>

type RequiredKeys<F extends Fields> = {
  [K in keyof F]: F[K] extends Field<any, true> ? K : never
}[keyof F]

/** What `run` gets. */
export type InputOf<F extends Fields> =
  & { readonly [K in RequiredKeys<F>]: F[K]["schema"]["Type"] }
  & { readonly [K in Exclude<keyof F, RequiredKeys<F>>]?: F[K]["schema"]["Type"] }

export type EncodedInputOf<F extends Fields> =
  & { readonly [K in RequiredKeys<F>]: F[K]["schema"]["Encoded"] }
  & { readonly [K in Exclude<keyof F, RequiredKeys<F>>]?: F[K]["schema"]["Encoded"] }

const field = <P extends Plain, const R extends boolean>(
  from: Field["from"],
  shape: Shape,
  schema: P,
  required: R,
  doc: string,
  about: About & { readonly rest?: boolean } = {}
): Field<P, R> => ({ from, shape, schema, required, doc, ...about })

const strings = Schema.Array(Schema.String)
const text = Schema.String

/** A name or a choice, by its place. */
export const argument = {
  required: <P extends Plain>(schema: P, doc: string, about?: About) =>
    field("argument", "text", schema, true, doc, about),
  optional: <P extends Plain>(schema: P, doc: string, about?: About) =>
    field("argument", "text", schema, false, doc, about)
}

/** `--name <value>`. The key `after_two` is the option `--after-two`. */
export const option = {
  text: <P extends Plain>(schema: P, doc: string, about?: About) => field("option", "text", schema, false, doc, about),
  required: <P extends Plain>(schema: P, doc: string, about?: About) =>
    field("option", "text", schema, true, doc, about),
  number: <P extends Plain>(schema: P, doc: string, about?: About) =>
    field("option", "number", schema, false, doc, about),
  requiredNumber: <P extends Plain>(schema: P, doc: string, about?: About) =>
    field("option", "number", schema, true, doc, about),
  list: (doc: string, about?: About) => field("option", "list", strings, false, doc, about),
  flag: (doc: string, about?: About) => field("option", "flag", Schema.Boolean, false, doc, about)
}

/** What comes on standard input. All the fields of one form use one way: prose with its header, keys, or NDJSON. */
export const input = {
  prose: (doc: string, about?: About) => field("input", "prose", text, true, doc, about),
  optionalProse: (doc: string, about?: About) => field("input", "prose", text, false, doc, about),
  header: <P extends Plain>(schema: P, doc: string, about?: About) =>
    field("input", "header", schema, false, doc, about),
  key: <P extends Plain>(schema: P, doc: string, about?: About) => field("input", "key", schema, true, doc, about),
  optionalKey: <P extends Plain>(schema: P, doc: string, about?: About) =>
    field("input", "key", schema, false, doc, about),
  ndjson: <P extends Plain>(schema: P, doc: string, about?: About) =>
    field("input", "ndjson", schema, true, doc, about)
}

export const optionName = (key: string): string => key.replaceAll("_", "-")

/** The fields that exist today. */
export const now = (fields: Fields): ReadonlyArray<readonly [string, Field]> =>
  Object.entries(fields)

/** The fields as one schema. An unknown key is refused by whoever decodes: see `strict`. */
export const schemaOf = <F extends Fields>(
  fields: F,
  keep: (field: Field) => boolean = () => true
): S.Codec<InputOf<F>, EncodedInputOf<F>, never, never> =>
  Schema.Struct(Object.fromEntries(
    now(fields).filter(([, one]) => keep(one)).map(([key, one]) => {
      const described = one.schema.pipe(Schema.annotate({ description: one.doc })) as Plain
      return [key, one.required ? described : Schema.optionalKey(described)]
    })
  )) as unknown as S.Codec<InputOf<F>, EncodedInputOf<F>, never, never>

export const strict = { onExcessProperty: "error", errors: "all" } as const
