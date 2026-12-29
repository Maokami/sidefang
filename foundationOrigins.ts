import path from 'node:path';
import type { Position, Range } from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { selectFoundationGoals, type FoundationGoalKey, type parseFoundationObligations } from './foundation';

function cursorByte(doc: TextDocument, text: string, cursor: Position) {
  const { line, character } = cursor;
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(character)) throw Error('Invalid UTF-16 cursor');
  const offset = doc.offsetAt(cursor);
  const actual = doc.positionAt(offset);
  if (actual.line !== line || actual.character !== character || /[\uDC00-\uDFFF]/.test(text[offset] ?? ''))
    throw Error('Invalid UTF-16 cursor');
  return Buffer.byteLength(text.slice(0, offset));
}

// The draft uses the original file bytes. Never use the driver's newline normalization here.
export function foundationOrigins(
  report: ReturnType<typeof parseFoundationObligations>, root: string, doc: TextDocument,
  query: Position | FoundationGoalKey, producerSha256?: string,
) {
  const uri = URI.parse(doc.uri);
  const file = path.relative(root, uri.fsPath);
  if (!path.isAbsolute(root) || uri.scheme !== 'file' || uri.authority || uri.query || uri.fragment ||
      path.normalize(uri.fsPath) !== uri.fsPath || /[\0\r\n\t]/.test(file) || !/^src\/.+\.rt$/.test(file))
    throw Error('Expected a local Rattle source under the active crate');
  const text = doc.getText();
  if (/[\uD800-\uDFFF]/u.test(text)) throw Error('Invalid UTF-16 document');
  const input = Buffer.from(text);
  const at = 'line' in query ? cursorByte(doc, text, query) : query;
  const selected = selectFoundationGoals(report, file, input, at, producerSha256);

  // Shared spans are common. Decode each section at most once, even for nested goals.
  const endpoints = new Set<number>();
  for (const { span, focus } of selected.goals) {
    endpoints.add(span!.start).add(span!.end);
    if (focus) endpoints.add(focus.start).add(focus.end);
  }
  const positions = new Map<number, Position>();
  let previous = 0, offset = 0;
  for (const byte of [...endpoints].sort((a, b) => a - b)) {
    offset += input.toString('utf8', previous, byte).length;
    const position = doc.positionAt(offset);
    if (doc.offsetAt(position) !== offset) throw Error('Range splits CRLF');
    positions.set(byte, position);
    previous = byte;
  }
  const range = ({ start, end }: { start: number; end: number }): Range =>
    ({ start: positions.get(start)!, end: positions.get(end)! });
  const goals = selected.goals.map(({ function: owner, goal, answered, precision, span, focus }) => ({
    function: owner, goal, answered, precision,
    source: { uri: doc.uri, range: range(span!) },
    focus: focus && range(focus),
  }));
  return { source: report.source, crate: report.crate, version: doc.version, status: selected.status, goals };
}
