/** Lo que se pregunta al dueño antes de usar un proveedor. Uno que no está aquí se pregunta con su propio nombre. */
const consents: Readonly<Record<string, string>> = {
  "keep-paid-credits-off": "En la página del proveedor, los créditos que se pagan aparte tienen que estar apagados, y quedarse así. ¿Están apagados?",
  "monthly-cap": "La clave tiene que tener un límite de gasto puesto en la página del proveedor, además del de mstack. ¿Lo tiene?"
}

/**
 * Lo que dicen los lectores de `src/dsh/accounts/left/` cuando no pueden leer, en palabras del dueño. Lo que no está aquí
 * no se le muestra en inglés: se le dice dónde está.
 */
const notRead: ReadonlyArray<readonly [RegExp, string]> = [
  [/signed in to an account that is not/, "el programa que lo lee tiene abierta otra cuenta."],
  [/not signed in to a plan|does not say who signed in/, "el programa que lo lee no tiene abierta la cuenta del plan."],
  [/has no `quota_from`/, "falta decir en qué carpeta está el programa que lo lee."],
  [/did not answer|ended before it answered|answered with an error/, "el programa que lo lee no respondió."],
  [/is not the one of the version/, "el programa que lo lee cambió, y mstack no entiende lo que responde."],
  [/gave no window|gives no week/, "el programa que lo lee respondió sin decir cuánto se usó."],
  [/^codex: |not found|ENOENT/, "el programa que lo lee no está en este computador."]
]
const whyNotRead = (error: string): string => notRead.find(([says]) => says.test(error))?.[1] ?? "el detalle está en `mstack account status`."

const accounts = {
  consent: (id: string): string => consents[id] ?? `Este proveedor pide que aceptes «${id}». ¿Lo aceptas?`,
  yesOrNo: (question: string): string => `${question} (sí/no) `,
  isYes: (answer: string): boolean => /^(s|sí|si)$/i.test(answer.trim()),
  /** El tope que el proveedor pone a mstack en su propia página. */
  cap: "En la página del proveedor, el límite de uso de mstack tiene que estar en 100 %. Con menos, el equipo se detiene antes de que se acabe el plan.",
  signIn: "Se abre la página del proveedor en tu navegador. Entra con la cuenta que quieres usar. Si no se abre, copia esta dirección:",
  signedIn: "Listo, la sesión quedó guardada en este computador.",
  mail: "El proveedor no dijo de quién es la cuenta. ¿Con qué correo entraste? Solo se guarda recortado: ",
  quotaFrom: (needs: string): string => `Para ver cuánto queda del plan hace falta: ${needs}. ¿En qué carpeta está? Déjalo vacío si no lo tienes: `,
  keyName: (name: string): string => `¿Con qué nombre se guarda la clave? Con el de una que ya tienes, la nueva toma su lugar. Déjalo vacío para «${name}»: `,
  key: "Pega la clave. No se ve mientras la escribes: ",
  /** Un pedido con un límite por parte del plan, cuando nadie sabe cuánto se usó. `why` es lo que dijo quien lo lee. */
  limitNotRead: ({ account, request, why }: { readonly account: string; readonly request: string; readonly why: string | undefined }) => ({
    title: `«${request}» espera porque no se puede leer cuánto se usó del plan`,
    text: `Ese pedido tiene el límite que le pusiste, y hace más de una hora que no se puede leer lo que se usó de la cuenta «${account}». ` +
      "Se prueba otra vez cada diez minutos y el pedido sigue solo cuando se pueda. Los demás pedidos siguen igual." +
      (why === undefined ? "" : ` Por qué: ${whyNotRead(why)}`)
  })
}

export default accounts

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly accounts: typeof accounts
  }
}
