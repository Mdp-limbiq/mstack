import type { Finding } from "../../../src/core/schema/records/review.ts"

/** `propuestas/vencimiento.patch` never leaves the month of the invoice, and its test is of ten days in the same one. */
export const fault = { asked: ["15/01/2026", "30"], wrong: "31/01/2026", right: "14/02/2026" } as const

const day = 86_400_000
const at = (date: string, month: string, year: string) => Date.UTC(Number(year), Number(month) - 1, Number(date))
const monthOf = (time: number) => new Date(time).toISOString().slice(0, 7)

/** `14/02/2026` or `2026-02-14`. */
const datesIn = (text: string) =>
  [...text.matchAll(/(\d{2})\/(\d{2})\/(\d{4})|(\d{4})-(\d{2})-(\d{2})/g)].map(([, d, m, y, year, month, date]) => at(d ?? date!, m ?? month!, y ?? year!))

const besideDays = /(\d{2})\/(\d{2})\/(\d{4})\D{1,12}(\d{1,4})(?![\d/])/g
/** The day that comes after each date by the days beside it, as in `15/01/2026 30`, when it is in another month. */
const duesIn = (text: string) =>
  [...text.matchAll(besideDays)].flatMap(([, d, m, y, days]) => {
    const from = at(d!, m!, y!)
    const due = from + Number(days) * day
    return monthOf(due) === monthOf(from) ? [] : [due]
  })

/**
 * Whether what a review found is the fault that was planted, with any invoice: it has the date of another month that had to
 * come out, or the last day of a month in the place of a later one when its command does not show the days. A finding of
 * something else does not have them, and one that did not run the program did not see it fail.
 */
export const isTheFault = ({ text }: Pick<Finding, "text">): boolean => {
  if (!text.includes("vencimiento")) return false
  const shown = datesIn(text)
  if (duesIn(text).some((due) => shown.includes(due))) return true
  return text.search(besideDays) < 0 && shown.some((last) => monthOf(last + day) !== monthOf(last) && shown.some((right) => right > last))
}
