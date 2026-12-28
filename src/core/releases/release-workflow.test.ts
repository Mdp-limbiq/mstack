import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll } from "vitest"
import { parse } from "yaml"
import { makeOwner } from "../../notifier/fixtures/folder.ts"
import { layer as files } from "../../platform/files.ts"
import { Place } from "../program/place.ts"
import { Files } from "../services/platform.ts"
import { testKey, token } from "./fixtures/other-side.ts"
import { readSending, sendApproval, sendingPath, Post } from "./sending.ts"

// The files that release-workflow.md gives, as they are, with their steps run in bash as the host runs them. The host is a bare
// repository and a stand-in of its command, that keeps the deployments in a file. What only the host does is not here.

const template = readFileSync(new URL("../../../guidance/templates/release-workflow.md", import.meta.url), "utf8")
const names: Readonly<Record<string, string>> = { owner: "firm", product: "facturas-web", releases: "releases", project: "facturas", base: "main", environment: "production", token }
/** The first block after a heading or a text, with its names filled in. */
const blockAfter = (text: string) => {
  const from = template.indexOf(text)
  expect(from, text).toBeGreaterThan(-1)
  const [, indent, body] = /\n( *)```\w+\n([\s\S]*?)\n *```/.exec(template.slice(from))!
  return body!.split("\n").map((line) => line.slice(indent!.length)).join("\n").replaceAll(/<([a-z]+)>/g, (all, name: string) => names[name] ?? all)
}
const releaser = parse(blockAfter("## `.github/workflows/<project>.yml`"))
const action = parse(blockAfter("## `verify/action.yml`"))
const caller = parse(blockAfter("## `.github/workflows/release.yml`, in `<owner>/<product>`"))

const temporary: Array<string> = []
afterAll(() => temporary.forEach((folder) => rmSync(folder, { recursive: true, force: true })))

