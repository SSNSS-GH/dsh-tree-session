#!/usr/bin/env node
// Stage vendored runtime packages into node_modules so npm pack/publish can
// include them as bundledDependencies. The published tarball is self-contained:
// users install one package, dsh-tree-session, and DSH resolves the bundled
// replacement plugins from the npm package's nested node_modules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const bundled = Array.isArray(manifest.bundledDependencies) ? manifest.bundledDependencies : [];
if (bundled.length === 0) throw new Error('package.json has no bundledDependencies');
const modulesDir = path.join(root, 'node_modules');
fs.mkdirSync(modulesDir, { recursive: true });

const summary = [];
for (const name of bundled) {
  const expected = manifest.dependencies?.[name];
  if (typeof expected !== 'string') throw new Error(`bundled dependency ${name} is missing from dependencies`);
  const src = path.join(root, 'vendor', name);
  const manifestPath = path.join(src, 'package.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`missing vendored package: ${src}`);
  const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (pkg.name !== name) throw new Error(`vendored package ${name} declares name ${pkg.name}`);
  if (pkg.version !== expected) throw new Error(`vendored package ${name} version ${pkg.version} does not match dependency ${expected}`);
  if (!fs.existsSync(path.join(src, 'lib', 'index.js'))) throw new Error(`vendored package ${name} has no lib/index.js`);
  if (pkg.dsh?.client !== undefined && !fs.existsSync(path.join(src, 'lib', 'client.js'))) {
    throw new Error(`vendored package ${name} declares dsh.client but has no lib/client.js`);
  }
  const dest = path.join(modulesDir, name);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true });
  summary.push(`${name}@${pkg.version}`);
}
console.log('staged bundled packages: ' + summary.join(', '));
