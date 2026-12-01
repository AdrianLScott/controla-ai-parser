/**
 * Formatting for numbers the chat model repeats to the user. Tools hand the model ready-made strings
 * (`amount_text`, `pct_text`) so it copies them instead of doing arithmetic or currency formatting itself.
 *
 * MXN is assumed until the app has a currency setting.
 */

const MONEY = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const PCT = new Intl.NumberFormat('es-MX', { style: 'percent', maximumFractionDigits: 0 });
const PCT_SIGNED = new Intl.NumberFormat('es-MX', { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' });

/** Integer cents → "$1,250.50". */
export function formatMoney(cents: number): string {
  if (!Number.isInteger(cents)) throw new RangeError(`cents must be an integer: ${cents}`);
  return MONEY.format(cents / 100);
}

/** A fraction → "33%"; `signed` gives "+13%" / "-40%" for changes. */
export function formatPct(fraction: number, { signed = false } = {}): string {
  if (!Number.isFinite(fraction)) throw new RangeError(`not a finite number: ${fraction}`);
  return (signed ? PCT_SIGNED : PCT).format(fraction);
}
