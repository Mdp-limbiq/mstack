/** Los nombres de una lista, hasta tres, y cuántos más hay. */
const some = (names: ReadonlyArray<string>): string =>
  names.length === 0 ? "" : ` (${names.slice(0, 3).join(", ")}${names.length > 3 ? ` y ${names.length - 3} más` : ""})`

const joined = (names: ReadonlyArray<string>): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} y ${names.at(-1)}`

const months = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]

export interface ProgressNow {
  readonly moving: ReadonlyArray<string>
  readonly doneToday: number
  readonly waiting: ReadonlyArray<string>
  /** Los pedidos que esperan la ficha del producto. */
  readonly byProduct: ReadonlyArray<string>
  readonly stopped: ReadonlyArray<string>
  readonly quota: ReadonlyArray<{ readonly roles: ReadonlyArray<string>; readonly about: string | undefined; readonly until: string }>
  /** Los pedidos que se detuvieron por el límite que les puso el dueño. */
  readonly limits: ReadonlyArray<{ readonly request: string; readonly until: string }>
  /** Lo que se está publicando, y lo que se publicó en el último día. */
  readonly releases: ReadonlyArray<{ readonly environment: string; readonly says: string }>
  /** Tienen cupo, y su cuenta ya tiene a tantos trabajando como admite a la vez. */
  readonly turns: ReadonlyArray<{ readonly roles: ReadonlyArray<string>; readonly about: string | undefined }>
}

const whose = ({ about, roles }: { readonly roles: ReadonlyArray<string>; readonly about: string | undefined }): string =>
  `${joined(roles)}${about === undefined ? "" : ` de «${about}»`}`

const progress = {
  line: ({ byProduct, doneToday, limits, moving, quota, releases, stopped, turns, waiting }: ProgressNow): string =>
    [
      `En marcha: ${moving.length}${some(moving)}`,
      `Terminado hoy: ${doneToday}`,
      `Espera por ti: ${waiting.length}${some(waiting)}`,
      ...(releases.length === 0 ? [] : [`Salida: ${releases.map(({ environment, says }) => `a ${environment}, ${says}`).join("; ")}`]),
      ...(byProduct.length === 0 ? [] : [`${joined(byProduct)}: ${byProduct.length === 1 ? "pasa" : "pasan"} primero por el PM`]),
      ...(stopped.length === 0 ? [] : [`Detenido: ${stopped.join("; ")}`]),
      ...(quota.length === 0 ? [] : [
        `Esperan cupo: ${
          quota.map((one) => `${whose(one)}, ${one.until}`).join("; ")
        }`
      ]),
      ...(limits.length === 0 ? [] : [
        `Esperan por el límite que pusiste: ${limits.map(({ request, until }) => `«${request}», ${until}`).join("; ")}`
      ]),
      ...(turns.length === 0 ? [] : [`Esperan su turno en la cuenta: ${turns.map(whose).join("; ")}`])
    ].join(" · "),

  /** Lo que espera por el dueño cuando la ficha está lista para él. */
  sheet: "la ficha del producto",
  /** Una etapa que el PM ya probó, y que espera lo que diga el dueño. */
  trial: (title: string): string => `la prueba de «${title}»`,
  tried: (title: string): string => `probar «${title}»`,
  /** Un trabajo que no viene de ningún pedido: poner al día los documentos. */
  withNoItem: "documentos del proyecto",
  neverStarted: "el equipo todavía no ha arrancado",
  teamDown: (since: string): string => `el equipo no responde desde ${since}`,
  /** `day` falta cuando es hoy. */
  hour: (hour: string, day: string | undefined): string => {
    const at = `las ${hour}`.replace("las 01:", "la 01:")
    if (day === undefined) return at
    const [, month, date] = day.split("-").map(Number)
    return `el ${date} de ${months[month! - 1]} a ${at}`
  },
  until: (when: string): string => `hasta ${when}`,
  /** El proveedor no dijo la hora, y la que hay es la del plan. */
  planUntil: (when: string): string => `hasta ${when} según el plan`,
  untilWeek: "hasta que empiece otra vez la semana del plan",
  untilRead: "hasta que se pueda leer cuánto se usó del plan",
  noHour: (next: string | undefined): string =>
    next === undefined ? "sin hora conocida" : `sin hora conocida, se vuelve a probar ${next.startsWith("el ") ? next : `a ${next}`}`,
  roles: {
    controller: "este chat",
    "general-cto": "director técnico",
    "line-cto": "responsable de área",
    "infrastructure-cto": "CTO de infraestructura",
    writer: "escritor",
    reviewer: "revisor",
    researcher: "investigador",
    architect: "arquitecto",
    documenter: "documentador",
    operator: "operador",
    product: "PM"
  }
} as const

export default progress

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly progress: typeof progress
  }
}
