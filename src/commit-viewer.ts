import * as vscode from 'vscode';
import { getGitSource, type FileDescriptor } from './file-source';

type CommitViewer = 'vscode' | 'gitlens';

const gitLensInspectCommand = 'gitlens.showInDetailsView';
const viewers: (vscode.QuickPickItem & { viewer: CommitViewer })[] = [
  { label: 'VS Code', description: 'Show changed files in the built-in editor', viewer: 'vscode' },
  { label: 'GitLens', description: 'Open the commit in GitLens Inspect', viewer: 'gitlens' }
];

export async function viewWorkbookCommit(file: FileDescriptor): Promise<void> {
  if (!file.revision) { return; }
  try {
    const source = await getGitSource(file.path);
    if (!source) { throw new Error('Repository unavailable'); }
    const { repository } = source;
    const hash = (await repository.getCommit(file.revision)).hash;
    const fileUri = vscode.Uri.file(file.path);

    const configuration = vscode.workspace.getConfiguration('excelDiffViewer');
    let viewer = configuration.get<CommitViewer | 'ask'>('commitViewer', 'ask');
    if (viewer !== 'vscode' && await hasGitLensInspect()) {
      if (viewer === 'ask') {
        const selected = await vscode.window.showQuickPick(viewers, {
          title: 'Choose where to view commits',
          placeHolder: 'Your choice will be saved in Excel Diff Viewer settings'
        });
        if (!selected) { return; }
        viewer = selected.viewer;
        try {
          await configuration.update('commitViewer', viewer, vscode.ConfigurationTarget.Global);
        } catch {
          void vscode.window.showWarningMessage('Could not save your commit viewer choice.');
        }
      }
      if (viewer === 'gitlens' && await openInGitLens(repository.rootUri.fsPath, hash, fileUri)) { return; }
    }

    await vscode.commands.executeCommand('git.viewCommit', repository.rootUri, hash, fileUri);
  } catch {
    void vscode.window.showWarningMessage(`Could not open commit ${file.revision.slice(0, 12)} in VS Code.`);
  }
}

async function hasGitLensInspect(): Promise<boolean> {
  const gitLens = vscode.extensions.getExtension('eamodio.gitlens');
  if (!gitLens) { return false; }
  try {
    if (!gitLens.isActive) { await gitLens.activate(); }
    return (await vscode.commands.getCommands(true)).includes(gitLensInspectCommand);
  } catch {
    return false;
  }
}

async function openInGitLens(repoPath: string, hash: string, fileUri: vscode.Uri): Promise<boolean> {
  const reference = { refType: 'revision', repoPath, ref: hash, sha: hash, name: hash.slice(0, 8) };
  try {
    await vscode.commands.executeCommand('gitlens.openFileHistory', fileUri, { reference });
  } catch {
    // Keep Inspect available on GitLens versions without this file history command.
  }
  try {
    await vscode.commands.executeCommand(gitLensInspectCommand, { ref: reference });
    return true;
  } catch {
    return false;
  }
}
