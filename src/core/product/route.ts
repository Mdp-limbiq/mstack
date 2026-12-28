import type { ProductAsk } from "../schema/records/product-ask.ts"

// Which sheet a request is in. It is computed each time from what the records say, and written nowhere.

/** What the records say of an ask, now or at another moment. */
export interface AskSaid {
  readonly id: string
  readonly value: { readonly header: Pick<ProductAsk, "for" | "state" | "requests" | "closed"> }
}

/** The sheet that is being talked over. There is never more than one. */
export const openSheet = <A extends AskSaid>(asks: ReadonlyArray<A>): A | undefined =>
  asks.find(({ value: { header } }) => header.for === "sheet" && (header.state === "asked" || header.state === "answered"))

const isFor = (request: string) => ({ value: { header } }: AskSaid) => header.for === "sheet" && header.requests.some((one) => one === request)

/** The one that has this request in it. */
export const openSheetOf = <A extends AskSaid>(request: string, asks: ReadonlyArray<A>): A | undefined => {
  const ask = openSheet(asks)
  return ask !== undefined && isFor(request)(ask) ? ask : undefined
}

/** The last one that the owner closed for a request. */
export const closedFor = <A extends AskSaid>(request: string, asks: ReadonlyArray<A>): A | undefined =>
  asks.filter((ask) => isFor(request)(ask) && ask.value.header.closed !== null)
    .toSorted((a, b) => (a.value.header.closed!.at < b.value.header.closed!.at ? -1 : 1)).at(-1)
