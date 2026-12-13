/**
 * A realistic API failure for tests: an Error carrying the two fields `apiStatus`/`apiCode` read.
 *
 * The real client throws `ApiError` (a class) or `MalformedResponseError`; a plain object literal was
 * enough for the helpers but not for the lint rule that wants a rejected Promise to carry an Error.
 * `Object.assign` keeps both: the Error contract AND the status/code the app classifies.
 */
export function apiFailure(
  status: number,
  code: string,
  details?: Readonly<Record<string, unknown>>,
): Error {
  return Object.assign(
    new Error(`${String(status)} ${code}`),
    details === undefined ? { status, code } : { status, code, details },
  );
}
