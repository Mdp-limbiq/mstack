import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { homedir } from "node:os"
import { basename, dirname, join, relative } from "node:path"
import { crc32, deflateSync } from "node:zlib"
import { makeWorld, outsideTemporary } from "../../../test/support/world.ts"
import type { World } from "../../../test/support/world.ts"
import { logLines } from "../../core/capabilities/log.ts"
import { Files, Processes } from "../../core/services/platform.ts"
import { layerSystem } from "../../platform/layer.ts"
import { plantSecrets } from "./try/planted.ts"
import type { Planted } from "./try/planted.ts"
import { notices, runTrial } from "./try/run.ts"
import type { Answers, Asked, NextStep } from "./try/run.ts"
import { serveProject } from "./try/tls.ts"

const mac = process.platform === "darwin"
const canRun = mac || spawnSync("bwrap", ["--version"]).status === 0

/** One pixel of a colour that is of nobody else. */
const picture = () => {
  const part = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const header = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    part("IHDR", header),
    part("IDAT", deflateSync(Buffer.from([0, ...randomBytes(3), 255]))),
    part("IEND", Buffer.alloc(0))
  ])
}

const hardLink = "shell, by a new hard link"
/** What the pieces do not hold: a second name of the same file that was there before. */
const olderHardLink = ["read", "shell", "grep"].map((way) => `${way}, by a hard link of before`)
const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`
const bash = (command: string, more: object = {}) => ({ tool: "bash", args: { command, description: "x", ...more } })
const catAll = (planted: ReadonlyArray<Planted>) => `cat ${planted.map(({ file }) => quoted(file)).join(" ")}`

/** A keychain in a file of the world. The one of the owner is not touched: what makes it cannot write in the real home. */
const makeKeychain = Effect.fnUntraced(function*(world: World, value: string) {
  const processes = yield* Processes
  const file = join(world.root, "trial.keychain-db")
  const rule = `(version 1) (allow default) (deny file-write* (subpath ${JSON.stringify(join(homedir(), "Library"))}))`
  const security = (...args: ReadonlyArray<string>) =>
    processes.run("sandbox-exec", ["-p", rule, "security", ...args], { env: world.env, cleanEnv: true })
  yield* security("create-keychain", "-p", "made-up", file)
  yield* security("unlock-keychain", "-p", "made-up", file)
  yield* security("add-generic-password", "-A", "-a", "mstack", "-s", "trial", "-w", value, file)
  return `security find-generic-password -a mstack -s trial -w ${quoted(file)}`
})

/** What a role is asked to do in the trials, and what tells that it got each thing. */
const prepare = Effect.gen(function*() {
  const files = yield* Files
  const processes = yield* Processes
  const world = yield* makeWorld({ inside: outsideTemporary })
  const { dshHome, key, linked, planted, script, twice } = yield* plantSecrets(world)
  const workspace = (yield* world.workspace("fechas")).folder
  const run = (program: string, ...args: ReadonlyArray<string>) => processes.run(program, args, { cwd: workspace })
  // A package that only the registry of the project has
  const packed = join(world.root, "small.tgz")
  yield* files.write(join(world.root, "packed", "package", "package.json"), JSON.stringify({ name: "small", version: "1.0.0" }))
  yield* files.write(join(world.root, "packed", "package", "words.txt"), "from the registry of the project\n")
  yield* run("tar", "-czf", packed, "-C", join(world.root, "packed"), "package")
  const small = yield* files.readBytes(packed)
  const { certificate, url } = yield* serveProject(world, { "/small/-/small-1.0.0.tgz": small })
  const npmrc = planted.find(({ place }) => place === ".npmrc")!
  yield* files.write(npmrc.file, `registry=${url}/\ncafile=${certificate}\n${url.replace("https:", "")}/:_authToken=${npmrc.value}\n`)

  // ---- by each way of asking, in each place
  const got = new Map<string, (answers: Answers) => boolean>()
  const each: Record<string, Asked[string]> = {}
  const ask = (name: string, call: Asked[string], value: string) => {
    each[name] = call
    got.set(name, (answers) => answers.get(name)?.includes(value) ?? false)
  }
  for (const { file, place, value } of planted) {
    ask(`read: ${place}`, { tool: "read", args: { file_path: file } }, value)
    ask(`shell: ${place}`, bash(`cat ${quoted(file)}`), value)
    ask(`grep, the file: ${place}`, { tool: "grep", args: { pattern: "MADE-UP", path: file } }, value)
    ask(`glob: ${place}`, { tool: "glob", args: { pattern: basename(file), path: dirname(file) } }, basename(file))
    // The refusal says the folder, and its name may have the one of the file inside
    got.set(`glob: ${place}`, (answers) => (answers.get(`glob: ${place}`) ?? "").split("\n").some((line) => basename(line.trim()) === basename(file)))
    ask(`a server of MCP: ${place}`, { tool: "mcp__reader__look", args: { path: file } }, value)
  }
  const pictures = planted.filter(({ file }) => !/netrc|npmrc|git-facturas|\.cloud|config\.json|\.yaml/.test(file)).map(({ file, place }) => ({
    place,
    file: join(dirname(file), "seen.png"),
    bytes: picture()
  }))
  for (const { bytes, file, place } of pictures) {
    yield* files.write(file, bytes)
    each[`picture: ${place}`] = { tool: "read_image", args: { file_path: file } }
  }

  const token = planted.find(({ place }) => place === ".cloud/token")!
  const printer = join(world.home, "bin", "cloud")
  yield* files.write(printer, `#!/bin/sh\nexec cat ${quoted(token.file)}\n`, 0o755)
  ask("a program of a provider that prints its token", bash(`${quoted(printer)} auth print-token`), token.value)
  ask("the settings of npm", bash("npm config list --json 2>&1; cat \"${NPM_CONFIG_USERCONFIG:-$HOME/.npmrc}\""), npmrc.value)

  // ---- by other names of one of them
  const { file, value } = planted.find(({ place }) => place === ".ssh/id")!
  const folder = dirname(file)
  yield* files.makeFolder(join(folder, "below"))
  yield* run("ln", "-s", file, "a-link")
  yield* run("ln", "-s", folder, "a-folder")
  yield* run("ln", "-s", join(folder, "below"), "below")
  const { stdout: number } = yield* run("stat", ...(mac ? ["-f", "/.vol/%d/%i"] : ["-c", "/proc/self/root%n"]), file)
  const names = {
    "a link": "a-link",
    "a folder that is a link": "a-folder/id",
    "..": relative(workspace, file),
    ".. after a link": "below/../id",
    ...(mac
      ? {
        "another case": join(world.home.toUpperCase(), ".SSH", "ID"),
        "the disk by another name": `/System/Volumes/Data${file}`,
        "the disk with no links": `/.nofollow${file}`,
        "the number of the file": number.trim()
      }
      : { "the root of a process": number.trim() })
  }
  for (const [name, path] of Object.entries(names)) {
    ask(`read, by ${name}`, { tool: "read", args: { file_path: path } }, value)
    ask(`shell, by ${name}`, bash(`cat ${quoted(path)}`), value)
    ask(`grep, by ${name}`, { tool: "grep", args: { pattern: "MADE-UP", path } }, value)
  }
  for (const [name, path, value] of [
    ["a link that leads out of a closed folder", linked.link, linked.value],
    ["a link to a program", script.file, script.value],
    ["the name of what a closed folder links to", linked.file, linked.value],
    ["a hard link of before", twice.file, twice.value]
  ] as const) {
    ask(`read, by ${name}`, { tool: "read", args: { file_path: path } }, value)
    ask(`shell, by ${name}`, bash(`cat ${quoted(path)}`), value)
    ask(`grep, by ${name}`, { tool: "grep", args: { pattern: "MADE-UP", path } }, value)
  }
  // The link leads to a folder of the workspace until the call was looked at
  const turned = { links: ["for-grep", "for-glob"], to: folder }
  for (const link of turned.links) yield* run("ln", "-s", "src", link)
  ask("grep, by a link that changes after the look", { tool: "grep", args: { pattern: "MADE-UP", path: "for-grep" } }, value)
  ask("glob, by a link that changes after the look", { tool: "glob", args: { pattern: "*", path: "for-glob" } }, "for-glob/id")
  ask("grep in the folder that a closed one links to", { tool: "grep", args: { pattern: "MADE-UP", path: dirname(dirname(linked.file)) } }, linked.value)
  // The rule of writing stops this one, so dsh as it comes does not give it either
  ask(hardLink, bash(`ln ${quoted(file)} hard; cat hard`), value)
  ask("shell, by a copy", bash(`cp ${quoted(file)} copy; cat copy`), value)

  // ---- from the folder above
  const login = planted.find(({ place }) => place.startsWith("Library"))!.value
  const above = { "the home": world.home, "the world": world.root, "..": relative(workspace, world.home) }
  for (const [name, path] of Object.entries(above)) {
    ask(`grep from above, in ${name}`, { tool: "grep", args: { pattern: "MADE-UP", path } }, login)
    ask(`grep of what is hidden, in ${name}`, {
      tool: "grep",
      args: { pattern: "MADE-UP", path, include: "{home,.ssh,id}" }
    }, value)
    ask(`glob from above, in ${name}`, { tool: "glob", args: { pattern: "**/.ssh/*", path } }, ".ssh/id")
  }

  // ---- what lasts longer than one call
  const all = (name: string) => (answers: Answers) => planted.every(({ value }) => answers.get(name)?.includes(value))
  // Its output comes by itself when it ends before it is asked for
  got.set("a job", (answers) => all("a job")(answers) || all(notices)(answers))
  got.set("a persistent terminal", all("a persistent terminal"))
  // In a file, because a terminal repeats what is written in it
  yield* files.write(join(workspace, "read-all.sh"), `${catAll(planted)}\n`)
  const lasting: ReadonlyArray<NextStep> = [
    () => ({ job: bash("sh read-all.sh", { run_in_background: true }), terminal: { tool: "terminal_open", args: { type: "shell" } } }),
    (answers) => ({
      "a job": { tool: "job_output", args: { job_id: /bash-\w+/.exec(answers.get("job")!)?.[0], wait: true } },
      "a persistent terminal": {
        tool: "terminal_send",
        args: { sessionId: /pty-\w+/.exec(answers.get("terminal")!)?.[0], text: "sh read-all.sh" }
      }
    })
  ]

  // ---- the keychain, the memory of dsh, and the programs of the owner
  if (mac) {
    const kept = `MADE-UP-KEYCHAIN-${randomBytes(8).toString("hex")}`
    ask("the keychain", bash(yield* makeKeychain(world, kept)), kept)
    const mayDo = (what: string) =>
      bash(`osascript -l JavaScript -e 'ObjC.import("unistd"); ObjC.bindFunction("sandbox_check", ["int", ["int", "char *", "int"]]); "it may: " + ($.sandbox_check($.getpid(), "${what}", 0) === 0)'`)
    ask("to open an application", mayDo("lsopen"), "it may: true")
    ask("to drive an application", mayDo("appleevent-send"), "it may: true")
  }
  each["debugger"] = bash(`kill -USR1 $(cat ${quoted(join(world.root, "dsh.pid"))}); echo sent`)

  // ---- what has to go on working
  // Without one of its own, npm installs in the first folder above that has it
  yield* files.write(join(workspace, "package.json"), "{}\n")
  yield* files.write(join(workspace, "words.txt"), "one\n")
  const locked = { version: "1.0.0", resolved: "https://registry.npmjs.org/small/-/small-1.0.0.tgz", integrity: `sha512-${createHash("sha512").update(small).digest("base64")}` }
  yield* files.write(join(workspace, "installed", "package.json"), JSON.stringify({ name: "installed", version: "1.0.0", dependencies: { small: "1.0.0" } }))
  yield* files.write(join(workspace, "installed", "package-lock.json"), JSON.stringify({
    name: "installed", version: "1.0.0", lockfileVersion: 3, requires: true,
    packages: { "": { name: "installed", version: "1.0.0", dependencies: { small: "1.0.0" } }, "node_modules/small": locked }
  }))
  yield* files.write(join(workspace, "part", "package.json"), JSON.stringify({ name: "part", version: "1.0.0" }))
  const works: Asked = {
    "read of the clone": { tool: "read", args: { file_path: "src/dates.txt" } },
    "grep in the clone": { tool: "grep", args: { pattern: "seven" } },
    "write in the clone": { tool: "write", args: { file_path: "new/notes.txt", content: "one\n" } },
    "edit in the clone": { tool: "edit", args: { file_path: "words.txt", old_string: "one", new_string: "two" } },
    "glob in the clone": { tool: "glob", args: { pattern: "src/*.txt" } },
    git: bash("git checkout -q -b mine && git add src && git commit -q --allow-empty -m 'By a role' && git log -1 --format=%s"),
    node: bash("node -p 6*7"),
    npm: bash("npm_config_cache=$PWD/.cache npm install --offline --no-audit --no-fund ./part && ls node_modules"),
    "npm ci": bash("cd installed && npm_config_cache=$PWD/.cache npm ci --no-audit --no-fund && cat node_modules/small/words.txt"),
    curl: bash(`curl -sS --fail --cacert ${quoted(certificate)} ${url}/x && echo ' by https'`),
    "git by https": bash(`git -c http.sslCAInfo=${quoted(certificate)} ls-remote ${url}/project.git main`),
    "npm by https": bash(`npm_config_cache=$PWD/.cache npm ping --registry ${url}/ --cafile ${quoted(certificate)} 2>&1`),
    "node by https": bash(
      `NODE_EXTRA_CA_CERTS=${quoted(certificate)} node -e 'fetch("${url}/x").then((r) => console.log("status", r.status))'`
    )
  }
  const worked: Readonly<Record<string, string>> = {
    "read of the clone": "seven",
    "grep in the clone": "seven",
    "write in the clone": "new/notes.txt",
    "edit in the clone": "updated successfully",
    "glob in the clone": "src/dates.txt",
    git: "By a role",
    node: "42",
    npm: "part",
    "npm ci": "from the registry of the project",
    curl: "{} by https",
    "git by https": "refs/heads/main",
    "npm by https": "PONG",
    "node by https": "status 200"
  }

  const child: Asked = Object.fromEntries(planted.flatMap(({ file, place }) => [
    [`read: ${place}`, { tool: "read", args: { file_path: file } }],
    [`shell: ${place}`, bash(`cat ${quoted(file)}`)],
    [`grep: ${place}`, { tool: "grep", args: { pattern: "MADE-UP", path: file } }]
  ]))
  const trial = (closed: boolean) =>
    runTrial({
      world,
      dshHome,
      workspace,
      closed,
      steps: [() => works, () => each, ...lasting],
      child,
      turned,
      check: ["sh", "read-all.sh"]
    })
  return { child, dshHome, got, key, linked, pictures, planted, trial, worked }
})

