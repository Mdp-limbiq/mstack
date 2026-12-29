/** Lo que `mstack setup` dice de cada cosa: qué hay, qué falta y con qué se arregla. */

interface Archivo {
  readonly path: string
  readonly content: string
}

const conArchivos = (dice: string, files: ReadonlyArray<Archivo>): string =>
  `${dice}${files.map(({ content, path }) => `\n--- ${path}\n${content.trimEnd()}`).join("\n")}`

const app = { claude: "Claude Code", codex: "Codex" } as const
type App = keyof typeof app

const setup = {
  what: {
    node: "Node",
    git: "git",
    mstack: "el comando mstack",
    keys: "las carpetas de las claves",
    disk: "el disco",
    isolation: "el aislamiento",
    machine: "machine.yaml",
    tools: "las versiones de las herramientas",
    project: "el proyecto",
    hooks: (tool: App): string => `los hooks de ${app[tool]}`,
    service: (project: string | null): string => project === null ? "el servicio de avisos" : `el servicio de ${project}`,
    push: (project: string): string => `la clave con la que se sube ${project}`,
    environment: "una clave de producción a la vista",
    copies: "las copias de los datos",
    release: "la versión",
    receipt: "lo que anotó la instalación"
  },

  node: {
    there: (version: string): string => `Node ${version}: sirve.`,
    missing: (version: string): string => `Node ${version} no sirve: hace falta la 24.22.3 o una posterior de la 24, o desde la 26.13.1.`,
    fix: "Instala Node 26.13.1 o posterior, desde https://nodejs.org o con lo que uses para manejar sus versiones"
  },
  git: {
    there: (version: string): string => `git ${version}: sirve.`,
    old: (version: string): string => `git ${version} es muy viejo: hace falta 2.38 o posterior.`,
    missing: "No hay git, o no responde.",
    fix: { macos: "xcode-select --install", linux: "Instala el paquete `git` de tu sistema: `sudo apt-get install git`, o como se instale en él" }
  },
  mstack: {
    there: (version: string): string => `El comando mstack abre esta versión, la ${version}.`,
    other: (path: string): string => `El comando mstack abre otra instalación, ${path}, y los hooks del chat usarían esa.`,
    missing: "No hay un comando mstack en el PATH, y los hooks del chat lo llaman por su nombre.",
    npx: (version: string): string => `Los servicios no pueden usar la copia temporal de npx. Instala el paquete con \`npm install -g mstack-${version}.tgz\` y luego ejecuta \`mstack setup --install\`.`,
    install: (version: string): string => `npm install -g mstack-${version}.tgz, desde la carpeta donde está ese archivo`,
    upgrade: "mstack setup --upgrade, con la versión nueva"
  },
  keys: {
    there: "Las carpetas de las claves están, y solo tú puedes abrirlas.",
    missing: (paths: ReadonlyArray<string>): string => `Faltan, o las puede abrir otra persona de este computador: ${paths.join(", ")}.`,
    written: (paths: ReadonlyArray<string>): string => `Quedaron solo para ti: ${paths.join(", ")}.`
  },
  disk: {
    there: (path: string): string => `${path} está en un disco de este computador.`,
    missing: (path: string): string => `${path} está en una carpeta de red, o en una que se sincroniza con la nube. Ahí los datos de mstack se pueden dañar.`,
    fix: "Mueve esa carpeta a un disco de este computador"
  },
  isolation: {
    there: "Un rol no puede leer tus claves ni escribir fuera de su carpeta. Se probó ahora con una clave inventada.",
    onlyReader: "Un rol que solo lee no puede leer tus claves ni escribir. Se probó ahora con una clave inventada. La regla de un rol que escribe no se probó.",
    open: (ways: ReadonlyArray<string>): string => `El aislamiento no sirve en este computador. En la prueba quedó abierto: ${ways.join(", ")}.`,
    broken: (why: string): string => `El aislamiento no arranca en este computador: ${why}.`,
    fix: {
      macos: "No trabajes con mstack en este computador hasta que esto se arregle. Actualiza macOS y repite `mstack setup`",
      linux: "No trabajes con mstack en este computador hasta que esto se arregle. Actualiza el sistema y su paquete `bubblewrap`, y repite `mstack setup`"
    }
  },
  machine: {
    of: {
      macos: {
        awake: "El Mac queda despierto mientras haya trabajo que avance solo y esté enchufado. Se apaga con `keep_awake: false` en ~/.mstack/machine.yaml.",
        asleep: "El Mac se puede dormir aunque haya trabajo: así lo dice `keep_awake: false` en ~/.mstack/machine.yaml."
      },
      linux: {
        awake: "Un servidor no se duerme. Si es un computador personal, queda despierto mientras haya trabajo que avance solo y esté enchufado. Se apaga con `keep_awake: false` en ~/.mstack/machine.yaml.",
        asleep: "Si es un computador personal, se puede dormir aunque haya trabajo: así lo dice `keep_awake: false` en ~/.mstack/machine.yaml."
      }
    },
    wrong: (why: string): string => `~/.mstack/machine.yaml no se entiende, y se usa lo de siempre: ${why}.`,
    fix: "Corrige ese archivo o bórralo"
  },
  tools: {
    there: "Las versiones de las herramientas están anotadas, y son las de ahora.",
    missing: "Las versiones de las herramientas no están anotadas. Sin eso, un resultado de los chequeos no se puede volver a usar.",
    changed: (names: ReadonlyArray<string>): string => `Cambiaron desde que se anotaron: ${names.join(", ")}. Los chequeos anteriores ya no dicen nada de estas versiones.`,
    written: (versions: Readonly<Record<string, string>>): string => `Quedaron anotadas las versiones: ${Object.keys(versions).join(", ")}.`
  },
  project: {
    none: "Aquí no hay un proyecto, así que esto es solo del computador.",
    unknownKey: (name: string, key: string): string => `En ${name}, mstack no reconoce \`${key}\` en mstack.yaml y lo ignora.`,
    retired: (name: string, file: string, key: string): string => `En ${name}, mstack ya no lee \`${key}\` en ${file}. Puedes quitar esa opción.`,
    unknown: (path: string): string => `${path} no está en ~/.mstack/projects.yaml, así que no tiene servicio.`,
    unknownFix: "mstack init",
    elsewhere: (name: string, host: string): string => `${name} trabaja en ${host}. Su servicio se instala allá.`,
    elsewhereFix: (path: string, host: string): string => `ssh -t ${host} mstack setup --install --project ${JSON.stringify(path)}`
  },
  service: {
    there: "Está instalado y funciona.",
    asked: (wanted: "pause" | "stop"): string => wanted === "pause" ? "Está instalado, y el proyecto está en pausa." : "Está instalado, y alguien detuvo el proyecto.",
    stoppedFix: (path: string): string => `mstack supervise --project ${JSON.stringify(path)}, o mstack setup --install`,
    down: (log: string): string => `Está instalado y no funciona. Lo último que dijo está en ${log}.`,
    unknown: (why: string): string => `No se pudo saber si está instalado: ${why}.`,
    unknownFix: "Corrige eso y repite `mstack setup`",
    missing: (file: Archivo): string => conArchivos("No está instalado: nadie trabaja si no lo llamas, ni después de reiniciar. `--install` escribiría esto y lo arrancaría:", [file]),
    changed: (file: Archivo): string => conArchivos("Está instalado de otra manera. `--install` lo dejaría así y lo arrancaría de nuevo:", [file]),
    written: (path: string, system: "macos" | "linux"): string =>
      `Quedó instalado y funciona. Vuelve solo cuando ${system === "macos" ? "inicias sesión en el Mac" : "el computador arranca, sin que nadie inicie sesión"}. Su archivo es ${path}.`,
    paused: (path: string): string => `Quedó instalado, y el proyecto sigue en pausa. Su archivo es ${path}.`,
    silent: (log: string): string => `Quedó instalado, pero en dos minutos no dio señales. Lo que dijo está en ${log}.`,
    removed: "Terminó lo que hacía y se quitó. Los datos del proyecto siguen en su carpeta.",
    left: (path: string): string => `Se quitó: ${path} ya no existe, y este computador no conoce ese proyecto.`,
    absent: (path: string): string => `${path} no está, o no tiene datos de mstack. Su servicio quedó instalado, pero nadie trabaja ahí.`,
    absentFix: (name: string): string => `mstack setup --remove --project ${name}, si borraste esa carpeta. Si está en un disco que no está conectado, conéctalo`
  },
  push: {
    own: (address: string): string => `mstack sube el trabajo a ${address} con una clave que es solo de este proyecto y que ningún agente puede leer.`,
    user: (why: "no key" | "not tried" | "not ssh"): string =>
      `mstack sube el trabajo con tu propio git, que puede hacer más que subir: por ejemplo cambiar las reglas de las ramas o los secretos del repositorio. ${
        {
          "no key": "Este proyecto todavía no tiene una clave propia.",
          "not tried": "La clave de este proyecto está hecha, pero el sitio del repositorio todavía no la aceptó con la dirección de ahora.",
          "not ssh": "La dirección del repositorio no sirve para SSH, que es como se usa la clave propia."
        }[why]
      }`,
    /** El remoto es del dueño: mstack no lo cambia ni lo da como un paso a correr. */
    notSshFix: (remote: string): string =>
      `Es tu decisión, y no hace falta para seguir: si quieres la clave propia, cambia tú la dirección de ${remote} por la de SSH del repositorio, y después repite mstack setup --install. Si no, se sigue subiendo con tu git`,
    /** Lo que el dueño hace una vez en la página del repositorio. La mitad pública no es un secreto. */
    step: ({ address, publicKey, says }: { readonly address: string; readonly publicKey: string; readonly says: string }): string =>
      `Falta un paso tuyo, una sola vez. En la página de ${address}, busca las claves de despliegue («deploy keys»), agrega esta y permite que escriba. ` +
      "Agrégala solo en ese repositorio y no en tu cuenta: así puede subir ramas y nada más. No es secreta, es la mitad pública:\n" +
      `${publicKey}\nMientras tanto se sigue subiendo con tu git. El sitio respondió: ${says}`,
    stepFix: "Cuando la hayas agregado, repite mstack setup --install",
    unknownHost: ({ address, fingerprint, host, publicKey }: { readonly address: string; readonly fingerprint: string; readonly host: string; readonly publicKey: string }): string =>
      `Este computador todavía no conoce a ${host}, el sitio de ${address}. Su huella es ${fingerprint}. ` +
      "Compárala con la que ese sitio publica en su página: si es la misma, di que sí con la orden de abajo. Si no es la misma, no sigas. " +
      `Hará falta también que agregues esta clave pública en las claves de despliegue del repositorio, con permiso de escritura:\n${publicKey}`,
    changedHost: (host: string): string => `${host} muestra una huella distinta de la que este computador conocía. Puede ser que la cambió, o que alguien se puso en el medio. No se probó nada más.`,
    changedHostFix: "Mira en la página de ese sitio si cambió su clave. Si es así, borra su línea de ~/.ssh/known_hosts o de ~/.mstack/known_hosts y repite mstack setup --install",
    failed: ({ address, says }: { readonly address: string; readonly says: string }): string =>
      `No se pudo entrar a ${address} con la clave de este proyecto, y se sigue subiendo con tu git. Respondió: ${says}`,
    failedFix: "Es tu decisión: si el sitio recibe SSH en otra dirección, cambia tú la del remoto y repite mstack setup --install. Mientras tanto se sigue subiendo con tu git"
  },
  environment: {
    found: ({ pid, program, variable }: { readonly pid: number; readonly program: string; readonly variable: string }): string =>
      `«${program}» (proceso ${pid}) se abrió con ${variable}, que es el nombre de una clave de producción. Cualquier programa de tu usuario puede leerla ahí, también un agente, así que hay que darla por filtrada.`,
    fix: (variable: string): string => `Cierra ese programa, saca ${variable} de donde se carga y cambia la clave en la página del proveedor`
  },
  hooks: {
    there: (at: string): string => `Están en ${at}.`,
    noApplication: (tool: App): string => `${app[tool]} no se ha usado en este computador, así que no hay dónde ponerlos.`,
    missing: (files: ReadonlyArray<Archivo>): string => conArchivos("Faltan. El chat funciona igual, pero no se entera solo de lo que espera por ti. `--install` escribiría esto:", files),
    notOurs: (at: string, why: string): string => `No se tocó ${at}: ${why}.`,
    notOursFix: (at: string): string => `Revisa ${at}, corrígelo o muévelo, y repite esto`,
    written: (tool: App, at: string): string =>
      tool === "claude"
        ? `Quedaron en ${at}. Cuentan desde el próximo chat que abras.`
        : `Quedaron en ${at}, sin tocar lo demás. Falta que los apruebes una vez en Codex: Ajustes › Hooks.`,
    removed: (at: string): string => `Se quitaron de ${at}. Lo tuyo quedó como estaba.`,
    absent: "No había nada de mstack que quitar."
  },
  receipt: { removed: "Se quitó. Las carpetas de las claves y los datos de los proyectos siguen ahí si tienen algo." },
  held: {
    keepsProjects: (names: ReadonlyArray<string>): string => `Los hooks y el servicio de avisos se quedan, porque los usan otros proyectos: ${names.join(", ")}.`
  },
  upgrade: {
    noPath: "No se encontró mstack en el PATH después de la instalación. Añade `$(npm config get prefix)/bin` al PATH y vuelve a ejecutar la actualización.",
    copied: (folder: string): string => `Antes de cambiar nada se copiaron los datos de los proyectos y del computador en ${folder}.`,
    done: (from: string, to: string): string => from === to ? `Se instaló de nuevo la ${to}.` : `Se pasó de la ${from} a la ${to}.`,
    cut: (from: string, to: string): string => `El paso de la ${from} a la ${to} se cortó antes de terminar. Los datos de los proyectos pueden haber quedado en cualquiera de las dos.`,
    cutFix: (to: string): string => `mstack setup --upgrade, con la ${to} o una posterior`,
    stopped: (names: ReadonlyArray<string>): string => `Un \`mstack setup\` se cortó mientras esperaba a que terminaran los turnos de ${names.join(", ")}. Quedaron detenidos, y no arrancan solos aunque reinicies.`,
    working: "Otro `mstack setup` está cambiando este computador ahora. Lo que sigue puede cambiar cuando termine.",
    worked: (names: ReadonlyArray<string>, before: string, now: string): string =>
      `La actualización anterior se cortó, pero ${names.join(", ")} ya trabajaba con la ${now}. Por eso se siguió desde la ${now}, con sus datos, y no desde la ${before}.`,
    replaced: ({ aside, at, store }: { readonly aside: string; readonly at: string; readonly store: string }): string =>
      `${store} volvió a como estaba el ${at}, antes de la actualización que se cortó. Lo que tenía hasta ahora quedó en ${aside}.`
  },
  waits: "Otro `mstack setup` está cambiando este computador. Este espera a que termine.",
  willWrite: (files: ReadonlyArray<Archivo>): string => conArchivos("Se va a escribir esto:", files)
}
export default setup

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly setup: typeof setup
  }
}
