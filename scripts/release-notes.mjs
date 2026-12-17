#!/usr/bin/env node
// Build release notes for a tag from CHANGELOG.md and add the install command.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tag = (process.argv[2] ?? '').trim();
if (!tag) throw new Error('usage: node scripts/release-notes.mjs <tag>');
const version = tag.replace(/^v/, '');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (version !== manifest.version) throw new Error(`tag ${tag} does not match package version ${manifest.version}`);
const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
const heading = '## ' + version;
const start = changelog.indexOf(heading);
let body = '';
if (start >= 0) {
  const next = changelog.indexOf('\n## ', start + heading.length);
  body = changelog.slice(start, next >= 0 ? next : undefined).trim();
}
const asset = `${manifest.name}-${manifest.version}.tgz`;
const latestAsset = 'dsh-tree-session.tgz';
const installUrl = `https://github.com/SSNSS-GH/dsh-tree-session/releases/latest/download/${latestAsset}`;
const notes = [
  body || `Release ${tag}`,
  '',
  '## Install from this release',
  '',
  '```bash',
  `dsh plugin --profile web add ${installUrl}`,
  '```',
  '',
  `Tarball: \`${asset}\``,
  '',
].join('\n');
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist', 'release-notes.md'), notes);
process.stdout.write(notes);
