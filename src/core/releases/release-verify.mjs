// The part of the release workflow that says yes or no. It is copied, as it is, to the repository that only the owner's
// account writes: release-workflow.md says where. mstack reads the same rules from here when it proposes a release, so both
// call destructive the same things. It needs Node and git, and nothing that has to be installed.
import { createPublicKey, verify } from "node:crypto"
import { fileURLToPath } from "node:url"

// ---------------------------------------------------------------- what deletes data, or changes who may do what

// It reads words and not the language of each tool: a line that speaks of deleting is shown to the owner as it is. More than
// there is costs one line that he reads. Less would put it out with a yes to something else.

/** SQL, and the code of a migration, wherever its tool puts it. */
const isMigration = /\.(?:sql|psql|pgsql|ddl|cql)(?:\.\w+)?$|migrat|(?:^|\/)(?:alembic|versions|changelogs?|liquibase|flyway)\/|changelog[^/]*\.(?:xml|ya?ml|json)$/i
/** A page to read, and a test that no release runs. A migration runs, whatever its name ends in. */
const isOnlyRead = (/** @type {string} */ path) =>
  !isMigration.test(path) && /\.(?:md|mdx|txt|lock)$|(?:^|\/)package-lock\.json$|[._-](?:test|spec)\.(?!ya?ml|json|tf)[a-z]+$/i.test(path)
/** Where the shape of what is stored is written whole, so what is taken out of it is taken out of the data. */
const isShape = /(?:^|\/)(?:schema\.(?:prisma|rb|[cm]?[jt]s|graphql|sql)|schema\/[^/]+|structure\.sql)$/i
const isSettings = /\.(?:tf|tfvars|hcl|bicep|ya?ml|json|toml)$|(?:^|\/)Jenkinsfile$/i

