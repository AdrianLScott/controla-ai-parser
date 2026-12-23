/** The closed lists a movement's fields come from. No imports: `agent/contract` ships them without dependencies. */

export const CATEGORIES = ['Food', 'Transport', 'Travel', 'Entertainment', 'Health', 'Shopping', 'Utilities', 'Other'] as const;

export const PAYMENT_METHODS = ['Cash', 'Credit', 'Debit', 'Transfer'] as const;

export type Category = (typeof CATEGORIES)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
