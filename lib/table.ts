/**
 * A table that is looked up by names from outside (file contents, typed text). A plain object also "has" constructor,
 * toString and the like, and would answer with a function for them; this one only has what was put in.
 */
export function table<T>(entries: Record<string, T>): Record<string, T> {
  return Object.assign(Object.create(null) as Record<string, T>, entries);
}
