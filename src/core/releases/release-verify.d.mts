export type Thing = "data" | "access"

export interface Finding {
  readonly thing: Thing
  readonly file: string
  /** As the file has it, with the rest of what it says when that is on other lines. Empty: the whole file goes. */
  readonly line: string
}

/** What the owner signs, as JSON. */
export interface Approval {
  readonly project: string
  readonly release: string
  readonly environment: string
  readonly destructive: boolean
  readonly nonce: string
  readonly expires: string
}

/** One release that the workflow took, as the record of the provider keeps it. */
export interface Taken {
  readonly release: string
  readonly nonce: string
  readonly head: string
  readonly state: string
}

export const findings: (patch: string) => ReadonlyArray<Finding>
export const nothing: string
export const patchArguments: (from: string, to: string) => ReadonlyArray<string>
export const signedText: (approval: string, publicKey: string | undefined) => string | undefined
export const judge: (given: {
  /** `{ "signed": "<the JSON that was signed>", "signature": "<base64>" }`. */
  readonly approval: string
  readonly publicKey: string
  readonly project: string
  readonly environment: string
  readonly before: ReadonlyArray<Taken>
  readonly now: number
  /** What the head deletes or lets do since the last release. It is asked last. */
  readonly stopsAt: () => ReadonlyArray<Finding>
}) =>
  | { readonly refused: "forged" | "other-project" | "other-environment" | "used" | "expired" | "destructive"; readonly says: string; readonly did?: string; /** Its yes was real, and it ends here. */ readonly release?: string }
  | { readonly release: string; readonly nonce: string; readonly destructive: boolean }
