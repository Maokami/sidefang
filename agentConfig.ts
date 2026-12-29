import fs from 'node:fs';
import path from 'node:path';

export function agentConfig(crate: string, client: string, checks: boolean) {
  if (!['copilot', 'vscode', 'claude'].includes(client)) throw Error('Expected --client copilot, vscode or claude');
  if (!crate || !fs.statSync(crate).isDirectory()) throw Error('Expected a crate directory');

  const root = fs.realpathSync(crate);
  const entry = path.resolve(__dirname, '../bin/sidefang-mcp');
  // Clients expand variables after parsing JSON. A literal path must still identify this checkout.
  if ([process.execPath, entry, root].some(value => value.includes('${')))
    throw Error('MCP paths cannot contain variable references');
  const args = [entry, '--crate', root];
  if (checks) args.push('--checks');
  const sidefang = { type: 'stdio', command: process.execPath, args };
  if (client === 'vscode') return { servers: { sidefang } };
  if (client === 'claude') return { mcpServers: { sidefang } };

  const tools = ['sidefang_inventory', 'sidefang_query'];
  if (checks) tools.push('sidefang_try', 'sidefang_verify');
  return { mcpServers: { sidefang: { ...sidefang, tools } } };
}
