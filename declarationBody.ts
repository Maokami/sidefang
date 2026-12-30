import { TextDocument } from 'vscode-languageserver-textdocument';
import { imports } from './anttImports';
import { scan } from './language';

const reserved = new Set((
  'data record where module mutual deriving use mod pub private unfoldable abbrev axiom unfold open ' +
  'unfolding ruleset let in do elim as infix infixl infixr Type coe fcoe tcoe hcom com from instance ' +
  'postulate admit sorry unsafe syntax only steps omega grind grind_qf cc refl zero suc true false'
).split(' '));

function plain(name: string) {
  return name.length <= 128 && /^[a-zA-Z][a-zA-Z0-9_]*(?:-[a-zA-Z0-9_]+)*$/.test(name) && !reserved.has(name);
}

// The checker decides whether a proposed term proves the fixed statement.
// The exchange grammar only admits flat applications and lists of known facts.
function checkBody(body: string, binders: Set<string>, imported: Set<string>) {
  if (!body || body.length > 8192 || /[^ -~]/.test(body) || body.trim() !== body)
    throw Error('Expected a single unpadded ASCII proof body');
  const fact = (ref: string) => {
    const parts = ref.split('.');
    return (binders.has(parts[0]) || imported.has(parts[0])) && parts.slice(1).every(n => /^\d+$/.test(n));
  };
  if (body === 'refl' || fact(body)) return;
  const [head, ...args] = body.split(/ +/);
  if (imported.has(head) && args.length <= 16 && args.every(fact)) return;
  if (/^(?:omega|grind|grind_qf|cc)$/.test(head)) {
    const rest = body.slice(head.length).trimStart();
    if (!rest || fact(rest)) return;
    const list = /^(?:only +)?\(([^()]+)\)$/.exec(rest);
    if (list) {
      const facts = list[1].split(',');
      if (facts.length <= 16 && facts.every(item => fact(item.trim()))) return;
    }
  }
  throw Error('Unsupported AnTT proof body or unknown fact');
}

function inspect(source: string, name: string) {
  if (!plain(name)) throw Error('Expected a plain AnTT declaration name');
  const doc = TextDocument.create('file:///Lib.antt', 'antt', 0, source);
  const file = scan(doc);
  const declarations = file.symbols.filter(d => d.name === name);
  // Names have already been restricted to ASCII letters, digits, underscores and dashes.
  const owner = new RegExp('^ *(?:(?:instance|abbrev|unfoldable|pub|private) +)*' + name + '(?=$|[ (.{⦃@])', 'gm');
  const rows = [...file.text.matchAll(owner)];
  if (file.diagnostics.length || declarations.length !== 1 || rows.length !== 2 ||
      /[^\S \n]|[«»\u0085\p{Cf}]/u.test(source) ||
      /[;@]|(?:^|\s)(?:axiom|postulate|syntax)(?=\s|$)/u.test(file.text))
    throw Error('Expected one unambiguous AnTT declaration');

  const from = doc.offsetAt(declarations[0].range.start);
  const at = rows[1].index;
  const endOfLine = source.indexOf('\n', at);
  const until = endOfLine < 0 ? source.length : endOfLine;
  const prefix = 'pub ' + name + ' : ';
  const signature = source.slice(from, at - 1);
  const type = signature.slice(prefix.length);
  const previous = file.text.slice(0, from).trimEnd().split('\n').at(-1)!;
  const equation = source.slice(at, until);
  if (from !== rows[0].index || !signature.startsWith(prefix) || !type.trim() || type.length > 8192 ||
      /\n(?! +\S)|[?=;{}⦃⦄@]|\b(?:where|Type|unfolding)\b/.test(type) ||
      /^(?:#|(?:module|mod|mutual|pub|private|unfoldable|abbrev|instance|unfolding)(?: |$))/.test(previous) ||
      source.slice(from, until) !== file.text.slice(from, until) ||
      [...file.pairs].some(([open, close]) => open < at && close > at || open < from && close > from) ||
      /^(?: *\n)*(?: +\S|where\b)/.test(file.text.slice(until)) ||
      /^(?: *\n)* +\S/.test(source.slice(until)))
    throw Error('Expected a top-level public signature and one single-line equation');

  const sep = equation.indexOf(' = ');
  const [lhs, ...params] = equation.slice(0, sep).trimEnd().split(/ +/);
  const binders = new Set(params);
  if (sep < 0 || lhs !== name || binders.has(name) || binders.size !== params.length || !params.every(plain))
    throw Error('Expected distinct simple AnTT equation binders');
  const imported = new Set<string>();
  for (const item of imports(file.text.slice(0, from))) {
    if ('topLevel' in item && item.topLevel && plain(item.name)) imported.add(item.name);
  }
  if (imported.has(name) || params.some(param => imported.has(param)) ||
      file.symbols.some(d => binders.has(d.name) && doc.offsetAt(d.range.start) < from))
    throw Error('Ambiguous AnTT declaration name or pattern binder');

  const statement = source.slice(from, at + sep + 2);
  const rhs = equation.slice(sep + 3);
  const start = until - rhs.trimStart().length;
  const body = rhs.trim();
  if (!/^\?[a-zA-Z]\w*$/.test(body)) checkBody(body, binders, imported);
  return { start, end: start + body.length, statement, binders, imported };
}

export function selectDeclarationBody(source: string, name: string) {
  const { start, end, statement } = inspect(source, name);
  return { start, end, statement };
}

export function replaceDeclarationBody(source: string, name: string, body: string) {
  const { start, end, binders, imported } = inspect(source, name);
  checkBody(body, binders, imported);
  return source.slice(0, start) + body + source.slice(end);
}
