import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

export async function run() {
  const folder = vscode.workspace.workspaceFolders![0].uri.fsPath;
  assert.ok(fs.existsSync(path.join(folder, '.sidefang-test-copy')), 'Use the disposable extension host fixture');
  const file = path.join(folder, 'src/main.rt');
  const initial = fs.readFileSync(file, 'utf8');
  const source = await vscode.workspace.openTextDocument(file);
  assert.equal(source.languageId, 'rattle');
  assert.equal(source.isDirty, false);
  const editor = await vscode.window.showTextDocument(source);
  const extension = vscode.extensions.getExtension('Maokami.sidefang');
  assert.ok(extension);
  await extension.activate();

  const merge = source.positionAt(initial.indexOf('specs.merge') + 'specs.'.length);
  const definitions = await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeDefinitionProvider', source.uri, merge);
  assert.ok(definitions.some(def => def.uri.fsPath.endsWith('.antt')));

  await editor.edit(builder => builder.insert(new vscode.Position(0, 0), '\n'));
  const shifted = merge.translate(1);
  editor.selection = new vscode.Selection(shifted, shifted);
  const moved = await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeDefinitionProvider', source.uri, shifted);
  assert.ok(moved.some(def => def.uri.fsPath.endsWith('.antt')));
  assert.ok((await vscode.commands.getCommands()).includes('sidefang.review'));
  await vscode.commands.executeCommand('sidefang.goals');
  const doc = vscode.workspace.textDocuments.find(document => document.uri.scheme === 'sidefang');
  assert.ok(doc, 'Expected a read-only goals document');
  assert.match(doc.getText(), /Generated goals.*main.rt:7:/);
  assert.match(doc.getText(), /No proof verdict/);
  assert.equal(vscode.window.activeTextEditor?.document, source);

  await editor.edit(builder => builder.insert(new vscode.Position(0, 0), '\n'));
  for (let i = 0; i < 50 && !doc.getText().includes('Inputs changed'); i++)
    await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(doc.getText(), /Inputs changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), initial);
  await vscode.commands.executeCommand('workbench.action.files.revert');
  fs.writeFileSync(path.join(folder, '.sidefang-host-pass'), 'ok');
}
