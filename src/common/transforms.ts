import { Transform } from 'class-transformer';

type TransformArg = { value: unknown };

/** Quita espacios; un texto vacío se convierte en null */
export const Trim = () =>
  Transform(({ value }: TransformArg) => {
    if (typeof value !== 'string') return value;
    const v = value.trim();
    return v === '' ? null : v;
  });

/** Quita espacios y pasa a minúsculas */
export const TrimLower = () =>
  Transform(({ value }: TransformArg) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );

/** Quita espacios y pasa a mayúsculas; vacío → null */
export const TrimUpper = () =>
  Transform(({ value }: TransformArg) => {
    if (typeof value !== 'string') return value;
    const v = value.trim().toUpperCase();
    return v === '' ? null : v;
  });

/** Convierte "true"/"false" de query params a boolean */
export const ToBoolean = () =>
  Transform(({ value }: TransformArg) => {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return value;
  });
