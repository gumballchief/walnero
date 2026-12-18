export interface Currency {
  code: string;
  name: string;
}

export const CURRENCIES: readonly Currency[] = [
  { code: "USD", name: "US dollar" },
  { code: "EUR", name: "Euro" },
  { code: "GBP", name: "British pound" },
  { code: "JPY", name: "Japanese yen" },
  { code: "CNY", name: "Chinese yuan" },
  { code: "KRW", name: "South Korean won" },
  { code: "INR", name: "Indian rupee" },
  { code: "CAD", name: "Canadian dollar" },
  { code: "AUD", name: "Australian dollar" },
  { code: "CHF", name: "Swiss franc" },
  { code: "BRL", name: "Brazilian real" },
  { code: "MXN", name: "Mexican peso" },
  { code: "RUB", name: "Russian ruble" },
  { code: "TRY", name: "Turkish lira" },
  { code: "ZAR", name: "South African rand" },
  { code: "NGN", name: "Nigerian naira" },
  { code: "ARS", name: "Argentine peso" },
  { code: "SGD", name: "Singapore dollar" },
  { code: "HKD", name: "Hong Kong dollar" },
  { code: "AED", name: "UAE dirham" },
];

export function isCurrency(code: string): boolean {
  return CURRENCIES.some((c) => c.code === code);
}

export function coingeckoVs(code: string): string {
  if (!isCurrency(code)) {
    throw new Error("Unknown currency");
  }
  return code.toLowerCase();
}

export function formatMoney(
  value: number,
  code: string,
  opts?: { compact?: boolean; signed?: boolean }
): string {
  if (!isCurrency(code)) {
    throw new Error("Unknown currency");
  }
  const v = Number.isFinite(value) ? value : 0;
  const options: Intl.NumberFormatOptions = {
    style: "currency",
    currency: code,
  };
  if (opts?.compact && Math.abs(v) >= 1_000_000) {
    options.notation = "compact";
    options.maximumFractionDigits = 2;
  } else if (v !== 0 && Math.abs(v) < 1) {
    options.maximumSignificantDigits = 3;
    options.minimumSignificantDigits = 3;
  }
  const formatted = new Intl.NumberFormat("en-US", options).format(Math.abs(v));
  let prefix = "";
  if (v < 0) {
    prefix = "-";
  } else if (opts?.signed) {
    prefix = "+";
  }
  return prefix + formatted;
}
