import * as vscode from 'vscode';
import { viewWorkbookCommit } from './commit-viewer';
import { getGitSource, type FileDescriptor } from './file-source';

interface VersionItem extends vscode.QuickPickItem {
  uri?: vscode.Uri;
  revision?: string;
}

const historyPageSize = 50;
const viewCommitButton = { iconPath: new vscode.ThemeIcon('git-commit'), tooltip: 'View commit' };

export async function pickWorkbookVersion(file: FileDescriptor, side: 'Before' | 'After'): Promise<vscode.Uri | undefined> {
  const source = await getGitSource(file.path);
  if (!source) {
    void vscode.window.showInformationMessage('Open the workbook’s Git repository in VS Code to choose a version.');
    return undefined;
  }

  const { api, repository } = source;
  const workingUri = vscode.Uri.file(file.path);
  const stagedUri = api.toGitUri(workingUri, '');
  const head = repository.state.HEAD?.commit;
  const refs = [...new Set([head, file.revision].filter((ref): ref is string => Boolean(ref)))];
  const headUri = head && api.toGitUri(workingUri, head);
  const [hasWorking, hasStaged, hasHead] = await Promise.all([
    workbookExists(workingUri), workbookExists(stagedUri), headUri && workbookExists(headUri)
  ]);

  const items: VersionItem[] = [];
  if (hasWorking) { items.push({ label: 'Working tree', description: 'Current saved file', uri: workingUri }); }
  if (hasStaged) { items.push({ label: 'Staged version', description: 'File in the Git index', uri: stagedUri }); }
  if (hasHead && headUri && head) {
    items.push({ label: 'Current commit (HEAD)', description: head,
      uri: headUri, revision: head, buttons: [viewCommitButton] });
  }

  const picker = vscode.window.createQuickPick<VersionItem>();
  picker.title = `${side} version of ${file.name}`;
  picker.placeholder = 'Choose a version or search by commit message, hash, or author';
  picker.matchOnDescription = true;
  picker.matchOnDetail = true;

  const older: VersionItem = { label: '$(history) Show older commits…' };
  const history: VersionItem[] = [];
  let closed = false;
  let hasMore = refs.length > 0;

  function updateItems(): void {
    picker.items = [...items, ...history, ...(hasMore && !picker.busy ? [older] : [])];
  }

  async function loadHistory(): Promise<void> {
    if (picker.busy || !hasMore) { return; }
    picker.busy = true;
    updateItems();
    try {
      const commits = await repository.log({ path: file.path, refNames: refs, skip: history.length, maxEntries: historyPageSize + 1 });
      hasMore = commits.length > historyPageSize;
      for (const commit of commits.slice(0, historyPageSize)) {
        const subject = commit.message.split(/\r?\n/, 1)[0]?.trim() || 'Commit without a message';
        history.push({
          label: subject,
          description: commit.hash,
          detail: [commit.authorName, commit.authorDate?.toLocaleDateString()].filter(Boolean).join(' · '),
          uri: api.toGitUri(workingUri, commit.hash),
          revision: commit.hash,
          buttons: [viewCommitButton]
        });
      }
    } catch {
      hasMore = false;
      if (!closed) { void vscode.window.showWarningMessage(`Could not load the Git history for ${file.name}.`); }
    } finally {
      if (!closed) {
        picker.busy = false;
        updateItems();
        const current = picker.items.find((item) => item.uri?.toString() === file.uri ||
          (item.revision && file.revision && item.revision.startsWith(file.revision)));
        if (history.length <= historyPageSize && current && !picker.value) { picker.activeItems = [current]; }
      }
    }
  }

  const selection = await new Promise<VersionItem | undefined>((resolve) => {
    picker.onDidAccept(() => {
      const item = picker.selectedItems[0];
      if (item === older) {
        void loadHistory();
      } else if (item?.uri) {
        resolve(item);
        picker.hide();
      }
    });
    picker.onDidTriggerItemButton(({ item }) => {
      picker.hide();
      if (item.revision) { void viewWorkbookCommit({ ...file, revision: item.revision }); }
    });
    picker.onDidHide(() => {
      closed = true;
      picker.dispose();
      resolve(undefined);
    });
    updateItems();
    picker.show();
    void loadHistory();
  });

  if (selection?.uri && selection.revision && !await workbookExists(selection.uri)) {
    void vscode.window.showWarningMessage(`${file.name} is unavailable in commit ${selection.revision.slice(0, 12)}. Use View commit to see what changed.`);
    return undefined;
  }
  return selection?.uri;
}

async function workbookExists(uri: vscode.Uri): Promise<boolean> {
  try {
    return ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.File) !== 0;
  } catch {
    return false;
  }
}
