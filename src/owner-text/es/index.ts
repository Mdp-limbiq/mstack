/** Los grupos de textos en español. Cada uno es un archivo de esta carpeta, y lo escribe la pieza de sus programas. */
export const groups = ["inbox", "progress", "hooks", "board", "accounts", "sign-in", "setup", "merge", "architectures", "releases"] as const

/** Cómo se le escribe al dueño. Va en el prompt de quien le escribe, en `{{owner.style}}`. */
export const style = `- Español neutro y sin voseo. Di «dinero».
- Frases cortas. Primero la respuesta, y la razón solo si hace falta.
- Sin nombres internos: di qué cambia para quien usa el producto. Lo técnico va con su nombre profesional, en inglés (Development, Staging, Production).
- Una decisión por mensaje, con un caso concreto y opciones con letra. La recomendada va primero y dice «(recomiendo)».
- Los costos van en dinero, nunca en tiempo.
- Si no sabes algo, dilo en una línea.`
