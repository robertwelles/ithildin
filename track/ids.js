// Tag numbers and barcodes.

/**
 * A tag number as a canonical decimal string. Strings are used throughout
 * because numbers longer than 53 bits do not survive JSON.
 */
export function parseTag(input, bits) {
  let n;
  if (typeof input === 'bigint') n = input;
  else if (typeof input === 'number' && Number.isSafeInteger(input)) n = BigInt(input);
  else if (typeof input === 'string' && /^\d{1,40}$/.test(input.trim())) n = BigInt(input.trim());
  else throw new Error(`Not a tag number: ${String(input)}`);
  if (n < 0n || n >= 1n << BigInt(bits)) throw new Error(`Tag number ${n} does not fit in ${bits} bits`);
  return n.toString();
}

/** GS1 mod-10 check: weights 3, 1, 3... leftwards from the digit before the check digit. */
export function gs1CheckOk(digits) {
  let sum = 0;
  for (let i = digits.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(digits[i]) * w;
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
}

/**
 * Classify a scanned barcode.
 *   gtin   a product (EAN-8, UPC-A, EAN-13, GTIN-14), key padded to 14 digits so
 *          the same product matches whichever form was scanned
 *   sscc   a pallet or case serial (18 digits)
 *   other  anything else, such as a carrier tracking number, kept as it is
 *
 * Carriers also use 12-digit numbers, so a failed check digit means "other",
 * not an error.
 */
export function parseBarcode(input) {
  const value = String(input ?? '').trim();
  if (!value || value.length > 128) throw new Error('A barcode needs 1 to 128 characters');
  if (/^(\d{8}|\d{12,14})$/.test(value) && gs1CheckOk(value)) {
    return { value, kind: 'gtin', key: value.padStart(14, '0') };
  }
  if (/^\d{18}$/.test(value) && gs1CheckOk(value)) return { value, kind: 'sscc', key: value };
  return { value, kind: 'other', key: value };
}
