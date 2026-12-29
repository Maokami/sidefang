// Keep whitespace intact so the temporary diagnostic ranges describe the submitted expression.
export function savedTerm(raw: string): string {
  const term = raw.replaceAll('\r\n', '\n');
  if (raw.length > 8192 || !term.trim() || /[\r\0\p{Cs}]/u.test(term))
    throw Error('Expected a nonempty proof expression of at most 8192 UTF-16 units with valid Unicode and LF or CRLF newlines');
  // A replacement must not open a comment or close its enclosing answer.
  // This restricted input format does not attempt to parse AnTT or plug-in syntax.
  if (/--|\{-|["«»]/u.test(term))
    throw Error('Saved previews do not support comment markers or quoted text');
  const pairs = new Map([['(', ')'], ['{', '}'], ['⦃', '⦄']]);
  const stack: string[] = [];
  for (const ch of term) {
    const close = pairs.get(ch);
    if (close) stack.push(close);
    else if (')⦄}'.includes(ch) && stack.pop() !== ch)
      throw Error('Unexpected closing delimiter in saved preview');
    else if (!stack.length && (ch === ';' || ch === ','))
      throw Error('Unexpected top-level separator in saved preview');
  }
  if (stack.length) throw Error('Unclosed delimiter in saved preview');
  return term;
}
