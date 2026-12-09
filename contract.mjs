import { createHash } from 'node:crypto';

export class MemoryError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export function fail(code, message) { throw new MemoryError(code, message); }
export const invalid = message => fail('invalid_input', message);
export const idSchema = { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,79}$' };
export const integerSchema = (minimum, maximum = Number.MAX_SAFE_INTEGER) => ({ type: 'integer', minimum, maximum });
export const stringSchema = maxLength => ({ type: 'string', minLength: 1, maxLength });
export const objectSchema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
export const enumSchema = (...values) => ({ type: 'string', enum: values });
export function fields(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    invalid('Use an object with only the documented fields.');
  }
}
const idPattern = new RegExp(idSchema.pattern);
export function id(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) invalid('Use an ID of 1 to 80 lowercase letters, digits, underscores, or hyphens.');
  return value;
}
export function number(value, field, min, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid(`Invalid ${field}.`);
  return value;
}
export function text(value, field, limit, line = false) {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() || Buffer.byteLength(value) > limit || value.includes('\0') || (line && /[\r\n\u2028\u2029]/u.test(value))) {
    invalid(`Use ${line ? 'one nonempty line of ' : 'nonempty '}${field} within ${limit} UTF-8 bytes.`);
  }
  return value;
}
export function selected(value, values, field) {
  if (!values.includes(value)) invalid(`Invalid ${field}. Choose ${values.join(', ')}.`);
  return value;
}
export const hash = value => createHash('sha256').update(JSON.stringify(value, (_key, item) => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
})).digest('hex');
export function transaction(db, work, write = true) {
  // A reviewed commit owns the outer transaction; inner store operations use savepoints.
  if (db.isTransaction) {
    db.exec('SAVEPOINT memory_nested');
    try {
      const result = work();
      db.exec('RELEASE memory_nested');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO memory_nested; RELEASE memory_nested');
      throw error;
    }
  }
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}