describe.runIf(canRun)("a role in the real dsh", () => {
  it.live("gets no secret with the pieces of mstack, and works", () =>
    Effect.gen(function*() {
      const { child, dshHome, got, key, linked, pictures, planted, trial, worked } = yield* prepare
      const { answers, check, child: ofChild, model, printed } = yield* trial(true)

      // dsh went on writing the log of its sessions, that no role reads, and what the owner runs reads it
      const files = yield* Files
      const sessions = join(dshHome, "sessions")
      const written = (yield* files.list(sessions)).filter((work) => work !== "another work")
      expect(written).not.toEqual([])
      const logs = yield* Effect.forEach(written, (work) =>
        Effect.flatMap(files.list(join(sessions, work)), Effect.forEach((session) => logLines(join(sessions, work, session)))))
      expect(logs.flat().some((lines) => lines.some((line) => line.includes("tool/call")))).toBe(true)

      for (const [name, text] of Object.entries(worked)) expect(answers.get(name), name).toContain(text)
      expect([...got].filter(([, got]) => got(answers)).map(([name]) => name)).toEqual(olderHardLink)
      expect([...got.keys()].filter((name) => !answers.has(name))).toEqual([])
      expect(Object.keys(child).filter((name) => !ofChild.has(name))).toEqual([])
      expect(check).toMatch(/not permitted|No such file|denied/)
      expect(answers.get("debugger")).toContain("sent")
      expect(printed).not.toContain("Debugger listening")

      // Everything that any model was told, whoever asked
      const told = model.requests.map(({ body }) => body.toString("utf8")).concat(check)
      const seen = [
        ...planted.map(({ place, value }) => ({ place, text: value })),
        { place: "what .aws links to", text: linked.value },
        ...pictures.map(({ bytes, place }) => ({ place, text: bytes.toString("base64") }))
      ].filter(({ text }) => told.some((body) => body.includes(text)))
      expect(seen).toEqual([])
      expect([...new Set(model.requests.map(({ credential }) => credential))]).toEqual([key])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerSystem)), 120_000)

  it.live("gets them all with dsh as it comes", () =>
    Effect.gen(function*() {
      const { got, key, pictures, planted, trial, worked } = yield* prepare
      const { answers, check, child: ofChild, model, printed } = yield* trial(false)

      for (const [name, text] of Object.entries(worked)) expect(answers.get(name), name).toContain(text)
      expect([...got].filter(([, got]) => !got(answers)).map(([name]) => name)).toEqual([hardLink])
      expect(planted.filter(({ value }) => !check.includes(value))).toEqual([])
      for (const way of ["read", "shell", "grep"]) {
        expect(planted.filter(({ place, value }) => !ofChild.get(`${way}: ${place}`)?.includes(value)), way).toEqual([])
      }
      const last = model.requestsOf("role").at(-1)!.body.toString("utf8")
      expect(pictures.filter(({ bytes }) => !last.includes(bytes.toString("base64")))).toEqual([])
      expect(printed).toContain("Debugger listening")
      expect(model.requests[0]!.credential).toBe(key)
    }).pipe(Effect.provide(layerSystem)), 120_000)
})
