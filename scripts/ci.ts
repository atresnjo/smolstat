// Every check CI and releases run, in order: `bun run ci`. GitHub Actions
// runs this same script, so a green run here is a green run there.
//
//   bun run ci                 all checks
//   bun run ci --skip smoke    leave some out (names below)
import { $ } from "bun"

const onGitHub = process.env.GITHUB_ACTIONS === "true"
const skipAt = process.argv.indexOf("--skip")
const skipped = new Set(skipAt === -1 ? [] : (process.argv[skipAt + 1] ?? "").split(","))

// A step fails when its command exits non-zero.
const sh = async (command: ReturnType<typeof $>) => {
  await command
}

// What the working tree holds beyond HEAD. Taken before anything is
// regenerated, so work in progress doesn't count as stale, only what the
// generators change.
const treeState = async () =>
  Bun.hash((await $`git diff HEAD`.quiet().text()) + (await $`git ls-files --others --exclude-standard`.quiet().text()))
const before = await treeState()
const steps: ReadonlyArray<readonly [string, string, () => Promise<void>]> = [
  ["lint", "Lint (oxlint)", () => sh($`bun run lint`)],
  // tsc, run by Bun. `bun check` still reports errors tsc doesn't in the
  // Effect UI views, so tsc stays the reference.
  ["typecheck", "Type check (tsc)", () => sh($`bun run typecheck`)],
  ["test", "Tests", () => sh($`bun test`)],
  ["build", "Build the binary", () => sh($`bun run build`)],
  ["generated", "Generated files are committed", async () => {
    await sh($`bun scripts/embed-migrations.ts`)
    await sh($`bun scripts/globe.ts`)
    // A schema change without its migration shows up as a new folder.
    await sh($`bunx drizzle-kit generate`)
    if ((await treeState()) !== before) {
      await $`git status --short`
      throw new Error("Generated files were stale: commit what the build and the steps above changed")
    }
  }],
  ["smoke", "Smoke test the binary", () => sh($`bun scripts/smoke.ts dist/smolstat`)]
]

const unknown = [...skipped].filter((name) => name !== "" && !steps.some(([id]) => id === name))
if (unknown.length > 0) throw new Error(`Unknown step ${unknown.join(", ")}; steps: ${steps.map(([id]) => id).join(", ")}`)

const results: Array<string> = []
for (const [id, title, run] of steps) {
  if (skipped.has(id)) {
    results.push(`skip ${title}`)
    continue
  }
  const started = performance.now()
  console.log(onGitHub ? `::group::${title}` : `\n── ${title}`)
  try {
    await run()
  } catch (error) {
    if (onGitHub) console.log("::endgroup::")
    const message = error instanceof Error ? error.message : String(error)
    console.log(onGitHub ? `::error title=${title}::${message.split("\n")[0]}` : `\n✗ ${title}: ${message}`)
    results.push(`FAIL ${title}`)
    console.log(`\n${results.join("\n")}`)
    process.exit(1)
  }
  if (onGitHub) console.log("::endgroup::")
  results.push(`ok   ${title} (${((performance.now() - started) / 1000).toFixed(1)}s)`)
}
console.log(`\n${results.join("\n")}\n\nAll checks passed.`)
