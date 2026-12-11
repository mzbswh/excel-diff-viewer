import * as path from 'node:path';
import * as vscode from 'vscode';

export interface FileDescriptor {
  name: string;
  detail: string;
  path: string;
  uri: string;
  revision?: string;
  canChooseVersion: boolean;
}

interface GitCommit {
  hash: string;
  message: string;
  authorName?: string;
  authorDate?: Date;
}

interface GitRepository {
  rootUri: vscode.Uri;
  state: {
    HEAD?: { commit?: string };
    indexChanges: { uri: vscode.Uri }[];
  };
  getCommit(ref: string): Promise<GitCommit>;
  log(options: { path: string; maxEntries: number; skip: number; refNames: string[] }): Promise<GitCommit[]>;
}

interface GitApi {
  getRepository(uri: vscode.Uri): GitRepository | null;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}

interface GitExtension {
  enabled: boolean;
  getAPI(version: 1): GitApi;
}

interface RevisionMetadata {
  path?: string;
  ref?: string;
  sha?: string;
  revision?: string;
  uncPath?: string;
}

function readRevisionMetadata(uri: vscode.Uri): RevisionMetadata {
  if (uri.scheme === 'gitlens' && uri.authority) {
    try {
      return (JSON.parse(Buffer.from(uri.authority, 'hex').toString('utf8')) as RevisionMetadata | null) ?? {};
    } catch {
      // Some GitLens links put the revision in the query.
    }
  }
  if (uri.query) {
    try {
      return (JSON.parse(uri.query) as RevisionMetadata | null) ?? {};
    } catch {
      return { ref: uri.query.match(/[a-f\d]{7,40}/i)?.[0] };
    }
  }
  return {};
}

export async function getGitSource(filePath: string): Promise<{ api: GitApi; repository: GitRepository } | undefined> {
  if (!path.isAbsolute(filePath)) { return undefined; }
  const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
  const git = extension && (extension.isActive ? extension.exports : await extension.activate());
  if (!git?.enabled) { return undefined; }
  const api = git.getAPI(1);
  const repository = api.getRepository(vscode.Uri.file(filePath));
  return repository ? { api, repository } : undefined;
}

const commitHash = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;

export async function describeFile(uri: vscode.Uri, workingTree = false): Promise<FileDescriptor> {
  const metadata = readRevisionMetadata(uri);
  const supportsGit = uri.scheme === 'file' || uri.scheme === 'git' || uri.scheme === 'gitlens';
  const filePath = workbookPath(uri, metadata);
  const source = supportsGit ? await getGitSource(filePath).catch(() => undefined) : undefined;
  const file = { name: path.basename(filePath) || 'Excel workbook', path: filePath, uri: uri.toString(), canChooseVersion: Boolean(source) };
  let ref = metadata.ref ?? metadata.sha ?? metadata.revision ?? '';
  if (typeof ref !== 'string') { ref = ''; }
  if (uri.scheme === 'file') { return { ...file, detail: source || workingTree ? 'Working tree' : 'Local file' }; }
  if (uri.scheme === 'gitlens' && /^0{40}:$/.test(ref)) { return { ...file, detail: 'Staged version' }; }
  if (uri.scheme !== 'git') {
    const revision = uri.scheme === 'gitlens' && /^[a-f\d]{7,64}$/i.test(ref) && !/^0+$/.test(ref) ? ref : undefined;
    return { ...file, detail: ref ? `${revision ? 'Git commit' : uri.scheme} · ${ref.slice(0, 12)}` : uri.scheme, revision };
  }
  if (ref === '') { return { ...file, detail: 'Staged version' }; }

  try {
    const repository = source?.repository;
    if (ref === '~' && repository) {
      // Match VS Code Git's resolution of the working-tree comparison base.
      const staged = repository.state.indexChanges.some((change) => change.uri.fsPath === filePath);
      if (staged) { return { ...file, detail: 'Staged version' }; }
      ref = 'HEAD';
    }
    const hash = ref === 'HEAD' ? repository?.state.HEAD?.commit ?? (await repository?.getCommit(ref))?.hash
      : commitHash.test(ref) ? ref : (await repository?.getCommit(ref))?.hash;
    if (hash) { return { ...file, detail: `Git commit · ${hash.slice(0, 12)}`, revision: hash }; }
  } catch {
    // A missing repository or an unavailable ref should not prevent comparison.
  }
  return { ...file, detail: ref === '~' ? 'Git base (source unavailable)' : `Git revision · ${ref.slice(0, 12)}` };
}

function workbookPath(uri: vscode.Uri, metadata: RevisionMetadata): string {
  if (uri.scheme === 'git' && typeof metadata.path === 'string') { return metadata.path; }
  if (uri.scheme === 'gitlens') {
    const uncPath = metadata.uncPath;
    return vscode.Uri.file(uncPath && !uri.path.startsWith(uncPath) ? `${uncPath}${uri.path}` : uri.path).fsPath;
  }
  return uri.scheme === 'file' || uri.scheme === 'git' ? uri.fsPath : uri.path;
}
