import { dutyKinds } from "../../core/schema/duties.ts"
import type { DutyKind, WaitsFor } from "../../core/schema/duties.ts"
import type { Stage } from "../../core/schema/stages.ts"

/** En qué va un cambio, para quien no sabe cómo trabaja el equipo. */
const stages: Readonly<Record<Stage, string>> = {
  writing: "Se está escribiendo",
  checking: "En pruebas automáticas",
  reviewing: "En revisión",
  approving: "Listo para entrar en la cola",
  queued: "Aprobado, espera su turno para entrar al producto",
  merged: "Ya está en el producto",
  abandoned: "Se dejó sin terminar"
}

/** Lo que hace esperar a una tarea del equipo. */
const waits: Readonly<Record<WaitsFor, string>> = {
  memory: "espera a que esta computadora tenga memoria libre",
  "check slot": "espera su turno para las pruebas",
  account: "espera cupo",
  owner: "espera por ti",
  check: "espera sus pruebas",
  reply: "espera una respuesta del equipo",
  cto: "espera a su responsable",
  limit: "espera por el límite que pusiste en el pedido"
}

const requests: Readonly<Record<string, string>> = {
  draft: "Pedido por confirmar",
  confirmed: "Pedido confirmado, el equipo todavía lo está repartiendo en partes",
  taken: "Pedido en curso",
  done: "El equipo dice que lo terminó y falta comprobarlo"
}

/** Por qué algo espera la ficha del producto. */
const sheets = {
  role: "el PM está escribiendo la ficha del producto",
  owner: "espera que cierres la ficha del producto"
} as const

const batches: Readonly<Record<string, string>> = {
  building: "Se están juntando",
  checking: "Se prueban juntos",
  publishing: "Están entrando al producto",
  "one by one": "Juntos fallaron, así que entran de a uno"
}

const sessions: Readonly<Record<string, string>> = {
  starting: "Está empezando",
  busy: "Está trabajando",
  "waiting inside a tool": "Espera un resultado para seguir",
  waiting: "Todavía no empezó"
}

const accounts: Readonly<Record<string, string>> = { spent: "Sin cupo", open: "Con cupo otra vez", unknown: "No se sabe si tiene cupo" }

/** Cuánto falta para que la fase de ahora se quede chica. */
const measures: Readonly<Record<string, string>> = {
  "nothing yet": "Todavía no llegó ningún valor",
  "not near": "Lejos del límite de esta fase",
  near: "Cerca del límite, hay que preparar la fase que sigue",
  full: "Llegó al límite de esta fase"
}

/** Sin hora: lo que solo se sabe por el día. */
const dayAndMonth = new Intl.DateTimeFormat("es", { day: "numeric", month: "long", timeZone: "UTC" })

/** Lo que falta en la lista se muestra como vino: lo escribió otra versión, y callarlo sería peor. */
const of = (list: Readonly<Record<string, string>>, name: string): string => list[name] ?? name

const ended = (text: string): string => (/[.!?…]$/.test(text) ? text : `${text}.`)

