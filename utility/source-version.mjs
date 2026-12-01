import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export function publicationVersion(root, git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim()) {
  const { anchor } = JSON.parse(readFileSync(path.join(root, 'embed-renderer/source-version.json'), 'utf8'));
  if (!/^[a-f0-9]{40}$/.test(anchor)) throw new Error('Invalid publication anchor');
  const sourceCommit = git(['rev-parse', 'HEAD']);
  git(['merge-base', '--is-ancestor', anchor, sourceCommit]);
  const sourceOrder = Number(git(['rev-list', '--count', `${anchor}..${sourceCommit}`]));
  if (!Number.isSafeInteger(sourceOrder) || sourceOrder < 0) throw new Error('Invalid source history order');
  return { sourceCommit, sourceOrder };
}
