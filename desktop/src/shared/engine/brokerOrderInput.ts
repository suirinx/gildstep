import { parseDecimalToScaledBigIntStrict } from './money'

// Display, approval and broker payload must all represent the same value.
// In particular, never interpret "1,5" as one share or "10abc" as a $10 limit.
export function parseOrderDecimal(input: string | number, field: 'quantity' | 'price'): number | null {
  const text = typeof input === 'string' ? input.trim() : input
  if (typeof text === 'string' && (text.length > 40 || !/^(?:\d+\.?\d*|\.\d+)$/.test(text))) return null
  const value = Number(text)
  if (!Number.isFinite(value) || value <= 0) return null
  const scale = field === 'quantity' ? 8 : 4
  try {
    const scaled = parseDecimalToScaledBigIntStrict(text, scale)
    if (scaled > BigInt(Number.MAX_SAFE_INTEGER) || scaled !== parseDecimalToScaledBigIntStrict(value, scale)) return null
    return value
  } catch {
    return null
  }
}
