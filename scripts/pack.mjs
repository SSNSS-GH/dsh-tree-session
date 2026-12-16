#!/usr/bin/env node
// Build a publishable tarball into dist/.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

function runNpm(args) {
  const fromEnv = process.env.npm_execpath;
  const near = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const npmCli = fromEnv && fs.existsSync(fromEnv) ? fromEnv : (fs.existsSync(near) ? near : undefined);
  const result = npmCli === undefined
    ? spawnSync('npm', args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' })
    : spawnSync(process.execPath, [npmCli, ...args], { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const prep = spawnSync(process.execPath, ['scripts/prepare-bundle.mjs'], { cwd: root, stdio: 'inherit' });
if (prep.status !== 0) process.exit(prep.status ?? 1);
runNpm(['pack', '--ignore-scripts', '--pack-destination', dist]);
const expected = `${manifest.name}-${manifest.version}.tgz`;
const full = path.join(dist, expected);
if (!fs.existsSync(full)) throw new Error('npm pack did not create ' + expected);
console.log('\ntarball: ' + full);
