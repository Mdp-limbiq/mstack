// Lo que el supervisor le avisa al dueño. Nada de esto le pide algo que no tenga que hacer.

const what = {
  bus: "los mensajes entre los agentes",
  dsh: "el programa que hace trabajar a los agentes"
} as const

interface Tried {
  /** Como «director técnico». */
  readonly who: string
  readonly reminders: number
  readonly crashes: number
}

/** Los nombres de los roles vienen en singular. */
const usersOf = (roles: ReadonlyArray<string>) =>
  `la ${roles.length === 1 ? "usa" : "usan"} ${new Intl.ListFormat("es").format(roles.map((role) => `el ${role}`))}`

const supervisor = {
  /** Algo que no se queda prendido. Se prueba otra vez solo. */
  serviceDown: ({ service, failures, window, pause }: {
    readonly service: keyof typeof what
    readonly failures: number
    readonly window: number
    readonly pause: number
  }) => ({
    title: service === "bus" ? "Los agentes no pueden hablarse" : "El trabajo está detenido",
    text: `Se detuvo ${failures} veces en ${window} minutos ${what[service]}. Se prueba otra vez solo dentro de ${pause} minutos. ` +
      "No se perdió nada de lo que ya estaba hecho."
  }),

  /** Nadie arriba de él puede destrabarlo, y sin él no empieza nada. */
  generalCtoStuck: {
    title: "El director técnico no puede trabajar",
    text: "Falla cada vez que se le da algo para hacer, así que no empieza trabajo nuevo. Se prueba otra vez solo. " +
      "Se puede preguntar en el chat por qué falla."
  },

  /** Los registros la dan por abierta y el estado no la tiene. Solo se arregla desde el chat o desde la terminal del dueño. */
  changeLost: ({ change }: { readonly change: string }) => ({
    title: "Hay un cambio en el que nadie trabaja",
    text: `El estado del proyecto perdió el cambio \`${change}\`, así que nadie lo sigue. ` +
      "Para recuperarlo hay que pedir en el chat que se rehaga el estado: se detiene al equipo con `mstack supervise --stop`, " +
      "se ejecuta `mstack rebuild` y el equipo vuelve a empezar con `mstack supervise`. " +
      "Lo que ya se entregó no se pierde, y las revisiones de lo que está abierto se hacen de nuevo."
  }),

  /** El director técnico pidió un intento más de un cambio que ya llegó al límite de vueltas. */
  changeGoesRound: ({ change, rounds, title, to, why }: {
    readonly change: string
    readonly title: string | undefined
    readonly to: "writer" | "reviewer"
    readonly rounds: number
    readonly why: string
  }) => ({
    title: "Un cambio va y vuelve sin terminar",
    text: `El cambio ${title === undefined ? `\`${change}\`` : `«${title}» (\`${change}\`)`} ya volvió ${rounds} veces a quien lo ${to === "writer" ? "escribe" : "revisa"}, y el director técnico pidió un intento más. ` +
      `El motivo que dio: «${why}». El trabajo sigue solo. Si no conviene seguir, se puede pedir en el chat que se abandone o que se haga de otra manera.`
  }),

  /** Una tarea del equipo que nadie terminó. Se lee dentro de «El equipo no pudo terminar esto». */
  passedUp: {
    owed: ({ directed = 0, does, passed = false, title }: {
      readonly does: string
      readonly title: string | undefined
      /** Cuántas veces volvió con indicaciones, y si su última revisión había pasado. */
      readonly directed?: number
      readonly passed?: boolean
    }) =>
      `${does.slice(0, 1).toLowerCase()}${does.slice(1)}${title === undefined ? "" : ` («${title}»)`}` +
      (directed === 0 ? "" : `. Ya se dieron indicaciones ${directed === 1 ? "una vez" : `${directed} veces`}${passed ? ", y la última revisión había pasado" : ""}`),
    attempts: {
      undone: ({ reminders, who }: Tried) => [
        `el ${who} recibió el encargo y terminó su turno sin hacerlo`,
        ...Array.from({ length: reminders }, (_, at) => `recordatorio ${at + 1}: pasó lo mismo`)
      ],
      unanswered: ({ who }: Tried) => [`el ${who} no lo hizo, y todavía nadie dijo cómo seguir`],
      fell: ({ who, crashes }: Tried) => [`al volver a abrir la conversación del ${who}, ${what.dsh} se cerró ${crashes} veces, así que no se abre otra vez`],
      opening: ({ who, crashes }: Tried) => [`al abrir una conversación nueva del ${who}, ${what.dsh} se cerró ${crashes} veces seguidas`],
      stopped: ({ who }: Tried) => [`se detuvo desde este chat al ${who} mientras lo hacía`]
    }
  },

  /** Un programa del dueño tiene en su entorno una clave de producción. Se dice el nombre y nunca lo que vale. */
  startedWith: ({ program, variable }: { readonly program: string; readonly variable: string }) => ({
    title: `«${program}» tiene a la vista una clave de producción`,
    text: `El programa «${program}» se abrió en este computador con ${variable}, que es el nombre de una clave de producción. ` +
      "Cualquier otro programa de tu usuario puede leerla ahí, también un agente, así que hay que darla por filtrada. " +
      `Cierra ese programa, saca ${variable} de donde se carga (por ejemplo ~/.zshrc o el archivo con el que lo abres) y cambia la clave en la página del proveedor. ` +
      "Si no sabes cómo, pregunta en el chat y no pegues la clave ahí."
  }),

  /** La cuota es de todos los proyectos que usan la cuenta en este computador. */
  accountLow: ({ account, left, until, roles, others }: {
    readonly account: string
    readonly left: number
    readonly until: string | undefined
    readonly roles: ReadonlyArray<string>
    readonly others: ReadonlyArray<{ readonly project: string; readonly roles: ReadonlyArray<string> }>
  }) => ({
    title: `En la cuenta «${account}» queda ${left.toLocaleString("es", { maximumFractionDigits: 2 })} % de la cuota`,
    text: (until === undefined ? "" : `La cuota se renueva el ${until}. `) +
      `En este proyecto ${usersOf(roles)}.` +
      others.map(({ project, roles }) => ` En «${project}» ${usersOf(roles)}.`).join("")
  }),

  /** La cuenta de un proveedor se quedó sin cuota. `until` es una hora del dueño, o nada si nadie la dice. */
  accountSpent: ({ account, roles, until }: {
    readonly account: string
    readonly roles: ReadonlyArray<string>
    readonly until: string | undefined
  }) => ({
    title: `Se acabó por ahora la cuota de la cuenta «${account}»`,
    text: `${roles.length === 1 ? "Espera" : "Esperan"} ${roles.join(", ")}. ` +
      (until === undefined ? "El proveedor no dice cuándo vuelve, así que se prueba cada cierto tiempo. " : `Vuelve el ${until}. `) +
      "El trabajo sigue solo cuando vuelva. No hay que hacer nada, y mientras espera no gasta."
  })
}
export default supervisor

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly supervisor: typeof supervisor
  }
}
