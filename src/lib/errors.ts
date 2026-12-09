/**
 * Safely turns a caught value into a human-readable string. Tauri command
 * failures don't all have the same shape: a `Result<T, String>` command
 * rejects with a plain string (`String(err)` is fine for those), but a
 * `Result<T, AppError>` command (`AppError { code, message }`, see
 * `src-tauri/src/app/error.rs`) rejects with a plain deserialized JS object
 * — `{ code: "...", message: "..." }` — and `String(err)` on that yields the
 * useless `"[object Object]"` instead of the actual message. This picks the
 * right field regardless of which shape came back.
 */
export function formatError(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const obj = err as Record<string, unknown>;
    if (typeof obj.message === "string") return obj.message;
  }
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
