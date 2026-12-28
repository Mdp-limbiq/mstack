const signIn = {
  /** Una sola línea: qué pasó, qué está detenido y qué hay que hacer. Es el título del aviso, y el aviso entero. */
  over: ({ command, who }: {
    /** El correo recortado, o el nombre de la cuenta si no se sabe. */
    readonly who: string
    readonly command: string
  }): string =>
    `Hay que entrar de nuevo a la cuenta ${who}: su sesión terminó y el trabajo que la usa está detenido. En una terminal de este computador escribe \`${command}\` y entra con esa misma cuenta; después el trabajo sigue solo.`
}

export default signIn

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly "sign-in": typeof signIn
  }
}
