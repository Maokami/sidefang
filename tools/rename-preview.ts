// Prints the edits of a rename that a clean compiler check accepted. It writes no file.
// Usage: SIDEFANG_DRIVER=/abs/driver node dist/tools/rename-preview.js <file.rt>:<line>:<column> <new name>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter, type Range } from 'vscode-languageserver/node';
import { URI } from 'vscode-uri';

type Place = { uri: string; range: Range };
type Reply = {
  status: string; edits: (Place & { newText: string })[]; blocks: (Place & { reason: string })[]; notes?: string[];
};

async function main([place, name]: string[]) {
  const [, file, line, column] = place?.match(/^(.+):(\d+):(\d+)$/) ?? [];
  if (!file || !name) throw Error('Usage: rename-preview <file.rt>:<line>:<column> <new name>');
  const full = fs.realpathSync(file);
  let root = path.dirname(full);
  while (!['BUILD.bazel', 'BUILD'].some((it) => fs.existsSync(path.join(root, it)))) {
    if (root === path.dirname(root)) throw Error('No BUILD file above ' + full);
    root = path.dirname(root);
  }
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], { stdio: ['pipe', 'pipe', 'inherit'] });
  const rpc = createMessageConnection(new StreamMessageReader(server.stdout), new StreamMessageWriter(server.stdin));
  rpc.listen();
  try {
    await rpc.sendRequest('initialize', { processId: process.pid, rootUri: URI.file(root).toString(), capabilities: {} });
    const uri = URI.file(full).toString();
    await rpc.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId: 'rattle', version: 1, text: fs.readFileSync(full, 'utf8') },
    });
    const reply = await rpc.sendRequest<Reply>('proofline/rename', {
      textDocument: { uri }, position: { line: Number(line) - 1, character: Number(column) - 1 }, name,
    });
    const show = ({ uri, range }: Place) =>
      `${path.relative(root, URI.parse(uri).fsPath)}:${range.start.line + 1}:${range.start.character + 1}`;
    console.log(reply.status);
    for (const it of reply.blocks) console.log(show(it) + '\t' + it.reason);
    for (const it of reply.edits) console.log(show(it) + '\t' + it.newText);
    for (const it of reply.notes ?? []) console.log(it);
    if (!reply.edits.length) process.exitCode = 1;
    await rpc.sendRequest('shutdown');
  } finally {
    rpc.dispose();
    server.kill();
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(String(error));
  process.exitCode = 2;
});
