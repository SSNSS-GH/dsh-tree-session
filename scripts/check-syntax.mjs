#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js')) files.push(full);
  }
}
walk(path.join(root, 'lib'));
walk(path.join(root, 'vendor'));
const failed = [];
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) failed.push(file + ': ' + (result.stderr || result.stdout).trim().slice(0, 300));
}
const patch = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8');
const disableIds = ['session-persistence-jsonl', 'ui-conversation', 'ui-chat', 'ui-workspace'];
const rowNames = ['dsh-tree-session-persistence', 'dsh-tree-session', 'dsh-tree-session-ui-conversation', 'dsh-tree-session-ui-chat', 'dsh-tree-session-ui-workspace'];
for (const id of disableIds) if (!patch.includes('- id: ' + id)) failed.push('cordis.patch.yml missing disable row ' + id);
for (const name of rowNames) if (!patch.includes('name: ' + name)) failed.push('cordis.patch.yml missing named row ' + name);
if (failed.length > 0) {
  console.error('CHECK FAILED:\n' + failed.map((line) => '  - ' + line).join('\n'));
  process.exit(1);
}
console.log('CHECK OK: ' + files.length + ' JS files, bundle patch rows present');
