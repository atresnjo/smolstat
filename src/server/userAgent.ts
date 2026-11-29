// Good-enough user agent parsing for a dashboard breakdown. Order matters:
// Edge and Opera also say "Chrome", and Chrome also says "Safari".
export interface ParsedAgent {
  readonly browser: string
  readonly os: string
  readonly device: "Desktop" | "Mobile" | "Tablet"
}

const browsers: ReadonlyArray<readonly [RegExp, string]> = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"]
]

const systems: ReadonlyArray<readonly [RegExp, string]> = [
  [/Windows/, "Windows"],
  [/iPhone|iPad|iPod/, "iOS"],
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"]
]

const match = (ua: string, table: ReadonlyArray<readonly [RegExp, string]>) =>
  table.find(([pattern]) => pattern.test(ua))?.[1] ?? "Other"

export const parseUserAgent = (ua: string): ParsedAgent => ({
  browser: match(ua, browsers),
  os: match(ua, systems),
  device: /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))
    ? "Tablet"
    : /Mobi|iPhone|iPod/.test(ua)
    ? "Mobile"
    : "Desktop"
})

export const isBot = (ua: string) =>
  ua === "" ||
  /bot|crawl|spider|slurp|headless|lighthouse|preview|curl|wget|python|axios|httpclient/i
    .test(ua)
