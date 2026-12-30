import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Location, Position } from 'vscode-languageclient/node';

type Source = Location & { anchor?: Position };
type Goal = {
  name: string;
  claim: string;
  facts: string[];
  given: string[];
  proof?: Location;
  source?: Source;
};

export type Goals = {
  status: string;
  owner?: string;
  revision?: number;
  focus?: string[];
  detached?: boolean;
  proofState?: string;
  goals: Goal[];
  issues?: { file: string; diagnostic: { message: string; range: Location['range'] } }[];
};

type Pair = { label: string; source: Source; proof?: Location; missing?: boolean };
export type Matches = Partial<Pair> & { status?: string; pairs?: Pair[] };

export function serverPath(trusted: boolean, userSetting: string | undefined): string | undefined {
  if (!trusted || !userSetting || !path.isAbsolute(userSetting)) return;
  try {
    if (fs.statSync(userSetting).isFile()) return userSetting;
  } catch { return; }
}

export function inside(root: string, file: string) {
  const relative = path.relative(root, file);
  return !!relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

export function jumpTargets(root: string, fromSource: boolean, reply: Matches) {
  const choices = reply.pairs ?? [reply];
  return choices.flatMap(({ label, proof, missing, source }) => {
    if (!label || missing || !proof || !source?.anchor) return [];
    const target = fromSource ? proof : source;
    const position = fromSource ? proof.range.start : source.anchor;
    try {
      const file = fileURLToPath(target.uri);
      if (!file.endsWith(fromSource ? '.antt' : '.rt') || !inside(root, file) ||
          !inside(fs.realpathSync(root), fs.realpathSync(file))) return [];
      return [{ label, file, position }];
    } catch { return []; }
  });
}

function location(loc: Location) {
  return path.basename(fileURLToPath(loc.uri)) + ':' + (loc.range.start.line + 1);
}

export function render(reply: Goals, at: string, remaining: boolean) {
  const title = remaining ? 'Remaining goals' : 'Generated goals';
  const lines = [title + '  ·  ' + at, 'Compiler trial  ·  No proof verdict'];
  if (reply.proofState === 'invalidated') return 'Sources changed. Request goals again.';
  if (reply.detached) lines.push('Detached trial  ·  Workspace dependencies unavailable');
  if (reply.owner) lines.push('', reply.owner);
  lines.push(reply.status);

  const selected = (goal: Goal) => reply.focus?.includes(goal.name);
  const goals = [...reply.goals].sort((a, b) => Number(!!selected(b)) - Number(!!selected(a)));
  for (const goal of goals) {
    lines.push('', (selected(goal) ? '▶ ' : '  ') + goal.name);
    if (goal.claim) lines.push('  ⊢ ' + goal.claim);
    if (goal.source) lines.push('  Source  ' + location(goal.source) + (goal.source.anchor ? '' : '  (line only)'));
    if (goal.proof) lines.push('  Answer  ' + location(goal.proof));
    for (const [heading, terms] of [['Given', goal.given], ['Assumptions', goal.facts]] as const) {
      if (terms.length) lines.push('', '  ' + heading, ...terms.map(term => '    ' + term));
    }
  }
  for (const { file, diagnostic } of reply.issues ?? []) {
    lines.push('', file + ':' + (diagnostic.range.start.line + 1), diagnostic.message);
  }
  return lines.join('\n');
}
