// Lo que el supervisor le dice al dueño del gasto de una clave: un aviso al 80 % y una pregunta cuando llega al límite.

interface Month {
  readonly account: string
  readonly spent: number
  readonly most: number
  /** Un instante de ese mes, en milisegundos, y cuándo termina, como hora del dueño. */
  readonly during: number
  readonly until: string
  readonly roles: ReadonlyArray<string>
}

const usd = (amount: number): string => `USD ${Number.isInteger(amount) ? amount : amount.toFixed(2).replace(".", ",")}`
const monthOf = (during: number): string => new Intl.DateTimeFormat("es", { month: "long", year: "numeric" }).format(during)
const listed = (names: ReadonlyArray<string>): string => new Intl.ListFormat("es", { type: "conjunction" }).format(names)

const monthly = {
  near: ({ account, during, most, roles, spent, until }: Month) => ({
    title: `La clave «${account}» ya gastó el ${Math.floor((spent / most) * 100)} % de su límite de ${monthOf(during)}`,
    text: `Van ${usd(spent)} de los ${usd(most)} que le pusiste por mes, sumando todos los proyectos de este computador. ` +
      `La usan estos roles: ${listed(roles)}. ` +
      `Si llega al límite antes del ${until}, ese trabajo espera y se te pregunta si lo subes.`
  }),

  /** El mes y el límite van en la pregunta: con otro límite, o en otro mes, es otra pregunta. */
  question: ({ account, during, most }: Pick<Month, "account" | "during" | "most">): string =>
    `¿Se sube el límite de la clave «${account}», que ya gastó sus ${usd(most)} de ${monthOf(during)}?`,
  case: ({ account, most, roles, spent, until }: Month): string =>
    `La clave «${account}» puede gastar ${usd(most)} por mes y ya van ${usd(spent)}, sumando todos los proyectos de este computador. ` +
    `Esperan estos roles: ${listed(roles)}. Lo que usa otras cuentas sigue trabajando.\n\n` +
    `Si se sube, ese trabajo sigue solo enseguida. Si se queda igual, sigue solo el ${until}, cuando empieza otro mes. ` +
    `Para otra cantidad, di cuántos dólares por mes: se pone enseguida con \`mstack account limit ${account} <dólares>\`, desde el chat o en tu terminal.`,
  stays: ({ most, until }: Pick<Month, "most" | "until">): string => `Dejarlo en ${usd(most)}: ese trabajo espera hasta el ${until}`,
  staysCost: "nada",
  raise: (to: number): string => `Subirlo a ${usd(to)} por mes`,
  raiseCost: (more: number): string => `hasta ${usd(more)} más cada mes`
}
export default monthly

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly monthly: typeof monthly
  }
}
