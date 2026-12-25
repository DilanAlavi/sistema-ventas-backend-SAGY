const number = (prefix: string) => (n: number) =>
  `${prefix}-${String(n).padStart(6, '0')}`;

export const saleNumber = number('VTA');
export const returnNumber = number('DEV');
export const quoteNumber = number('COT');
export const receiptNumber = number('REC');