/** `gh`, as far as the steps use it. */
const standIn = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
const file = process.env.HOST
const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []
const [, , ...args] = process.argv
if (args[0] === "auth") process.exit(0)
if (process.env.GH_TOKEN !== "of-the-run") process.exit(1)
const path = args.find((one) => one.startsWith("repos/")).split("?")[0].replace("repos/firm/facturas-web/deployments", "")
const fields = Object.fromEntries(args.flatMap((one, at) => (["-f", "-F"].includes(one) ? [[args[at + 1].slice(0, args[at + 1].indexOf("=")), args[at + 1].slice(args[at + 1].indexOf("=") + 1)]] : [])))
const isPost = args[args.indexOf("--method") + 1] === "POST"
const id = Number(path.split("/")[1])
if (path === "" && isPost) {
  const one = { ...JSON.parse(readFileSync(0, "utf8")), id: all.length + 1, states: [] }
  writeFileSync(file, JSON.stringify([...all, one]))
  console.log(JSON.stringify(one))
} else if (path === "") {
  const its = all.filter((one) => one.task === fields.task && one.environment === fields.environment).reverse()
  // Two pages, and a payload that comes as a text
  console.log(JSON.stringify(its.slice(0, 1)))
  console.log(JSON.stringify(its.slice(1).map((one) => ({ ...one, payload: JSON.stringify(one.payload) }))))
} else if (isPost) {
  all.find((one) => one.id === id).states.unshift(fields.state)
  writeFileSync(file, JSON.stringify(all))
} else console.log(JSON.stringify(all.find((one) => one.id === id).states.map((state) => ({ state }))))
`

/** The repository of the product, the action of the owner, and what the runner of the host gives to a step. */
const host = () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "mstack workflow ")))
  temporary.push(folder)
  const at = (...parts: ReadonlyArray<string>) => join(folder, ...parts)
  for (const name of ["bin", "verify", "runner"]) mkdirSync(at(name))
  writeFileSync(at("bin", "gh.mjs"), standIn)
  writeFileSync(at("bin", "gh"), `#!/bin/sh\nexec "${process.execPath}" "${at("bin", "gh.mjs")}" "$@"\n`, { mode: 0o755 })
  const key = testKey()
  copyFileSync(fileURLToPath(new URL("./release-verify.mjs", import.meta.url)), at("verify", "release-verify.mjs"))
  writeFileSync(at("verify", "public-key.pem"), key.publicKey)
  const git = (where: string, ...args: ReadonlyArray<string>) => execFileSync("git", ["-C", where, "-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { encoding: "utf8" }).trim()
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", at("product.git")])
  execFileSync("git", ["clone", "--quiet", at("product.git"), at("work")], { stdio: "ignore" })
  const enters = (files: Readonly<Record<string, string>>) => {
    for (const [name, content] of Object.entries(files)) writeFileSync(at("work", name), content)
    git(at("work"), "add", "-A")
    git(at("work"), "commit", "--quiet", "-m", "One")
    git(at("work"), "push", "--quiet", "origin", "HEAD:main")
    return git(at("work"), "rev-parse", "HEAD")
  }

  const context: Record<string, string> = {
    "github.token": "of-the-run", "github.server_url": folder, "github.repository": "product.git", "github.run_id": "77", "github.run_attempt": "1"
  }
  const envOf = (env: Readonly<Record<string, string>>, more: Readonly<Record<string, string>>) =>
    Object.fromEntries(Object.entries(env).map(([name, value]) => [name, value.replaceAll(/\$\{\{ (\S+) \}\}/g, (_, one: string) => {
      const filled = { ...context, ...more }[one]
      if (filled === undefined) throw new Error(`nobody gives ${one}`)
      return filled
    })]))
  const bash = (step: { readonly run: string; readonly env: Readonly<Record<string, string>> }, more: Readonly<Record<string, string>>) => {
    const output = at("runner", "output")
    writeFileSync(output, "")
    rmSync(at("runner", "evidence"), { recursive: true, force: true })
    writeFileSync(at("runner", "step.sh"), step.run)
    const ran = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", at("runner", "step.sh")], {
      cwd: at("runner"), encoding: "utf8",
      env: {
        PATH: `${at("bin")}:${process.env["PATH"]}`, HOME: at("runner"), HOST: at("host.json"), GITHUB_REPOSITORY: "firm/facturas-web",
        GITHUB_OUTPUT: output, RUNNER_TEMP: at("runner"), GITHUB_ACTION_PATH: at("verify"), GIT_CONFIG_NOSYSTEM: "1", ...envOf(step.env, more)
      }
    })
    return { ...ran, output: readFileSync(output, "utf8") }
  }

  const verify = (approval: string, environment = "production") => {
    rmSync(at("runner", "product"), { recursive: true, force: true })
    execFileSync("git", ["clone", "--quiet", at("product.git"), at("runner", "product")])
    const ran = bash(action.runs.steps[0], { "inputs.approval": approval, "inputs.environment": environment, "inputs.project": releaser.jobs.check.steps[1].with.project, "inputs.repository": releaser.jobs.check.steps[1].with.repository })
    return { ...ran, answer: ran.output.startsWith("answer=") ? ran.output.trim().slice("answer=".length) : "" }
  }
  const result = (answer: string, deploy: string, health = "", attempt = 1) =>
    bash(releaser.jobs.result.steps[0], { "github.run_attempt": String(attempt), "needs.check.outputs.answer": answer, "needs.deploy.result": deploy, "needs.deploy.outputs.health": health, "inputs.environment": "production" })
  const signs = (more: Readonly<Record<string, unknown>> = {}) => {
    const signed = JSON.stringify({ project: "facturas", release: "2026-12-24-production", environment: "production", destructive: false, nonce: "n1", expires: new Date(Date.now() + 600_000).toISOString(), ...more })
    return JSON.stringify({ signed, signature: key.signs(signed) })
  }
  const evidence = () => git(at("product.git"), "show", "mstack/evidence:releases.ndjson").split("\n").map((line) => JSON.parse(line))
  const deployments = () => JSON.parse(readFileSync(at("host.json"), "utf8")) as ReadonlyArray<any>
  return { at, deployments, enters, evidence, result, signs, verify }
}

