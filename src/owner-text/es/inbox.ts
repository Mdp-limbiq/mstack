export interface OptionShown {
  readonly key: string
  readonly text: string
  readonly cost: string | undefined
  readonly recommended: boolean
  /** La ruta de la imagen, cuando se decide mirando. */
  readonly picture?: string | undefined
  /** Lo que un programa hará si se elige. Va escrito, porque las palabras de la opción podrían decir otra cosa. */
  readonly sets?: { readonly retire: true } | { readonly level: string } | { readonly account: string; readonly monthly_usd: number } | undefined
}

const toLook = ({ picture }: OptionShown): string => (picture === undefined ? "" : ` Imagen: \`${picture}\`.`)

const willSet = ({ sets }: OptionShown): string =>
  sets === undefined
    ? ""
    : "retire" in sets
    ? " Termina el proyecto, sin borrar nada."
    : "level" in sets
    ? ` Deja el proyecto en el nivel \`${sets.level}\`.`
    : ` Deja el límite de la cuenta \`${sets.account}\` en ${sets.monthly_usd} dólares por mes.`

/** Como se escribe una hora en una frase: «22:00» se lee igual, y «08:00» pierde el cero. */
const hour = (text: string): string => `${text.startsWith("01:") ? "la" : "las"} ${text.replace(/^0(?=\d)/, "")}`

const lines = (all: ReadonlyArray<string>): string => all.map((one) => `- ${one}`).join("\n")
const parts = (...all: ReadonlyArray<string | undefined>): string =>
  all.map((one) => one?.trim() ?? "").filter((one) => one !== "").join("\n\n")
