#!/usr/bin/env node
// Verify the npm package manifest and the exact file set npm pack will include.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const problems = [];
const fail = (message) => problems.push(message);

if (manifest.name !== 'dsh-tree-session') fail('unexpected package name: ' + manifest.name);
if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml') fail('dsh.bundle.patch must point to ./cordis.patch.yml');
if (manifest.dsh?.client?.platform !== 'web') fail('dsh.client.platform must be web');
if (manifest.engines?.dsh !== '0.2.1-rc.2') fail('engines.dsh must target 0.2.1-rc.2');
if (Object.keys(manifest.peerDependencies ?? {}).some((name) => name.startsWith('@deepseek-ai/dsh'))) {
  fail('root package must not declare @deepseek-ai/dsh-* peerDependencies (pnpm would try to fetch them from npm)');
}
for (const key of ['.', './client', './cordis.patch.yml', './package.json']) {
  if (manifest.exports?.[key] === undefined) fail('missing export: ' + key);
}
const bundled = manifest.bundledDependencies ?? [];
if (bundled.length !== 4) fail('expected 4 bundled runtime packages, found ' + bundled.length);

const prep = spawnSync(process.execPath, ['scripts/prepare-bundle.mjs'], { cwd: root, encoding: 'utf8' });
if (prep.status !== 0) {
  fail('prepare-bundle failed: ' + (prep.stderr || prep.stdout));
} else {
  const fromEnv = process.env.npm_execpath;
  const near = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const npmCli = fromEnv && fs.existsSync(fromEnv) ? fromEnv : (fs.existsSync(near) ? near : undefined);
  const packArgs = ['pack', '--dry-run', '--ignore-scripts', '--json'];
  const dry = npmCli === undefined
    ? spawnSync('npm', packArgs, { cwd: root, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 16 * 1024 * 1024 })
    : spawnSync(process.execPath, [npmCli, ...packArgs], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (dry.status !== 0) {
    fail('npm pack --dry-run failed: ' + (dry.stderr || dry.stdout).slice(-1000));
  } else {
    let parsed;
    try {
      const text = dry.stdout;
      parsed = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
    } catch (error) {
      fail('could not parse npm pack JSON: ' + error.message);
    }
    if (parsed !== undefined) {
      const entry = Array.isArray(parsed) ? parsed[0] : parsed;
      const files = new Set((entry.files ?? []).map((file) => file.path));
      const required = ['package.json', 'cordis.patch.yml', 'LICENSE', 'NOTICE.md', 'README.md', 'README.zh.md', 'CHANGELOG.md', 'lib/index.js', 'lib/client.js', 'lib/tree-service.js', 'lib/schema-CMwiub0Z.js', 'lib/index.d.ts'];
      for (const file of required) if (!files.has(file)) fail('tarball is missing ' + file);
      for (const name of bundled) {
        if (!files.has(`node_modules/${name}/package.json`)) fail('tarball is missing bundled ' + name);
        if (!files.has(`node_modules/${name}/lib/index.js`)) fail('tarball is missing ' + name + '/lib/index.js');
      }
      for (const name of ['dsh-tree-session-persistence', 'dsh-tree-session-ui-chat', 'dsh-tree-session-ui-workspace', 'dsh-tree-session-ui-conversation']) {
        if (!(entry.bundled ?? []).includes(name)) fail('npm did not mark ' + name + ' as bundled');
      }
      for (const prefix of ['vendor/', 'scripts/', 'docs/', 'tests/']) {
        for (const file of files) if (file.startsWith(prefix)) fail('tarball must not include ' + file);
      }
      console.log('dry-run tarball entries: ' + files.size + ', bundled: ' + (entry.bundled ?? []).join(', '));
    }
  }
}
if (problems.length > 0) {
  console.error('PACK VERIFY FAILED:\n' + problems.map((p) => '  - ' + p).join('\n'));
  process.exit(1);
}
console.log('PACK VERIFY OK');