const board = {
  title: (project: string): string => `Tablero de ${project}`,
  /** Siempre con el día: la página puede quedar abierta con el equipo apagado. */
  written: (when: string): string => `Así estaba ${when}.`,
  readOnly: "Esta página solo muestra. Para responder o pedir algo, escribe en el chat.",

  sections: {
    waits: { title: "Espera por ti", none: "Nada espera por ti." },
    moves: { title: "En marcha", none: "Nada está en marcha." },
    stopped: { title: "Detenido o en espera", none: "Nada está detenido." },
    finished: { title: "Terminado en los últimos 7 días", none: "Nada se terminó en los últimos 7 días." },
    next: { title: "Lo que sigue", none: "No hay nada más anotado para esta etapa." },
    notices: { title: "Avisos que no has visto", none: "" }
  },
  groups: { requests: "Pedidos", changes: "Cambios", checks: "Pruebas", team: "Quién trabaja ahora", stage: "Tamaño del sistema" },
  others: (count: number): string => count === 1 ? "Y 1 más" : `Y ${count} más`,

  decision: "Una pregunta para ti",
  moreDecisions: (count: number): string =>
    count === 1 ? "Hay 1 pregunta más, que viene después de esta" : `Hay ${count} preguntas más, que vienen después de esta`,
  otherLimit: "Pedido con un límite nuevo por confirmar",
  untilConfirmed: "Nadie trabaja en él hasta que digas que sí.",
  untilOtherLimit: "Hasta entonces sigue como está.",
  request: (state: string): string => of(requests, state),
  sheet: "La ficha del producto",
  /** `role`: la escribe el PM. `owner`: espera que el dueño la cierre. */
  sheetTurn: (turn: "role" | "owner"): string => turn === "owner" ? "Lista para que la cierres o digas qué le falta" : "El PM la está escribiendo",
  untilClosed: "Lo que depende de ella no empieza hasta que la cierres.",
  /** Por qué espera lo que pasa por la ficha. */
  bySheet: (why: "role" | "owner"): string => sheets[why],
  byProduct: "pasa primero por el PM",
  /** La ficha, una pregunta o una prueba. */
  productAsked: "Lo que se le pidió al PM",
  stage: (state: string): string => of(stages, state),
  owes: (role: string): string => `le toca a: ${role}`,
  batch: "Lo aprobado que entra al producto",
  batchState: (state: string): string => of(batches, state),
  checks: (suite: string): string => suite === "full" ? "Corren las pruebas completas" : "Corren las pruebas rápidas",
  checksOfNone: "Pruebas del producto",
  session: (state: string): string => of(sessions, state),
  duty: (kind: string): string => Object.hasOwn(dutyKinds, kind) ? dutyKinds[kind as DutyKind].owner.es : kind,
  waits: (reason: WaitsFor): string => waits[reason],
  /** La cuenta tiene cupo, y ya trabajan en ella tantos como admite a la vez. */
  waitsTurn: "espera su turno",
  product: "Su producto todavía no arrancó",
  checksWait: "Pruebas que todavía no empezaron",
  credential: (name: string): string => `Clave ${name}`,
  releaseTo: (environment: string): string => `Salida a ${environment}`,
  release: (state: string): string => of({ pending: "espera tu respuesta", approved: "la aprobaste. Esta versión de mstack no la envía", running: "está saliendo", failed: "falló" }, state),
  credentialPassed: "pasó la fecha en que había que cambiarla",
  pushKey: "La clave con la que se sube el trabajo",
  pushKeyMissing: "este proyecto todavía no tiene una propia y usa tu git, que puede hacer más que subir: `mstack setup --install` la hace",
  /** Una razón que no es de la lista: la frase de quien dejó la pieza esperando. */
  waitsFor: (reason: string): string => `espera por: ${reason}`,
  account: (name: string): string => `cuenta ${name}`,
  accountState: (state: string): string => of(accounts, state),
  /** Debajo de «El equipo no responde». */
  nothingMoves: "Nada avanza mientras tanto.",
  noHour: "sin hora conocida para volver",
  leftUndone: (role: string | undefined): string =>
    role === undefined ? "se intentó varias veces y no salió" : `se intentó varias veces y no salió, ahora lo ve: ${role}`,
  named: (title: string): string => `«${title}»`,
  yourAnswer: (question: string): string => `Espera tu respuesta a «${question}»`,
  toApply: (question: string): string => `Ya respondiste «${question}», falta que el equipo lo aplique`,
  afterOthers: (names: ReadonlyArray<string>): string => `Va después de ${names.map((name) => `«${name}»`).join(", ")}`,
  afterYourYes: (request: string): string => `Espera que confirmes el pedido «${request}»`,
  ready: "Listo para empezar",
  milestone: "Etapa terminada",
  stageOfProduct: (stage: string): string => `Fase ${stage}`,
  measureOf: (trigger: string): string => `Medida «${trigger}»`,
  reached: (state: string): string => of(measures, state),
  lastValue: (value: string, when: string): string => `último valor ${value}, ${when.startsWith("el ") ? when : `hoy a ${when}`}`,

  /** `when` viene como «las 14:00» o «el 22 de diciembre a las 14:00». */
  since: (when: string): string => `desde ${when}`,
  until: (when: string): string => `hasta ${when}`,
  /** `day` viene como «2026-12-23». */
  day: (day: string): string => `el ${dayAndMonth.format(new Date(day))}`,
  on: (when: string): string => when.startsWith("el ") ? when : `hoy a ${when}`,
  /** Lo que se dice de una cosa, en una frase. */
  sentence: (parts: ReadonlyArray<string | undefined>): string => {
    const text = parts.filter((part) => part !== undefined && part !== "").join(", ")
    return text === "" ? "" : ended(`${text[0]!.toUpperCase()}${text.slice(1)}`)
  }
} as const

export default board

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly board: typeof board
  }
}
