// Entry for /script.js, the no-build way to use the SDK:
//
//   <script defer src="https://stats.example.com/script.js" data-site="acme"></script>
//   <script>addEventListener("load", () => smolstat.track("signup", { plan: "pro" }))</script>
//
// Add data-pageviews="false" to send only custom events.
import { createSmolstat, type Smolstat } from "./index.ts"

declare global {
  interface Window {
    smolstat?: Smolstat
  }
}

const script = document.currentScript
if (script instanceof HTMLScriptElement && script.dataset.site) {
  window.smolstat = createSmolstat({
    host: new URL(script.src).origin,
    site: script.dataset.site,
    autoPageviews: script.dataset.pageviews !== "false"
  })
}
