/** What a property list of launchd holds here. A number is a whole one. */
export type PlistValue = string | number | boolean | ReadonlyArray<string> | { readonly [key: string]: PlistValue }

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

const lines = (value: PlistValue): ReadonlyArray<string> => {
  if (typeof value === "string") return [`<string>${escaped(value)}</string>`]
  if (typeof value === "number") return [`<integer>${value}</integer>`]
  if (typeof value === "boolean") return [`<${value}/>`]
  const inside = Array.isArray(value)
    ? value.flatMap(lines)
    : Object.entries(value).flatMap(([key, one]) => [`<key>${escaped(key)}</key>`, ...lines(one)])
  const name = Array.isArray(value) ? "array" : "dict"
  return [`<${name}>`, ...inside.map((line) => `\t${line}`), `</${name}>`]
}

export const printPlist = (value: { readonly [key: string]: PlistValue }): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${lines(value).join("\n")}
</plist>
`
