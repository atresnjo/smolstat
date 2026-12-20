// Builds the dashboard assets, then compiles the server to one binary per
// target. With no target it builds for this machine, to dist/smolstat;
// otherwise to dist/smolstat-<target>.
//
//   bun scripts/compile.ts
//   bun scripts/compile.ts linux-x64 linux-arm64 darwin-x64 darwin-arm64
//   bun scripts/compile.ts --aot
//
// --aot compiles the JavaScript to machine code at build time (Bun's
// experimental `--aot`), for this machine only: it can't cross-compile. The
// Docker image is built this way.
import { $ } from "bun"

const aot = process.argv.includes("--aot")
const targets = process.argv.slice(2).filter((arg) => arg !== "--aot")
const known = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"]
const unknown = targets.filter((target) => !known.includes(target))
if (unknown.length > 0) throw new Error(`Unknown target ${unknown.join(", ")}; use ${known.join(", ")}`)
if (aot && targets.length > 0) throw new Error("--aot builds for this machine only; leave out the targets")

await $`bun scripts/build-assets.ts`

// The binary runs with --smol: a smaller heap that collects sooner.
const compile = (outfile: string, target?: string) =>
  $`bun build --compile ${aot ? "--aot" : "--bytecode"} --minify --format=esm --compile-exec-argv=--smol ${
    target === undefined ? [] : [`--target=bun-${target}`]
  } src/server/main.ts --outfile ${outfile}`

if (targets.length === 0) await compile("dist/smolstat")
for (const target of targets) await compile(`dist/smolstat-${target}`, target)
