// Payments are stored in the currency's minor unit (cents for USD, yen for
// JPY) and shown in its major unit. The number of decimals per currency
// comes from Intl, which knows ISO 4217.

const digitsCache = new Map<string, number>()

// Undefined for a code Intl doesn't know.
export const currencyDigits = (currency: string): number | undefined => {
  const code = currency.toUpperCase()
  const cached = digitsCache.get(code)
  if (cached !== undefined) return cached
  try {
    const digits = new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits ?? 2
    digitsCache.set(code, digits)
    return digits
  } catch {
    return undefined
  }
}

// Intl formats any three letters, so the known codes come from its list.
let known: ReadonlySet<string> | undefined
export const isCurrency = (currency: string) => {
  if (!/^[A-Za-z]{3}$/.test(currency)) return false
  known ??= new Set(Intl.supportedValuesOf("currency"))
  return known.has(currency.toUpperCase())
}

export const toMinor = (amount: number, currency: string) => Math.round(amount * 10 ** (currencyDigits(currency) ?? 2))

export const toMajor = (minor: number, currency: string) => minor / 10 ** (currencyDigits(currency) ?? 2)

const formatters = new Map<string, Intl.NumberFormat>()

// "$1,234.50", or "$12K" with `compact`.
export const formatMoney = (amount: number, currency: string, compact = false) => {
  const key = `${currency}|${compact}`
  let format = formatters.get(key)
  if (format === undefined) {
    format = new Intl.NumberFormat("en", compact
      ? { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }
      : { style: "currency", currency })
    formatters.set(key, format)
  }
  return format.format(amount)
}
