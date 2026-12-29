// Keep whitespace intact so the temporary diagnostic ranges describe the submitted expression.
export function savedTerm(raw: string): string {
  const term = raw.replaceAll('\r\n', '\n');
  if (raw.length > 8192 || !term.trim() || /[\r\0\p{Cs}]/u.test(term))
    throw Error('Expected a nonempty proof expression of at most 8192 UTF-16 units with valid Unicode and LF or CRLF newlines');
  return term;
}
