import * as path from 'node:path';
import * as vscode from 'vscode';
import { LanguageClient, TransportKind } from 'vscode-languageclient/node';
import { inside, jumpTargets, render, serverPath, type Goals, type Matches, type Preview, renderPreview } from './proof';

const { window, workspace } = vscode;
const pane = vscode.Uri.parse('sidefang:/Proof%20Goals.txt');
let client: LanguageClient | undefined;

export async function activate(context: vscode.ExtensionContext) {
  const folders = workspace.workspaceFolders;
  const root = folders?.length === 1 && folders[0].uri.scheme === 'file' ? folders[0] : undefined;
  // Workspace settings must never select the program to launch.
  const executable = serverPath(workspace.isTrusted,
    workspace.getConfiguration('sidefang').inspect<string>('serverPath')?.globalValue);
  if (!root || !executable) {
    for (const name of ['goals', 'remaining', 'jump', 'review']) {
      context.subscriptions.push(vscode.commands.registerCommand('sidefang.' + name, () =>
        window.showWarningMessage(!root || !workspace.isTrusted
          ? 'Open one trusted Rattle crate folder and reload the window.'
          : 'Set sidefang.serverPath in User Settings to the absolute path of dist/server.js and reload the window.')));
    }
    return;
  }

  const dir = root.uri.fsPath;
  const server = new LanguageClient('sidefang', 'Sidefang', executable.endsWith('.js')
    ? { module: executable, transport: TransportKind.stdio, options: { cwd: path.dirname(executable) } }
    : { command: executable, options: { cwd: path.dirname(executable), shell: false } }, {
    workspaceFolder: root,
    documentSelector: [{ language: 'rattle', scheme: 'file', pattern: { baseUri: root.uri.toString(), pattern: '**/*.rt' } },
      { language: 'antt', scheme: 'file', pattern: { baseUri: root.uri.toString(), pattern: '**/*.antt' } }],
  });
  client = server;
  const changed = new vscode.EventEmitter<vscode.Uri>();
  let text = '';
  function publish(value: string) {
    text = value;
    changed.fire(pane);
  }
  const provider = workspace.registerTextDocumentContentProvider(pane.scheme, {
    onDidChange: changed.event,
    provideTextDocumentContent: () => text,
  });
  let pending: vscode.CancellationTokenSource | undefined;
  function invalidate() {
    pending?.cancel();
    if (text) publish('Inputs changed. Request goals again.');
  }
  const watch = workspace.createFileSystemWatcher(
    new vscode.RelativePattern(root, '**/*.{rt,antt}'));
  const builds = workspace.createFileSystemWatcher(
    new vscode.RelativePattern(root, '**/{BUILD,BUILD.bazel,antt-project.json}'));
  for (const watcher of [watch, builds]) {
    context.subscriptions.push(watcher, watcher.onDidCreate(invalidate),
      watcher.onDidChange(invalidate), watcher.onDidDelete(invalidate));
  }
  const edited = (doc: vscode.TextDocument) => {
    if (doc.uri.scheme === 'file' && inside(dir, doc.fileName) && /\.(rt|antt)$/.test(doc.fileName)) invalidate();
  };
  context.subscriptions.push(changed, provider, workspace.onDidChangeTextDocument(e => edited(e.document)),
    workspace.onDidCloseTextDocument(edited), workspace.onDidChangeWorkspaceFolders(invalidate),
    window.onDidChangeActiveTextEditor(() => pending?.cancel()),
    window.onDidChangeTextEditorSelection(e => {
      if (e.textEditor === window.activeTextEditor) pending?.cancel();
    }), { dispose: invalidate });

  async function request(command: 'goals' | 'remaining' | 'jump' | 'review') {
    const editor = window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file' || !inside(dir, editor.document.fileName) ||
        !['rattle', 'antt'].includes(editor.document.languageId) || !workspace.isTrusted ||
        workspace.workspaceFolders?.length !== 1 || workspace.workspaceFolders[0].uri.fsPath !== dir) {
      return window.showInformationMessage('Select a Rattle operation or AnTT answer in this crate.');
    }
    const { document, selection: { active: position } } = editor;
    const { version } = document;
    pending?.cancel();
    const cancel = pending = new vscode.CancellationTokenSource();
    const current = () => pending === cancel && !cancel.token.isCancellationRequested &&
      window.activeTextEditor === editor && !document.isClosed && version === document.version &&
      position.isEqual(editor.selection.active);
    try {
      let term: string | undefined;
      if (command === 'review') {
        if (document.languageId !== 'antt') return window.showInformationMessage('Select a reported AnTT hole.');
        term = await window.showInputBox({ title: 'Sidefang · Review a Proof Candidate',
          prompt: 'One temporary expression for this hole. No edit will be applied.',
          validateInput: value => value.trim() && value.length <= 8192 && !/[\r\n\0]/.test(value)
            ? undefined : 'Enter one line up to 8,192 UTF-16 units.',
        }, cancel.token);
        if (!term || !current()) return;
      }
      await window.withProgress({ location: vscode.ProgressLocation.Notification,
        title: 'Sidefang · Checking proof context', cancellable: true }, async (_, token) => {
        const stop = token.onCancellationRequested(() => cancel.cancel());
        try {
          if (!current()) return;
          const params = server.code2ProtocolConverter.asTextDocumentPositionParams(document, position);
          if (command === 'jump') {
            const reply = await server.sendRequest<Matches>('proofline/pair', params, cancel.token);
            if (!current()) return;
            const targets = jumpTargets(dir, document.languageId === 'rattle', reply);
            if (!targets.length) {
              void window.showInformationMessage('No exact Rattle operation and AnTT answer pair here.');
              return;
            }
            const pick = targets.length === 1 ? targets[0] : await window.showQuickPick(targets, {}, cancel.token);
            if (!pick || !current()) return;
            const target = await workspace.openTextDocument(pick.file);
            if (!current()) return;
            const start = new vscode.Position(pick.position.line, pick.position.character);
            await window.showTextDocument(target, { selection: new vscode.Range(start, start) });
            return;
          }
          const file = path.relative(dir, document.fileName);
          if (command === 'review' && term) {
            const reply = await server.sendRequest<Preview>('proofline/try',
              { ...params, term, review: true, proposal: 'editor', apply: false }, cancel.token);
            if (!current()) return;
            publish(renderPreview(reply, file, term));
          } else {
            const remaining = command === 'remaining';
            const reply = await server.sendRequest<Goals>('proofline/goals', { ...params, remaining }, cancel.token);
            if (!current()) return;
            publish(render(reply, file + ':' + (position.line + 1) + ':' + (position.character + 1), remaining));
          }
          const result = await workspace.openTextDocument(pane);
          if (!current()) return;
          const visible = window.visibleTextEditors.find(e => e.document.uri.toString() === pane.toString());
          await window.showTextDocument(result, {
            viewColumn: visible?.viewColumn ?? vscode.ViewColumn.Beside, preserveFocus: true, preview: false,
            selection: new vscode.Range(0, 0, 0, 0),
          });
        } finally { stop.dispose(); }
      });
    } catch (error) {
      if (current()) void window.showErrorMessage('Sidefang request failed. ' + String(error));
    } finally {
      if (pending === cancel) pending = undefined;
      cancel.dispose();
    }
  }
  for (const name of ['goals', 'remaining', 'jump', 'review'] as const)
    context.subscriptions.push(vscode.commands.registerCommand('sidefang.' + name, () => request(name)));
  await server.start();
}

export async function deactivate() {
  await client?.stop();
}
