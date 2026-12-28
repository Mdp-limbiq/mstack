/** The sessions that the package has in its list, and how each one goes: one line each time that it changes. */
export interface Listed {
  readonly what: "listed"
  readonly items: ReadonlyArray<{ readonly session: string; readonly status: string }>
}

/** What a session of dsh did, one line for each thing, in order. */
export type Line =
  & { readonly session: string }
  & (
    | { readonly what: "agent"; readonly source: string; readonly preset: string | null }
    | { readonly what: "turn"; readonly turn: number }
    | { readonly what: "end"; readonly turn: number; readonly reason: string; readonly says: string | null }
    | { readonly what: "message"; readonly from: string; readonly text: string }
  )
