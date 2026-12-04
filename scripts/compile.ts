// Builds the dashboard assets, then compiles the server to one binary per
// target. With no target it builds for this machine, to dist/smolstat;
// otherwise to dist/smolstat-<target>.
//
//   bun scripts/compile.ts
//   bun scripts/compile.ts linux-x64 linux-arm64 darwin-x64 darwin-arm64
import { $ } from "bun"

const targets = process.argv.slice(2)
const known = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"]
const unknown = targets.filter((target) => !known.includes(target))
if (unknown.length > 0) throw new Error(`Unknown target ${unknown.join(", ")}; use ${known.join(", ")}`)

await $`bun scripts/build-assets.ts`

// The binary runs with --smol: a smaller heap that collects sooner.
const compile = (outfile: string, target?: string) =>
  $`bun build --compile --minify --bytecode --format=esm --compile-exec-argv=--smol ${
    target === undefined ? [] : [`--target=bun-${target}`]
  } src/server/main.ts --outfile ${outfile}`

if (targets.length === 0) await compile("dist/smolstat")
for (const target of targets) await compile(`dist/smolstat-${target}`, target)
