import { PublicKey } from "@solana/web3.js";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const SOL_DECIMALS = 9;
export const MAX_RECIPIENTS = 20;
export const MIN_HOPS = 3;
export const MAX_HOPS = 10;
export const MIN_ARRIVAL_SECONDS = 60;
export const MAX_ARRIVAL_SECONDS = 2_592_000;
export const MIN_RECIPIENT_LAMPORTS = 10_000_000n;

export const ARRIVAL_OPTIONS = [
  { seconds: 900, label: "15 minutes" },
  { seconds: 3600, label: "1 hour" },
  { seconds: 21600, label: "6 hours" },
  { seconds: 86400, label: "24 hours" },
] as const;

export type Destination = { wallet: string; amountRaw: string };

export type ParsedRow = {
  line: number;
  wallet: string;
  amountText: string;
  amountRaw?: bigint;
  error?: string;
};

export function isValidWallet(value: string): boolean {
  try {
    new PublicKey(value);
    return true;
  } catch {
    return false;
  }
}

export function decimalToRaw(text: string, decimals = SOL_DECIMALS): bigint | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) return null;
  return BigInt(match[1]) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0"));
}

export function rawToDecimal(raw: bigint, decimals = SOL_DECIMALS): string {
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const fraction = (raw % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function parseRecipients(text: string): ParsedRow[] {
  const rows: ParsedRow[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const parts = line.split(/[,\s]+/).filter(Boolean);
    if (parts[0].toLowerCase() === "wallet") return;

    const [wallet = "", amountText = ""] = parts;
    const row: ParsedRow = { line: index + 1, wallet, amountText };

    if (parts.length !== 2) {
      row.error = "Use one wallet and one amount per line";
    } else if (!isValidWallet(wallet)) {
      row.error = "Not a valid Solana address";
    } else {
      const amount = decimalToRaw(amountText);
      if (amount === null) row.error = "Amount must be a SOL number, e.g. 0.25";
      else if (amount < MIN_RECIPIENT_LAMPORTS) row.error = "Minimum is 0.01 SOL per recipient";
      else row.amountRaw = amount;
    }

    rows.push(row);
  });
  return rows;
}

export type RunValidation =
  | { ok: true; destinations: Destination[]; totalRaw: bigint }
  | { ok: false; error: string };

export function validateRows(rows: ParsedRow[], hops: number): RunValidation {
  if (rows.length === 0) return { ok: false, error: "Add at least one recipient" };
  if (rows.length > MAX_RECIPIENTS) return { ok: false, error: `Up to ${MAX_RECIPIENTS} recipients per run` };
  const bad = rows.find((row) => row.error);
  if (bad) return { ok: false, error: `Line ${bad.line}: ${bad.error}` };
  const wallets = new Set(rows.map((row) => row.wallet));
  if (wallets.size !== rows.length) return { ok: false, error: "Each wallet can only appear once" };
  if (hops < MIN_HOPS || hops > MAX_HOPS) return { ok: false, error: `Hops must be ${MIN_HOPS}-${MAX_HOPS}` };

  const destinations = rows.map((row) => ({
    wallet: row.wallet,
    amountRaw: (row.amountRaw ?? 0n).toString(),
  }));
  const totalRaw = destinations.reduce((sum, d) => sum + BigInt(d.amountRaw), 0n);
  return { ok: true, destinations, totalRaw };
}

export function validateDestinations(
  destinations: unknown,
  hops: number,
  arrivalSeconds: number,
): { ok: true; destinations: Destination[]; totalRaw: bigint } | { ok: false; error: string } {
  if (!Array.isArray(destinations) || destinations.length === 0 || destinations.length > MAX_RECIPIENTS) {
    return { ok: false, error: `Provide 1-${MAX_RECIPIENTS} destinations` };
  }
  const parsed: Destination[] = [];
  for (const entry of destinations) {
    const wallet = typeof entry?.wallet === "string" ? entry.wallet : "";
    const amountRaw = typeof entry?.amountRaw === "string" ? entry.amountRaw : "";
    if (!isValidWallet(wallet)) return { ok: false, error: `Invalid wallet ${wallet || "(empty)"}` };
    if (!/^\d+$/.test(amountRaw) || BigInt(amountRaw) <= 0n) {
      return { ok: false, error: `Invalid amount for ${wallet}` };
    }
    parsed.push({ wallet, amountRaw });
  }
  if (new Set(parsed.map((d) => d.wallet)).size !== parsed.length) {
    return { ok: false, error: "Each wallet can only appear once" };
  }
  if (hops < MIN_HOPS || hops > MAX_HOPS) return { ok: false, error: `Hops must be ${MIN_HOPS}-${MAX_HOPS}` };
  if (arrivalSeconds < MIN_ARRIVAL_SECONDS || arrivalSeconds > MAX_ARRIVAL_SECONDS) {
    return { ok: false, error: "Arrival time is out of range" };
  }
  const totalRaw = parsed.reduce((sum, d) => sum + BigInt(d.amountRaw), 0n);
  return { ok: true, destinations: parsed, totalRaw };
}
