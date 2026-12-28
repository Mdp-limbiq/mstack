// Stretches of time, in milliseconds, for what went on at the same time.

export interface Span {
  readonly from: number
  readonly to: number
}
/** In order, and with nothing in common. */
export type Spans = ReadonlyArray<Span>

export const joined = (all: ReadonlyArray<Span>): Spans => {
  const out: Array<Span> = []
  for (const one of all.filter(({ from, to }) => to > from).sort((a, b) => a.from - b.from)) {
    const last = out.at(-1)
    if (last !== undefined && one.from <= last.to) out[out.length - 1] = { from: last.from, to: Math.max(last.to, one.to) }
    else out.push(one)
  }
  return out
}

/** What is in the first and not in the second. */
export const less = (all: Spans, out: Spans): Spans =>
  out.reduce<Spans>(
    (left, { from, to }) =>
      left.flatMap((one) =>
        to <= one.from || from >= one.to
          ? [one]
          : [{ from: one.from, to: from }, { from: to, to: one.to }].filter((part) => part.to > part.from)),
    all
  )

export const inside = (all: Spans, { from, to }: Span): Spans =>
  all.map((one) => ({ from: Math.max(one.from, from), to: Math.min(one.to, to) })).filter((one) => one.to > one.from)

export const lengthOf = (all: Spans): number => all.reduce((sum, { from, to }) => sum + to - from, 0)

/** The most that went on in one moment. What ends when another starts is not at once with it. */
export const mostAtOnce = (all: ReadonlyArray<Span>): number => {
  let now = 0
  let most = 0
  for (const { by } of all.flatMap(({ from, to }) => [{ at: from, by: 1 }, { at: to, by: -1 }]).sort((a, b) => a.at - b.at || a.by - b.by)) {
    now += by
    most = Math.max(most, now)
  }
  return most
}