const ended = (text: string): string => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`)

const notices = {
  milestone: "Etapa terminada",
  stopped: "Trabajo detenido",
  spending: "Gasto",
  notice: "Aviso"
} as const

/** Lo que hacía cada comando que se guarda cuando no hay conexión. */
const kept: Readonly<Record<string, string>> = {
  answer: "una respuesta tuya",
  product: "algo que dijiste de la ficha del producto",
  request: "un paso de un pedido",
  send: "un mensaje al equipo",
  pending: "un pendiente del equipo",
  inbox: "la marca de algo que ya viste"
}

/** Por qué dijo que no, según la regla. Las que faltan aquí no se esperan de algo que se guardó. */
const reasons: Readonly<Record<string, string>> = {
  "already-answered": "esa pregunta ya tenía respuesta.",
  "already-taken": "ese pedido ya había avanzado, y eso no se le puede cambiar.",
  "empty-text": "el mensaje estaba vacío.",
  "empty-words": "no traía tus palabras.",
  "message-too-long": "el mensaje era demasiado largo.",
  "never-shown": "cambió después de que lo viste, o no consta que lo hayas visto como está ahora.",
  "no-key": "el texto traía una clave, y las claves no se guardan.",
  "no-such-address": "el mensaje era para alguien que ya no está en el equipo.",
  "no-such-ask": "no hay una ficha con ese nombre.",
  "no-such-decision": "esa pregunta ya no existe, o se retiró.",
  "no-such-message": "el mensaje que se respondía ya no espera respuesta.",
  "no-such-pending": "ese pendiente no existe.",
  "not-your-pending": "a este chat no le corresponde cerrar ese pendiente.",
  "one-line": "la explicación debe caber en una línea.",
  "fact-holds": "el hecho que dejó ese pendiente sigue vigente.",
  "pending-closed": "ese pendiente ya terminó.",
  "no-such-option": "esa pregunta ya no tiene la opción que se eligió.",
  "no-such-request": "ese pedido no existe.",
  "not-done": "ese pedido todavía no está terminado.",
  "not-for-this-project": "este proyecto no tiene ficha del producto.",
  "not-registered": "el chat que lo mandó no es el que atiende este proyecto.",
  "not-your-address": "el mensaje era para alguien a quien este chat no le escribe.",
  "not-yours": "el chat que lo mandó no es el que atiende este proyecto.",
  "other-rev": "el equipo estaba cambiando lo mismo en ese momento.",
  "request-limit": "el límite del pedido no se entendió.",
  "request-text": "no decía qué se pide.",
  "same-request-id": "llegó con el mismo número que otro comando que decía otra cosa.",
  "sheet-closed": "esa ficha ya está cerrada. Lo que quieras cambiar ahora es un pedido nuevo.",
  "text-changed": "el texto cambió después de que lo viste."
}

const given = (label: string, text = ""): string => (text.trim() === "" ? "" : ` ${label}${ended(text)}`)
const inbox = {
  /** Va delante cuando un chat lleva varios proyectos. */
  ofProject: (project: string, text: string): string => parts(`Proyecto: ${project}`, text),

  /** La recomendada va primero, y cada una con su costo en dinero, si lo dice. */
  decision: ({ body, options, question }: {
    readonly question: string
    readonly body: string
    readonly options: ReadonlyArray<OptionShown>
  }): string =>
    parts(
      question,
      body,
      [...options].sort((a, b) => Number(b.recommended) - Number(a.recommended))
        .map((one) => `${one.key}. ${one.recommended ? "(recomiendo) " : ""}${ended(one.text)}${given("Costo: ", one.cost)}${toLook(one)}${willSet(one)}`)
        .join("\n")
    ),

  /** Lo que el PM probó de una etapa. Se queda hasta que el dueño responde. */
  trial: ({ says, title }: { readonly title: string; readonly says: string }): string =>
    parts(`El PM probó la etapa «${title}». Pruébala y di qué te pareció, o di que con la prueba del PM alcanza.`, says),

  /** Lo que nadie del equipo pudo terminar, y espera que se diga cómo seguir. */
  passedUp: ({ attempts, by, owed }: {
    readonly owed: string
    readonly by: string
    readonly attempts: ReadonlyArray<string>
  }): string =>
    parts(
      `El equipo no pudo terminar esto: ${ended(owed)}`,
      `Lo tenía el ${by}. Está detenido hasta que se le diga qué hacer distinto.`,
      attempts.length === 0 ? undefined : `Lo que se intentó:\n\n${lines(attempts)}`
    ),
  reply: ({ asked, text }: { readonly asked: string | undefined; readonly text: string }): string =>
    parts(asked === undefined ? undefined : `Se le preguntó al equipo:\n\n${asked}`, `El equipo respondió:\n\n${text}`),
  question: ({ text }: { readonly text: string }): string => parts("El equipo pregunta:", text),
  /** Se guardó sin conexión, y el servidor dijo que no cuando llegó. */
  refused: ({ about, host, option, program, rule, said, words }: {
    readonly host: string
    readonly program: string
    /** El nombre del registro, con su fecha. */
    readonly about: string | undefined
    readonly option: string | undefined
    readonly rule: string | undefined
    /** Lo que imprimió el servidor, en inglés. */
    readonly said: string
    readonly words: string | undefined
  }): string =>
    parts(
      `El servidor ${host} no aceptó ${kept[program] ?? `el comando \`${program}\``}, que se había guardado mientras no había conexión. No quedó registrado.`,
      about === undefined ? undefined : `Era sobre «${about.slice(11).replaceAll("-", " ")}» (${about})${option === undefined ? "" : option === "other" ? ", con ninguna de las opciones" : `, con la opción ${option}`}.`,
      words === undefined ? undefined : `Decía:\n\n${words}`,
      `Por qué: ${reasons[rule ?? ""] ?? `no hay una explicación en español. Lo que dijo el servidor, en inglés:\n\n${said}`}`
    ),

  requestDone: ({ asked, evidence, title }: {
    readonly title: string
    readonly asked: string
    readonly evidence: ReadonlyArray<string>
  }): string =>
    parts(
      `El equipo dice que terminó «${title}». Falta comprobarlo.`,
      `Lo que se pidió:\n\n${asked}`,
      evidence.length === 0 ? undefined : `Lo que se probó y lo que mostró:\n\n${lines(evidence)}`
    ),

  notice: ({ body, evidence, kind, title }: {
    readonly kind: keyof typeof notices
    readonly title: string
    readonly body: string
    readonly evidence: ReadonlyArray<string>
  }): string =>
    parts(`${notices[kind]}: ${title}`, body, evidence.length === 0 ? undefined : `Lo que lo muestra:\n\n${lines(evidence)}`),

  /** `product`: lo que dijo el dueño cuando pidió que pase por el PM. */
  requestDraft: ({ limit, product, text }: { readonly text: string; readonly limit: string | undefined; readonly product: string | undefined }): string =>
    parts(
      "Este pedido espera tu confirmación. Nadie trabaja en él hasta que digas que sí.",
      text,
      limit === undefined ? undefined : `Límite: ${limit}`,
      product === undefined ? undefined : `Pasa por el PM, porque lo pediste: «${product}»`
    ),

  limitDraft: ({ before, limit, title }: {
    readonly title: string
    readonly before: string | undefined
    readonly limit: string
  }): string =>
    parts(
      `El pedido «${title}» tiene un límite nuevo que espera tu confirmación.`,
      `Límite nuevo: ${limit}`,
      before === undefined ? "Hoy no tiene límite." : `Hasta entonces sigue el de ahora: ${before}`
    ),

  /** Lo que el límite hace, dicho en horas o en parte del plan. */
  limit: ({ notBetween, untilUsedPercent }: {
    readonly notBetween: readonly [string, string] | null
    readonly untilUsedPercent: number | null
  }): string =>
    ended([
      ...(notBetween === null ? [] : [`no trabaja entre ${hour(notBetween[0])} y ${hour(notBetween[1])}`]),
      ...(untilUsedPercent === null ? [] : [`se detiene cuando se haya usado el ${untilUsedPercent} % de la semana del plan, y sigue cuando la semana empiece de nuevo`])
    ].join("; "))
} as const

export default inbox

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly inbox: typeof inbox
  }
}