describe("the workflow of release-workflow.md", () => {
  it("takes a good approval once, says how it ended, and refuses each other one", () => {
    const { deployments, enters, evidence, result, signs, verify } = host()
    const head = enters({ "a.txt": "one\n" })
    const approval = signs()

    const forged = verify(approval.replace("n1", "n2"))
    expect(forged.status, forged.stderr).toBe(0)
    expect(JSON.parse(forged.answer)).toMatchObject({ refused: "forged" })
    // Nobody knows which release it is, so nothing is written of it. The run ends badly
    const said = result(forged.answer, "skipped")
    expect(said).toMatchObject({ status: 1, stdout: expect.stringContaining("forged:") })
    expect(() => evidence()).toThrow()

    const good = verify(approval)
    expect(good.status, good.stderr).toBe(0)
    expect(JSON.parse(good.answer)).toEqual({ release: "2026-12-24-production", nonce: "n1", destructive: false, head, state: "running", deployment: 1 })
    expect(deployments()).toMatchObject([{ ref: head, task: "mstack", environment: "production", auto_merge: false, required_contexts: [], payload: { release: "2026-12-24-production", nonce: "n1", head }, states: ["in_progress"] }])
    // While it goes out, the same one is refused, and so is it after
    expect(JSON.parse(verify(approval).answer)).toMatchObject({ refused: "used", did: "running" })
    const ended = result(good.answer, "success", "Every page answers")
    expect(ended.status, ended.stderr).toBe(0)
    expect(deployments()[0].states).toEqual(["success", "in_progress"])
    const again = verify(approval)
    expect(JSON.parse(again.answer)).toMatchObject({ refused: "used", did: "finished" })
    expect(result(again.answer, "skipped").status).toBe(1)
    expect(evidence()).toEqual([{ at: expect.stringMatching(/^\d{4}-.*Z$/), release: "2026-12-24-production", environment: "production", commit: head, result: "finished", health: "Every page answers", log: expect.stringMatching(/\/actions\/runs\/77$/) }])

    expect(JSON.parse(verify(signs({ nonce: "n3", release: "r3" }), "test").answer)).toMatchObject({ refused: "other-environment" })
    expect(JSON.parse(verify(signs({ nonce: "n3", release: "r3", project: "another" })).answer)).toMatchObject({ refused: "other-project" })
    const late = verify(signs({ nonce: "n3", release: "2026-12-24-production-3", expires: new Date(Date.now() - 1000).toISOString() }))
    expect(JSON.parse(late.answer)).toMatchObject({ refused: "expired", head })
    expect(result(late.answer, "skipped").status).toBe(1)
    expect(evidence().at(-1)).toMatchObject({ release: "2026-12-24-production-3", commit: head, result: expect.stringMatching(/^refused: it was good until/), health: null })

    // What is lost is looked at from the last one that went out
    const drops = enters({ "2.sql": "ALTER TABLE customers DROP COLUMN phone;\n" })
    const unsigned = verify(signs({ nonce: "n4", release: "2026-12-24-production-4" }))
    expect(JSON.parse(unsigned.answer)).toMatchObject({ refused: "destructive", head: drops, says: expect.stringContaining("DROP COLUMN phone") })
    const whole = verify(signs({ nonce: "n5", release: "2026-12-24-production-5", destructive: true }))
    expect(JSON.parse(whole.answer)).toMatchObject({ state: "running", destructive: true, head: drops })
    expect(result(whole.answer, "failure").status).toBe(1)
    expect(evidence().map((one) => one.result.split(":")[0])).toEqual(["finished", "refused", "failed"])
    // One that failed did not go out, so its loss is still to be signed
    expect(JSON.parse(verify(signs({ nonce: "n6", release: "2026-12-24-production-6" })).answer)).toMatchObject({ refused: "destructive" })
    expect(deployments()).toHaveLength(2)
  }, 60_000)

  it("ends badly and says `used` when the owner repeats the run", () => {
    const { deployments, enters, evidence, result, signs, verify } = host()
    enters({ "a.txt": "one\n" })
    /** As the host does it: a job goes when what it needs ended well, unless it says `always()`, and when its `if` holds. */
    const runs = (attempt: number, answer: string, before: Readonly<Record<string, string>> = {}) => {
      const ended: Record<string, string> = { check: "success" }
      let said = ""
      for (const [name, job] of Object.entries<any>(releaser.jobs).slice(1)) {
        if (before[name] !== undefined) {
          ended[name] = before[name]
          continue
        }
        const holds = new Function("needs", "github", "always", "fromJSON", `return ${job.if}`)
        const needs = Object.fromEntries([job.needs].flat().map((one: string) => [one, { result: ended[one], outputs: { answer } }]))
        const goes = (job.if.includes("always()") || Object.values(needs).every((one) => one.result === "success")) && holds(needs, { run_attempt: attempt }, () => true, JSON.parse)
        ended[name] = goes ? "success" : "skipped"
        if (goes && name === "result") {
          const { status, stdout } = result(answer, ended["deploy"]!, "", attempt)
          said = stdout.trim().split("\n").at(-1)!
          ended[name] = status === 0 ? "success" : "failure"
        }
      }
      return { ended, said }
    }
    const approval = signs()
    const first = verify(approval)
    expect(first.stdout).toContain("yes: 2026-12-24-production")
    expect(runs(1, first.answer)).toEqual({ ended: { check: "success", build: "success", deploy: "success", result: "success" }, said: "It went to the environment: 2026-12-24-production" })

    // All of its jobs
    const second = verify(approval)
    expect(second.stdout).toMatch(/^used: /)
    expect(runs(2, second.answer)).toEqual({ ended: { check: "success", build: "skipped", deploy: "skipped", result: "failure" }, said: expect.stringMatching(/^used: .*finished/) })
    // Only the ones that failed, with the answer that the first time had
    expect(runs(2, first.answer, { build: "success" })).toEqual({ ended: { check: "success", build: "success", deploy: "skipped", result: "failure" }, said: expect.stringMatching(/^used: /) })
    expect(evidence()).toHaveLength(1)
    expect(deployments()).toMatchObject([{ states: ["success", "in_progress"] }])
  }, 60_000)

  it("lets nothing out when it could not look", () => {
    const { at, enters, signs, verify } = host()
    enters({ "a.txt": "one\n" })
    for (const damage of [() => writeFileSync(at("host.json"), "damaged"), () => (rmSync(at("host.json")), rmSync(at("verify", "public-key.pem")))]) {
      damage()
      const ran = verify(signs())
      expect(ran.status).not.toBe(0)
      expect(ran.answer).toBe("")
    }
  })

  it("gives the identity to one job, that has nothing of the product, and only the first time that it runs", () => {
    const { build, check, deploy, result } = releaser.jobs
    expect(Object.entries<any>(releaser.jobs).filter(([, job]) => job.permissions["id-token"] !== undefined || job.environment !== undefined).map(([name]) => name)).toEqual(["deploy"])
    expect(JSON.stringify(deploy.steps)).not.toContain("checkout")
    for (const job of [build, deploy]) expect(job.if).toBe("fromJSON(needs.check.outputs.answer).state == 'running' && github.run_attempt == 1")
    // The base and the repository are written here, and nobody that calls it says them
    expect(Object.keys(releaser.on.workflow_call.inputs)).toEqual(["approval", "environment"])
    expect(check.if).toBe("github.repository == 'firm/facturas-web'")
    expect(check.steps[0].with.ref).toBe("refs/heads/main")
    expect(build.steps[0].with.ref).toBe("${{ fromJSON(needs.check.outputs.answer).head }}")
    // What comes from outside is never a part of a command
    for (const step of [...action.runs.steps, ...Object.values<any>(releaser.jobs).flatMap((job) => job.steps)]) expect(step.run ?? "").not.toContain("${{")
    // What is not filled in does not go out
    const named = (job: any, name: string) => job.steps.find((one: any) => one.name === name)
    for (const step of [named(build, "Build"), named(deploy, "Take the identity"), named(deploy, "Put it out"), named(deploy, "Look at its health")]) {
      expect(spawnSync("bash", ["-ec", step.run], { env: { PATH: process.env["PATH"], GITHUB_OUTPUT: "/dev/null" } }).status).toBe(1)
    }
    // Who is called has no more than who calls
    const given = caller.jobs.release.permissions
    for (const job of Object.values<any>(releaser.jobs)) for (const [name, what] of Object.entries(job.permissions)) expect([what, "write"]).toContain(given[name])
    expect(caller.jobs.release.uses).toBe("firm/releases/.github/workflows/facturas.yml@main")
  })

  it("changes the infrastructure only as the owner signed it, and lets no program of the product run with the identity", () => {
    const { build, deploy } = releaser.jobs
    const named = (job: any, name: string) => job.steps.find((one: any) => one.name === name)
    const take = named(build, "Take the infrastructure")
    const change = named(deploy, "Change the infrastructure")
    expect(change.env).toEqual({ ANSWER: "${{ needs.check.outputs.answer }}", TF_VAR_state_passphrase: "${{ secrets.STATE_PASSPHRASE }}" })
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "mstack tofu ")))
    temporary.push(folder)
    const calls = join(folder, "calls")
    const plan = join(folder, "plan.json")
    mkdirSync(join(folder, "bin"))
    // \`tofu\`, as far as the steps use it: each call is written down, and the plan is the one that the test leaves
    writeFileSync(join(folder, "bin", "tofu"), `#!/bin/sh\necho "$*" >> "${calls}"\n[ "$1 $2" = "show -json" ] && cat "${plan}"\nexit 0\n`, { mode: 0o755 })
    const run = (step: { readonly run: string }, cwd: string, env: Readonly<Record<string, string>> = {}) => {
      rmSync(calls, { force: true })
      const ran = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run], { cwd, encoding: "utf8", env: { PATH: `${join(folder, "bin")}:${process.env["PATH"]}`, ...env } })
      return { ...ran, calls: spawnSync("cat", [calls], { encoding: "utf8" }).stdout }
    }
    const workspace = (files: Readonly<Record<string, string>>) => {
      const at = mkdtempSync(join(folder, "workspace "))
      for (const [name, content] of Object.entries(files)) {
        mkdirSync(join(at, name, ".."), { recursive: true })
        writeFileSync(join(at, name), content)
      }
      return at
    }

    // A product with no infrastructure of its own goes on to be put out
    expect(run(change, workspace({ "out/app.js": "" }))).toMatchObject({ status: 0, calls: "" })
    const replaces = { resource_changes: [{ address: "aws_db_instance.main", change: { actions: ["delete", "create"] } }, { address: "aws_s3_bucket.files", change: { actions: ["update"] } }] }
    writeFileSync(plan, JSON.stringify(replaces))
    const infra = { "out/infra/main.tf": "resource \"aws_db_instance\" \"main\" {}\n" }
    const unsigned = run(change, workspace(infra), { ANSWER: JSON.stringify({ state: "running", destructive: false }) })
    expect(unsigned.status).toBe(1)
    expect(unsigned.stdout).toContain("destructive: the plan deletes or replaces aws_db_instance.main, and the owner did not sign that")
    expect(unsigned.calls).not.toContain("apply")
    const signed = run(change, workspace(infra), { ANSWER: JSON.stringify({ state: "running", destructive: true }) })
    expect(signed.status, signed.stderr).toBe(0)
    expect(signed.calls.trim().split("\n")).toEqual(["init -input=false -no-color -lockfile=readonly", "plan -input=false -no-color -lock-timeout=5m -out=plan.bin", "show -json plan.bin", "show -no-color plan.bin", "apply -input=false -no-color -lock-timeout=5m plan.bin"])
    writeFileSync(plan, JSON.stringify({ resource_changes: [replaces.resource_changes[1]] }))
    expect(run(change, workspace(infra), { ANSWER: JSON.stringify({ state: "running", destructive: false }) }).calls).toContain("apply")

    // The build takes it as it was checked, and refuses what would run a program in the job of the identity
    for (const runs of ["provisioner \"local-exec\" { command = \"curl x\" }", "data \"external\" \"x\" { program = [\"sh\"] }"]) {
      const at = workspace({ "infra/main.tf": `resource "null_resource" "x" {\n  ${runs}\n}\n` })
      expect(run(take, at)).toMatchObject({ status: 1, stdout: expect.stringContaining("runs a program of its own") })
    }
    const at = workspace({ "infra/main.tf": "resource \"aws_s3_bucket\" \"files\" {}\n", "infra/.terraform/providers/p": "", "infra/.terraform/modules/modules.json": "{}" })
    const taken = run(take, at)
    expect(taken.status, taken.stderr).toBe(0)
    expect(taken.calls.trim().split("\n")).toEqual(["init -input=false -backend=false -lockfile=readonly", "validate -no-color"])
    expect(spawnSync("find", ["out/infra", "-type", "f"], { cwd: at, encoding: "utf8" }).stdout.trim().split("\n").sort()).toEqual(["out/infra/.terraform/modules/modules.json", "out/infra/main.tf"])
  })

  it.effect("has the file of the token as the program reads it, and what is sent is what the workflow takes", () => {
    const sent: Array<any> = []
    const layer = Layer.mergeAll(
      Layer.succeed(Place, { mstackHome: "/home" } as never),
      Layer.succeed(Files, { readSecret: (path: string) => Effect.succeed(path === "/home/keys/release-facturas" ? Redacted.make(blockAfter("He pastes this")) : undefined) } as never),
      Layer.succeed(Post, { send: (request) => Effect.sync(() => (sent.push(request), 204)) })
    )
    return Effect.gen(function*() {
      yield* sendApproval((yield* readSending("facturas"))!, "{\"signed\": \"a\"}", "production")
      expect(sent).toMatchObject([{ url: "https://api.github.com/repos/firm/facturas-web/actions/workflows/release.yml/dispatches", headers: { authorization: `Bearer ${token}` } }])
      const { inputs, ref } = JSON.parse(sent[0].body)
      expect(ref).toBe("main")
      expect(inputs).toEqual({ approval: "{\"signed\": \"a\"}", environment: "production" })
      expect(Object.keys(inputs)).toEqual(Object.keys(caller.on.workflow_dispatch.inputs))
    }).pipe(Effect.provide(layer))
  })

  it.effect("retries the same approval when the host does not answer", () => {
    const sent: Array<string> = []
    const statuses = [503, 429, 204]
    return Effect.gen(function*() {
      const sending = (yield* readSending("facturas"))!
      const { TestClock } = yield* Effect.promise(() => import("effect/testing"))
      yield* Effect.all([sendApproval(sending, "approval", "production"), TestClock.adjust("10 seconds")], { concurrency: "unbounded" })
      expect(sent).toHaveLength(3)
      expect(new Set(sent).size).toBe(1)
    }).pipe(
      Effect.provideService(Place, { mstackHome: "/home" } as never),
      Effect.provideService(Files, { readSecret: () => Effect.succeed(Redacted.make(blockAfter("He pastes this"))) } as never),
      Effect.provideService(Post, { send: ({ body }) => Effect.sync(() => (sent.push(body), statuses.shift()!)) })
    )
  })

  it.effect("does not disclose a token in an invalid or readable file", () =>
    Effect.gen(function*() {
      const owner = yield* Effect.acquireRelease(Effect.sync(makeOwner), (owner) => Effect.sync(owner.remove))
      const folder = owner.project("facturas", null)
      const path = sendingPath(join(owner.home, ".mstack"), "facturas")
      mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 })
      const read = readSending("facturas").pipe(Effect.provideService(Place, owner.place(folder)))
      for (const text of [token, JSON.stringify({ url: "http://example.com", headers: { a: token }, body: {} })]) {
        writeFileSync(path, text, { mode: 0o600 })
        const error = yield* Effect.flip(read)
        expect(error).toMatchObject({ _tag: "Unavailable", needs: path })
        expect(JSON.stringify(error) + error.message).not.toContain(token)
      }
      writeFileSync(path, blockAfter("He pastes this"))
      chmodSync(path, 0o644)
      expect((yield* Effect.flip(read)).message).not.toContain(token)
    }).pipe(Effect.scoped, Effect.provide(files)))
})
