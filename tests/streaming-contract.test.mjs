// Streaming contract guard for the bundled release: the replacement chat UI
// must keep DSH's live assistant stream fold byte-identical to official
// 0.2.1-rc.2, and client module dependencies must reference the bundled
// replacement UI modules rather than the disabled official rows.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

const OFFICIAL_ASSISTANT_REGION_SHA256 = 'bc6ea9272bc0b933da905e773712b3823f06e6a6641e846df5ed0bf4bab540ac';
const chat = read('vendor/dsh-tree-session-ui-chat/lib/client.js');
const regionStart = chat.indexOf('//#region lib/types/client/conversation-nodes/assistant.js');
assert.ok(regionStart >= 0, 'assistant streaming region marker missing');
const regionEnd = chat.indexOf('//#endregion', regionStart);
assert.ok(regionEnd > regionStart, 'assistant streaming region end marker missing');
assert.equal(
  sha256(chat.slice(regionStart, regionEnd + '//#endregion'.length)),
  OFFICIAL_ASSISTANT_REGION_SHA256,
  'assistant live-stream fold region changed; keep it identical to official DSH 0.2.1-rc.2',
);

const expectNoOfficialUi = (name, inject) => {
  assert.ok(!inject.includes('@deepseek-ai/dsh-client-ui-conversation'), `${name} injects disabled official conversation module`);
  assert.ok(!inject.includes('@deepseek-ai/dsh-client-ui-workspace'), `${name} injects disabled official workspace module`);
};
const rootManifest = JSON.parse(read('package.json'));
expectNoOfficialUi('dsh-tree-session', rootManifest.dsh?.client?.inject ?? []);
assert.ok(rootManifest.dsh.client.inject.includes('dsh-tree-session-ui-conversation'));
assert.ok(rootManifest.dsh.client.inject.includes('dsh-tree-session-ui-workspace'));
for (const [name, expected] of [
  ['dsh-tree-session-ui-chat', ['dsh-tree-session-ui-conversation', 'dsh-tree-session-ui-workspace']],
  ['dsh-tree-session-ui-conversation', ['dsh-tree-session-ui-workspace']],
  ['dsh-tree-session-ui-workspace', ['dsh-tree-session-ui-conversation']],
]) {
  const manifest = JSON.parse(read(`vendor/${name}/package.json`));
  const inject = manifest.dsh?.client?.inject ?? [];
  expectNoOfficialUi(name, inject);
  for (const dep of expected) assert.ok(inject.includes(dep), `${name} misses client dependency ${dep}`);
}

const treeClient = read('lib/client.js');
assert.ok(treeClient.includes('refreshTreeIndex(ctx, false);'), 'tree startup must not force session-list refresh');
assert.ok(!/installGlobalHook\(ctx\);\s*refreshTreeIndex\(ctx, true\);/.test(treeClient), 'startup session refresh regressed');
assert.ok(treeClient.includes('document.visibilityState === "hidden"'), 'hidden-tab index polling guard missing');

console.log('STREAMING CONTRACT OK');