/** In a migration, any line with one of these words. */
const deletes =
  /drop|delete|destroy|truncate|remove|discard|purge|wipe|erase|unused|\bclear|\bunset|\$(?:pull|out)\b|expireAfter|=\s*null\b|\bforce:|\bdel\b|or\s+replace\s+(?:\w+\s+)?table|alter_?\s*(?:column|field)|\balter\(|\bchange[ (]|change_?column|\bmodify|\balter\b[^;]{0,300}\btype\b/i
/** They have the word and nothing is lost: the rule of a key, a row that is only marked, and what a column takes by itself. */
const deletesNothing = /on[\s_]*delete|\bdeleted_?(?:at|by|on)\b|soft_?deletes?|\b(?:alter\s+column\s+\S{1,200}\s+)?(?:set|drop)\s+(?:default|not\s+null)\b/gi
/** Anywhere else a product deletes rows as its work, and this is what it does not do. */
const deletesAll = new RegExp(
  [
    String.raw`\b(?:drop|truncate)\s+(?:\w+\s+)?(?:table|columns?|schema|database|view|type|keyspace|collection|bucket|tablespace|partition)\b`,
    String.raw`\bdrop_?(?:table|column|schema|database|collection|enum)|\b(?:remove|delete)_?(?:table|column|database|bucket|topic|volume)\w*\s*\(`,
    String.raw`\bdelete_?many\s*\(\s*(?:\{\s*\}\s*)?\)|\.drop\(\s*\)|\bsync\(\s*\{\s*force:\s*true`
  ].join("|"),
  "gi"
)
const losesItsGuard =
  /\bforce_destroy\s*[=:]\s*true|\b(?:deletion_protection|prevent_destroy)\w*\s*[=:]\s*false|\bskip_final_snapshot\s*[=:]\s*true|\bDeletionPolicy["']?\s*:\s*["']?Delete/i
/** A line that says nothing of what is stored. */
const isNoField = /^\s*(?:$|[})\]*#]|\/[/*]|--|import\b|export\s+(?:\*|\{))/
const permits = /\b(?:grant|revoke)\s+[\w, ()*]{1,300}\s(?:on|to|from)\b|\b(?:create|alter|drop)\s+(?:role|user|policy|group)\b|\brow\s+level\s+security\b/gi
/** In a line that enters or that goes, of a file of settings. */
const access = /\biam\b|_iam_|\brole_?bindings?\b|\bcluster_?role\b|\bservice_?accounts?\b|\bassume_?role|\bprincipals?\b|\bpermissions?\b|\bid-token\b|\brole_?(?:arn|ref|definition|assignment)\w*|\bpolic(?:y|ies)(?:_?(?:document|attachment|arn))?\b["']?\s*[:={]|\bsecrets?\s*[.:[]/i

/** @param {string} path */
const bare = (path) => path.replace(/^"(.*)"$/, "$1").replace(/^[ab]\//, "")

/** Each file of a patch: the lines that enter, the ones that go, and the ones that are there after it, with what is around. */
const filesOf = function*(/** @type {string} */ patch) {
  let [before, after] = ["", ""]
  let [minus, plus] = [0, 0]
  const none = () => ({ enter: /** @type {Array<string>} */ ([]), go: /** @type {Array<string>} */ ([]), now: /** @type {Array<string>} */ ([]) })
  let lines = none()
  const one = () => ({ file: after === "/dev/null" ? before : after, isGone: after === "/dev/null", ...lines })
  // A file of SQL Server may have two bytes for each letter
  for (const line of patch.replaceAll("\0", "").split("\n")) {
    if (minus <= 0 && plus <= 0) {
      const at = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
      if (at !== null) [minus, plus] = [Number(at[1] ?? 1), Number(at[2] ?? 1)]
      else if (line.startsWith("diff --git ")) {
        yield one();
        [before, after, lines] = ["", "", none()]
      } else if (line.startsWith("--- ")) before = bare(line.slice(4).replace(/\t$/, ""))
      else if (line.startsWith("+++ ")) after = bare(line.slice(4).replace(/\t$/, ""))
      continue
    }
    if (line.startsWith("\\")) continue
    const text = line.slice(1)
    if (line.startsWith("-")) {
      minus -= 1
      lines.go.push(text)
      continue
    }
    plus -= 1
    lines.now.push(text)
    if (line.startsWith("+")) lines.enter.push(text)
    else minus -= 1
  }
  yield one()
}

/** Which lines say it. What they say may go on in the next one. */
const placesOf = (/** @type {RegExp} */ says, /** @type {ReadonlyArray<string>} */ lines) => {
  const [at, places] = [/** @type {Array<number>} */ ([]), new Set()]
  let end = 0
  for (const line of lines) at.push(end += line.length + 1)
  let line = 0
  for (const { index } of lines.join("\n").matchAll(says)) {
    while (/** @type {number} */ (at[line]) <= index) line += 1
    places.add(line)
  }
  return lines.map((_, one) => one).filter((one) => places.has(one))
}

const mostShown = 4000
/** What is cut says it. */
const shown = (/** @type {string} */ line) => line.length <= mostShown ? line : `${line.slice(0, mostShown)} […] (${line.length - mostShown} more letters in this line)`

/** A line with the rest of what it says, that may begin before it or go on after it: the table of a column, the name of a call. */
const wholeAt = (/** @type {ReadonlyArray<string>} */ lines, /** @type {number} */ at) => {
  const line = (/** @type {number} */ one) => (lines[one] ?? "").trimEnd()
  let [from, to] = [at, at]
  while (from > 0 && at - from < 2 && /[^\s;,(){}[\]]$/.test(line(from - 1))) from -= 1
  while (to < lines.length - 1 && to - at < 4 && /[(,[{]$|[^;]\bfrom$/i.test(line(to))) to += 1
  return lines.slice(from, to + 1).map((one) => one.trimEnd()).join("\n")
}

/**
 * The lines of a patch that delete data or change who may do what: each once, in its order.
 * @type {typeof import("./release-verify.mjs").findings}
 */
export const findings = (patch) => {
  /** @type {Map<string, import("./release-verify.mjs").Finding>} */
  const found = new Map()
  for (const { enter, file, go, isGone, now } of filesOf(patch)) {
    if (file === "" || isOnlyRead(file)) continue
    const add = (/** @type {import("./release-verify.mjs").Thing} */ thing, /** @type {ReadonlyArray<string>} */ lines) => {
      for (const line of lines) {
        found.set(`${file}\n${thing}\n${line}`, { thing, file, line: line.split("\n").map(shown).join("\n") })
      }
    }
    if (isGone && isMigration.test(file)) add("data", [""])
    // With what is around: a statement may be there from before, and what is taken out of it be its `where`
    else if (isMigration.test(file)) add("data", now.flatMap((line, at) => (deletes.test(line.replaceAll(deletesNothing, "")) ? [wholeAt(now, at)] : [])))
    else add("data", placesOf(deletesAll, enter).map((at) => wholeAt(enter, at)))
    if (isShape.test(file)) {
      const stays = new Set(enter.map((line) => line.trim()))
      add("data", go.filter((line) => !isNoField.test(line) && !stays.has(line.trim())))
    }
    if (isSettings.test(file)) {
      add("data", [...enter.filter((line) => losesItsGuard.test(line)), ...go.filter((line) => /^\s*resource\s/.test(line))])
      add("access", [...enter, ...go].filter((line) => access.test(line)))
    }
    add("access", placesOf(permits, enter).map((at) => wholeAt(enter, at)))
  }
  return [...found.values()]
}

/** The commit of nothing: what a first release is compared with. */
export const nothing = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
/**
 * What git is asked for. `--text`, because a file that says that it is binary shows nothing, and `--no-renames`, because one
 * that only changes its place shows nothing either, and may begin to run there.
 * @type {typeof import("./release-verify.mjs").patchArguments}
 */
export const patchArguments = (from, to) => ["diff-tree", "-r", "-p", "--no-renames", "--text", "--no-color", "--no-ext-diff", "--no-textconv", "--unified=3", from, to, "--"]

// ---------------------------------------------------------------- the approval

const isRecord = (/** @type {unknown} */ one) => typeof one === "object" && one !== null && !Array.isArray(one)

/** @returns {import("./release-verify.mjs").Approval | undefined} */
const read = (/** @type {string} */ text) => {
  try {
    const one = JSON.parse(text)
    const texts = ["project", "release", "environment", "nonce", "expires"]
    return isRecord(one) && typeof one.destructive === "boolean" && texts.every((key) => typeof one[key] === "string" && one[key] !== "") ? one : undefined
  } catch {
    return undefined
  }
}

/**
 * What was signed, when the key of the owner signed it. With no key, only what it says that was signed.
 * @type {typeof import("./release-verify.mjs").signedText}
 */
export const signedText = (approval, publicKey) => {
  try {
    const { signature, signed } = JSON.parse(approval)
    if (typeof signed !== "string" || typeof signature !== "string") return undefined
    if (publicKey === undefined) return signed
    const key = createPublicKey(publicKey)
    return key.asymmetricKeyType === "ec" && verify("sha256", Buffer.from(signed, "utf8"), key, Buffer.from(signature, "base64")) ? signed : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether this approval lets the head go out. What it says is read only once its signature holds.
 * @type {typeof import("./release-verify.mjs").judge}
 */
export const judge = ({ approval, before, environment, now, project, publicKey, stopsAt }) => {
  const no = (/** @type {string} */ refused, /** @type {string} */ says, more = {}) => ({ refused, says, ...more })
  // Read from a file that has to be there: with none, nothing goes out
  const signed = typeof publicKey === "string" ? signedText(approval, publicKey) : undefined
  if (signed === undefined) return no("forged", "it is not an approval that the key of the owner signed")
  const its = read(signed)
  if (its === undefined) return no("forged", "what is signed is not a release")
  if (its.project !== project) return no("other-project", `it is of ${its.project}, and this is ${project}`)
  if (its.environment !== environment) return no("other-environment", `it is for ${its.environment}, and this is ${environment}`)
  // Before the hour: one that is sent again gets what was done with it
  const same = before.find((one) => one.nonce === its.nonce || one.release === its.release)
  if (same !== undefined) return no("used", `${same.release} was taken already, and it is \`${same.state}\``, { did: same.state })
  const until = Date.parse(its.expires)
  if (!(until > now)) return no("expired", `it was good until ${its.expires}`, { release: its.release })
  // Nobody signs one that is good for days
  if (until > now + 60 * 60 * 1000) return no("expired", `it says that it is good until ${its.expires}, and an approval lasts minutes`, { release: its.release })
  const lost = stopsAt()
  if (lost.length > 0 && !its.destructive) {
    return no("destructive", `the head deletes data or changes permissions, and the owner did not sign that: ${lost.slice(0, 5).map((one) => `${one.file}: ${one.line.replaceAll(/\s+/g, " ").trim()}`).join("; ")}`, { release: its.release })
  }
  return { release: its.release, nonce: its.nonce, destructive: its.destructive }
}

// ---------------------------------------------------------------- when it runs alone

/** What the workflow gives, in the environment. Each one is set by the owner's repository, but `APPROVAL`, that is what came. */
const run = async () => {
  const { execFileSync } = await import("node:child_process")
  const { readFileSync } = await import("node:fs")
  const env = (/** @type {string} */ key) => {
    const value = process.env[key]
    if (value === undefined || value === "") throw new Error(`${key} is not there`)
    return value
  }
  const repository = env("REPOSITORY")
  const git = (/** @type {ReadonlyArray<string>} */ args) => execFileSync("git", ["-C", repository, ...args], { encoding: "utf8", maxBuffer: 1024 ** 3 })
  const head = git(["rev-parse", "--verify", "--end-of-options", `${env("HEAD")}^{commit}`]).trim()
  // One line for each release that this workflow took: `{ release, nonce, head, state }`, the oldest first
  const before = readFileSync(env("RELEASES"), "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line))
  const last = before.findLast((one) => one.state === "finished")?.head ?? nothing
  const answer = judge({
    approval: env("APPROVAL"),
    publicKey: readFileSync(env("PUBLIC_KEY"), "utf8"),
    project: env("PROJECT"),
    environment: env("ENVIRONMENT"),
    before,
    now: Date.now(),
    stopsAt: () => findings(git(patchArguments(last, head)))
  })
  console.log(JSON.stringify("refused" in answer ? { ...answer, ...("release" in answer ? { head } : {}) } : { ...answer, head, state: "running" }))
  if ("refused" in answer) process.exitCode = 1
}

if (process.argv[1] !== undefined && import.meta.url.endsWith("/release-verify.mjs") && fileURLToPath(import.meta.url) === (await import("node:fs")).realpathSync(process.argv[1])) await run()
