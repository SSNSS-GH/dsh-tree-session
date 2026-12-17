import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('..', import.meta.url);
const workspaceSource = fs.readFileSync(new URL('vendor/dsh-tree-session-ui-workspace/lib/client.js', root), 'utf8');
const treeSource = fs.readFileSync(new URL('lib/client.js', root), 'utf8');

assert.ok(treeSource.includes('forceChat(sessionId) {'), 'tree client exposes forceChat hook');
assert.ok(treeSource.includes('openOfficial(target) {'), 'tree client exposes official navigation debug hook');

// Extract the official UiWorkspaceService.openSession method and exercise it with
// a minimal mock service. Official breadcrumbs / subagent jumps call this with an
// exact target, so it must not rewrite a root session through resolveOpen.
const methodStart = workspaceSource.indexOf('\t\t\topenSession(target) {');
const methodEnd = workspaceSource.indexOf('\n\t\t\topenWorkspace(', methodStart);
assert.ok(methodStart >= 0 && methodEnd > methodStart, 'workspace openSession method found');
const openSession = new Function(`return ({ ${workspaceSource.slice(methodStart, methodEnd)} }).openSession;`)();

const previousHook = globalThis.__DSH_TREE_UI__;
try {
  const forced = [];
  globalThis.__DSH_TREE_UI__ = {
    forceChat(id) { forced.push(id); return true; },
    resolveOpen() { throw new Error('official openSession must not redirect through resolveOpen'); },
    isDirectOpen() { throw new Error('official openSession must not consult isDirectOpen'); },
  };
  let current = 'child-session';
  const replaced = [];
  const service = {
    mainReference: { sessionId: 'child-session' },
    selection: { getSnapshot: () => ({ sessionId: current }) },
    lifetime: { signal: {} },
    replaceMain(target) {
      replaced.push(target);
      current = typeof target === 'string' ? target : target.childSessionId;
      service.mainReference = { sessionId: current };
    },
    openSession,
  };

  service.openSession('root-session');
  assert.deepEqual(replaced, ['root-session'], 'official parent jump opens exact root session');
  assert.equal(current, 'root-session');
  assert.deepEqual(forced, ['root-session'], 'cross-session official jump forces conversation view');

  replaced.length = 0;
  forced.length = 0;
  service.openSession('root-session');
  assert.deepEqual(replaced, ['root-session']);
  assert.deepEqual(forced, [], 'opening the current session does not override its active view');

  replaced.length = 0;
  forced.length = 0;
  const address = { parentSessionId: 'root-session', childSessionId: 'child-2', mode: 'continuable' };
  service.openSession(address);
  assert.equal(replaced[0], address, 'official subagent address is passed through unchanged');
  assert.deepEqual(forced, ['child-2'], 'official subagent jump forces conversation view');

  // Sidebar root clicks are the one place that keeps the tree "resume last
  // session" behavior; official callers must not go through this helper.
  const sidebarStart = workspaceSource.indexOf('\t\t\tconst openSession = (sessionId) => {');
  const sidebarEnd = workspaceSource.indexOf('\n\t\t\t};', sidebarStart);
  assert.ok(sidebarStart >= 0 && sidebarEnd > sidebarStart, 'sidebar openSession helper found');
  const makeSidebarOpen = new Function('uiWorkspace', 'globalThis', workspaceSource.slice(sidebarStart, sidebarEnd + 7) + '\n\t\t\treturn openSession;');
  const opened = [];
  const sidebarOpen = makeSidebarOpen({ openSession(id) { opened.push(id); } }, globalThis);
  globalThis.__DSH_TREE_UI__ = {
    isDirectOpen: () => false,
    resolveOpen: (id) => id === 'root-session' ? 'last-branch' : id,
  };
  sidebarOpen('root-session');
  assert.deepEqual(opened, ['last-branch'], 'sidebar root click still resumes the tree last session');
  assert.ok(workspaceSource.includes('globalThis.__DSH_TREE_UI__?.forceChat?.(next)'), 'official navigation calls forceChat after replaceMain');
} finally {
  if (previousHook === undefined) delete globalThis.__DSH_TREE_UI__;
  else globalThis.__DSH_TREE_UI__ = previousHook;
}

console.log('PASS navigation contract: exact official opens, child/subagent chat view, sidebar resume preserved');
