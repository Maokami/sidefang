import { TextDocument } from 'vscode-languageserver-textdocument';
import { scan } from './language';

// Reserved words from Rattle's compiler/syntax/src/keyword.rt cannot name scalar inputs.
const keyword = new Set((
  '_ as break continue else ensures false fn if let loop mut pub requires return true use while Self ' +
  'abstract async await become box const crate do dyn enum extern final for gen ghost impl in macro ' +
  'match mod move override priv ref self static struct super trait try type typeof unsafe unsized virtual where yield'
).split(' '));

const binary = new Set(['==', '!=', '<', '>', '<=', '>=', '&&', '||']);

// The proposal grammar has no quoted text, comments, calls, attributes or binders.
// Types, operator precedence and the postcondition are checked by Rattle.
function checkBody(body: string, parameters: Set<string>) {
  if (Buffer.byteLength(body) > 8192) throw Error('Function body exceeds 8192 bytes');
  const tokens = body.replaceAll('\r\n', '\n').match(/\w+|==|!=|<=|>=|&&|\|\||[^ \t\n]/g) ?? [];
  let i = 0;
  function take(s: string) {
    if (tokens[i] !== s) return false;
    i++;
    return true;
  }

  function requireToken(s: string) {
    if (!take(s)) throw Error('Expected ' + s + ' in function body');
  }

  function expression(depth: number) {
    if (depth > 64) throw Error('Function body nesting exceeds 64 levels');
    for (;;) {
      take('!');
      if (take('(')) {
        expression(depth + 1);
        requireToken(')');
      } else {
        const word = tokens[i++];
        if (!parameters.has(word) && !/^(?:true|false|[0-9]+)$/.test(word))
          throw Error('Expected a parameter, boolean or decimal integer in function body');
      }
      if (!binary.has(tokens[i])) return;
      i++;
    }
  }

  function branch(depth: number) {
    requireToken('{');
    block(depth + 1);
    requireToken('}');
  }

  function block(depth: number) {
    while (take('if')) {
      expression(depth);
      branch(depth);
      if (take('else')) {
        if (tokens[i] === 'if') continue;
        return branch(depth);
      }
      if (tokens[i] === '}' || i === tokens.length) return;
    }
    const returns = take('return');
    expression(depth);
    if (returns) take(';');
  }

  block(0);
  if (i !== tokens.length) throw Error('Unexpected tokens after function body');
}

function inspect(source: string, name: string) {
  if (!/^[A-Za-z_]\w*$/.test(name) || keyword.has(name)) throw Error('Expected a plain Rattle function name');
  if (/\b[bc]?r#*"/.test(source)) throw Error('Raw string sources are unsupported for function tasks');
  const file = scan(TextDocument.create('file:///src/main.rt', 'rattle', 0, source));
  const fn = file.functions.find(f => f.name === name);
  const declarations = [...file.text.matchAll(/\bfn\s+(?:r#)?(\w+)/g)].filter(m => m[1] === name);
  if (file.diagnostics.length || /#\s*!/.test(file.text) || !fn || declarations.length !== 1 ||
      [...file.pairs].some(([open, close]) => open < fn.at && fn.at < close) ||
      !/(?:^|[;}])\s*#\[total\]\s*$/.test(file.text.slice(0, fn.at)))
    throw Error('Expected one top-level #[total] function with an unambiguous body');

  const header = source.slice(fn.at, fn.body);
  const signature = /^\s*(?:pub\s+)?fn\s+(\w+)\s*\(([^()]*)\)\s*->\s*(?:bool|u8|u16|u32|u64|usize)\b/.exec(header);
  if (!signature || signature[1] !== name) throw Error('Expected a plain scalar function signature');
  const parameters = new Set<string>();
  const args = signature[2].trim();
  for (const entry of args ? args.split(',') : []) {
    const id = /^\s*([A-Za-z_]\w*)\s*:\s*(?:bool|u8|u16|u32|u64|usize)\s*$/.exec(entry)?.[1];
    if (!id || keyword.has(id) || parameters.has(id)) throw Error('Expected distinct named scalar parameters');
    parameters.add(id);
  }

  const clause = /\s*(requires|ensures)\b(?:\s+[A-Za-z_]\w*)?\s*\{([^{}]+)\}/y;
  clause.lastIndex = signature[0].length;
  let postcondition = false;
  const contract = header.trimEnd();
  while (clause.lastIndex < contract.length) {
    const match = clause.exec(contract);
    if (!match || !match[2].trim() || !file.inProof(fn.at + clause.lastIndex - 1))
      throw Error('Expected plain requires or ensures clauses');
    if (match[1] === 'ensures') postcondition = true;
  }
  if (!postcondition) throw Error('Expected a function with an explicit ensures clause');
  const start = fn.body + 1, end = fn.until;
  checkBody(source.slice(start, end), parameters);
  return { start, end, parameters };
}

export function selectFunctionBody(source: string, name: string) {
  const { start, end } = inspect(source, name);
  return { start, end };
}

export function replaceFunctionBody(source: string, name: string, body: string) {
  const { start, end, parameters } = inspect(source, name);
  checkBody(body, parameters);
  return source.slice(0, start) + body + source.slice(end);
}
