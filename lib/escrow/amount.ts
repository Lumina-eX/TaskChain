const STELLAR_I128_MAX =
  (BigInt(1) << BigInt(127)) - BigInt(1)

export function parseStellarAmount(value: string): bigint {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,7})?$/.test(value)) {
    throw new Error('Invalid Stellar amount')
  }

  const [whole, fraction = ''] = value.split('.')
  const units =
    BigInt(whole) * BigInt(10_000_000) +
    BigInt(fraction.padEnd(7, '0'))
  if (units <= BigInt(0) || units > STELLAR_I128_MAX) {
    throw new Error('Stellar amount is outside the supported range')
  }
  return units
}
