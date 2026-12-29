import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Result, Schema } from "effect"
import { readFileSync } from "node:fs"
import { layerRecords } from "../../test/support/records.ts"
import { defaultMstackYaml } from "../../test/support/world.ts"
import { assetPath } from "./program/assets.ts"
import { parseYaml, printYaml } from "./schema/codec.ts"
import { readYamlFile, yamlFiles } from "./schema/machine/index.ts"
import { Settings, withoutLooseSettings } from "./schema/settings.ts"
import { Files } from "./services/platform.ts"
import { defaults, settings, settingsOf } from "./settings.ts"
import { tailOf } from "./tree/tail.ts"

describe("settings.yaml", () => {
  it("has every setting, all within range, and applies unchanged to an old project", () => {
    const file = Result.getOrThrow(parseYaml(readFileSync(assetPath("settings.yaml"), "utf8")))
    expect(Schema.decodeUnknownSync(Settings)(file, { onExcessProperty: "error" })).toStrictEqual(file)
    expect(settingsOf(Result.getOrThrow(readYamlFile(yamlFiles.mstack, printYaml(defaultMstackYaml))))).toStrictEqual(file)
    expect(defaults).toMatchObject({
      duties: { attempts: 3, reminder_seconds: 0, retry_seconds: 10 },
      admission: { cores_per_run: 6, start_seconds: 180, load_per_core: 0.66 },
      hours: { environment_minutes: 60, night_minutes: 30, checks_minutes: 30, save_minutes: 10 },
      kept: { copies: 7, call_days: 30, retention_days: 90, prepared_days: 3, log_lines: 40, log_characters: 6000 }
    })
  })

  it("drops unknown keys only where allowed, including overrides of a machine lease", () => {
    const file = Result.getOrThrow(readYamlFile(yamlFiles.mstack, printYaml({
      ...defaultMstackYaml, settings: { future: "hidden", admission: { lease_hours: 1, cores_per_run: 8, runs: 2 } }
    })))
    expect(file).toStrictEqual({ ...defaultMstackYaml, settings: { admission: { cores_per_run: 8 } } })
    expect(settingsOf(file)).toStrictEqual({ ...defaults, admission: { ...defaults.admission, cores_per_run: 8 } })
    expect(Result.isFailure(readYamlFile(yamlFiles.mstack, printYaml({ ...defaultMstackYaml, dangers: ["src/pay/**"] })))).toBe(true)
  })

  it("keeps an old cleanup age unless the base sets its own", () => {
    expect(settingsOf({}, 75).kept.retention_days).toBe(75)
    expect(settingsOf({ settings: { kept: { retention_days: 120 } } }, 75).kept.retention_days).toBe(120)
  })

  it("refuses unsafe values by name and range, including fractions for counts", () => {
    for (const [group, key, value, range] of [
      ["duties", "attempts", 2.5, "1 to 5"], ["duties", "attempts", "many", "1 to 5"],
      ["admission", "cores_per_run", 5, "6 to 64"],
      ["admission", "load_per_core", 0.81, "0.1 to 0.66"], ["admission", "start_seconds", 0, "180 to 900"],
      ["hours", "environment_minutes", 61, "15 to 60"],
      ["kept", "call_days", 1, "30 to 365"], ["kept", "orphan_hours", 23, "24 to 720"],
      ["kept", "prepared_days", 0, "1 to 365"], ["kept", "prepared_days", 366, "1 to 365"]
    ] as const) {
      const result = readYamlFile(yamlFiles.mstack, printYaml({ ...defaultMstackYaml, settings: { [group]: { [key]: value } } }))
      if (Result.isSuccess(result)) throw new Error(`accepted ${group}.${key}`)
      for (const word of ["settings", group, key, range]) expect(result.failure.says).toContain(word)
    }
  })

  // What a project could set before and may not now: it could put off the passing up of a duty, keep fewer copies, or
  // take more of the machine than the other projects that share it. Every other range is as it was.
  for (const [group, key, min, max, old] of [
    ["duties", "attempts", 1, 5, 10],
    ["duties", "reminder_seconds", 0, 900, 3600],
    ["duties", "silent_minutes", 15, 60, 180],
    ["admission", "start_seconds", 180, 900, 150],
    ["admission", "load_per_core", 0.1, 0.66, 0.8],
    ["admission", "promote_minutes", 15, 60, 10],
    ["kept", "copies", 3, 31, 1]
  ] as const) {
    if (group === "admission") it(`a project only tightens settings.admission.${key}`, () => expect(defaults.admission[key]).toBe(old < min ? min : max))
    it(`bounds settings.${group}.${key} at both ends`, () => {
      const read = (value: number) => readYamlFile(yamlFiles.mstack, printYaml({ ...defaultMstackYaml, settings: { [group]: { [key]: value } } }))
      for (const value of [min, max]) expect(Result.getOrThrow(read(value)).settings).toStrictEqual({ [group]: { [key]: value } })
      const packaged: Readonly<Record<string, number>> = defaults[group]
      expect(packaged[key]).toBeGreaterThanOrEqual(min)
      expect(packaged[key]).toBeLessThanOrEqual(max)
      const ignored = new Set<string>()
      const base = withoutLooseSettings({ settings: { [group]: { [key]: old } } }, ignored, defaults)
      expect(base).toStrictEqual({ settings: { [group]: { [key]: packaged[key] } } })
      expect([...ignored]).toEqual([`${group}.${key}`])
      const step = key === "load_per_core" ? 0.01 : 1
      for (const value of [min - step, max + step]) {
        const result = read(value)
        if (Result.isSuccess(result)) throw new Error(`accepted ${group}.${key} = ${value}`)
        for (const word of ["settings", group, key, `${min} to ${max}`]) expect(result.failure.says).toContain(word)
      }
    })
  }

  it.effect("shares the decoded settings and redacts the log before trimming it to the requested size", () =>
    Effect.gen(function*() {
      const one = yield* settings
      expect(yield* settings).toBe(one)
      const tail = yield* tailOf(yield* Files, "log", one.kept)
      expect(tail).toHaveLength(101)
      expect(tail).not.toContain("sk-")
      expect(tail).toContain("only in the log")
    }).pipe(Effect.provide(Layer.merge(
      layerRecords({ mstackYaml: { settings: { kept: { log_lines: 2, log_characters: 100 } } } }),
      Layer.mock(Files)({ tail: (_, lines) => {
        expect(lines).toBe(2)
        return Effect.succeed(`${"x".repeat(200)}\nsk-${"a".repeat(32)}`)
      } })
    ))))
})
