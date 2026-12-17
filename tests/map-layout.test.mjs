import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const start = source.indexOf('    const MAP_PAD = 36;');
const end = source.indexOf('    function statusText(status) {');
assert.ok(start >= 0 && end > start, 'layout section markers present');
const computeMapLayout = new Function(source.slice(start, end) + '\nreturn computeMapLayout;')();

function makeSnapshot({ rootTurns = 6, agents = 10, branches = 8 } = {}) {
  const nodes = [{ nodeId: 'root', kind: 'root', parentNodeId: null, anchor: null, createdAt: 0 }];
  const cards = [];
  const edges = [];
  const edgeSeen = new Set();
  const addEdge = (sourceCardId, targetCardId, kind) => {
    const edgeId = `${kind}:${sourceCardId}->${targetCardId}`;
    if (edgeSeen.has(edgeId)) return;
    edgeSeen.add(edgeId);
    edges.push({ edgeId, sourceCardId, targetCardId, kind });
  };
  for (let turn = 1; turn <= rootTurns; turn++) {
    const cardId = `root::t:${turn}`;
    cards.push({ cardId, cardType: 'turn', nodeId: 'root', turn, status: 'ready' });
    if (turn > 1) addEdge(`root::t:${turn - 1}`, cardId, 'sequence');
  }
  for (let index = 1; index <= agents; index++) {
    const nodeId = `agent-${index}`;
    const anchorTurn = 1 + (index % rootTurns);
    nodes.push({ nodeId, kind: 'subagent', parentNodeId: 'root', anchor: { turn: anchorTurn }, createdAt: index });
    cards.push({ cardId: `${nodeId}::agent`, cardType: 'agent', nodeId, status: index % 3 === 0 ? 'running' : 'ready' });
    addEdge(`root::t:${anchorTurn}`, `${nodeId}::agent`, 'child-dashed');
    if (index % 2 === 0) {
      cards.push({ cardId: `${nodeId}::t:1`, cardType: 'turn', nodeId, turn: 1, status: 'running' });
      addEdge(`${nodeId}::agent`, `${nodeId}::t:1`, 'sequence');
    }
    if (index <= 4) {
      const nestedId = `nested-${index}`;
      nodes.push({ nodeId: nestedId, kind: 'subagent', parentNodeId: nodeId, anchor: { turn: 1 }, createdAt: index + 100 });
      cards.push({ cardId: `${nestedId}::agent`, cardType: 'agent', nodeId: nestedId, status: 'running' });
      addEdge(`${nodeId}::agent`, `${nestedId}::agent`, 'child-dashed');
      if (index % 2 === 1) {
        cards.push({ cardId: `${nestedId}::t:1`, cardType: 'turn', nodeId: nestedId, turn: 1, status: 'running' });
        addEdge(`${nestedId}::agent`, `${nestedId}::t:1`, 'sequence');
      }
    }
  }
  for (let index = 1; index <= branches; index++) {
    const nodeId = `branch-${index}`;
    const anchorTurn = 1 + (index % rootTurns);
    nodes.push({ nodeId, kind: 'branch', parentNodeId: 'root', anchor: { turn: anchorTurn }, ordinal: index, createdAt: index });
    if (index % 2 === 0) {
      cards.push({ cardId: `${nodeId}::empty`, cardType: 'branch-empty', nodeId, status: 'empty' });
      addEdge(`root::t:${anchorTurn}`, `${nodeId}::empty`, 'branch');
    } else {
      cards.push({ cardId: `${nodeId}::t:1`, cardType: 'turn', nodeId, turn: 1, status: 'ready' });
      addEdge(`root::t:${anchorTurn}`, `${nodeId}::t:1`, 'branch');
      if (index % 3 === 0) {
        cards.push({ cardId: `${nodeId}::t:2`, cardType: 'turn', nodeId, turn: 2, status: 'ready' });
        addEdge(`${nodeId}::t:1`, `${nodeId}::t:2`, 'sequence');
      }
    }
  }
  // Branch under a subagent and a child-session under that branch.
  nodes.push({ nodeId: 'branch-under-agent', kind: 'branch', parentNodeId: 'agent-2', anchor: { turn: 1 }, ordinal: 99, createdAt: 999 });
  cards.push({ cardId: 'branch-under-agent::t:1', cardType: 'turn', nodeId: 'branch-under-agent', turn: 1, status: 'ready' });
  addEdge('agent-2::agent', 'branch-under-agent::t:1', 'branch');
  nodes.push({ nodeId: 'child-under-branch', kind: 'child-session', parentNodeId: 'branch-under-agent', anchor: { turn: 1 }, createdAt: 1000 });
  cards.push({ cardId: 'child-under-branch::agent', cardType: 'agent', nodeId: 'child-under-branch', status: 'ready' });
  addEdge('branch-under-agent::t:1', 'child-under-branch::agent', 'child-dashed');
  return { nodes, cards, edges };
}

function assertNoOverlap(snapshot, label) {
  const layout = computeMapLayout(snapshot);
  assert.equal(layout.positions.size, snapshot.cards.length, `${label}: every card was positioned`);
  const rects = [...layout.positions.values()];
  for (const rect of rects) {
    assert.ok(Number.isFinite(rect.x) && Number.isFinite(rect.y), `${label}: finite position`);
    assert.ok(rect.x >= 0 && rect.y >= 0, `${label}: non-negative position`);
    assert.ok(rect.x + rect.w <= layout.worldW + 1, `${label}: inside world width`);
    assert.ok(rect.y + rect.h <= layout.worldH + 1, `${label}: inside world height`);
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      const separated = a.x + a.w <= b.x + 1 || b.x + b.w <= a.x + 1 || a.y + a.h <= b.y + 1 || b.y + b.h <= a.y + 1;
      assert.ok(separated, `${label}: overlap between ${a.card.cardId} and ${b.card.cardId}: ${JSON.stringify({ a, b })}`);
    }
  }
  const agentCards = snapshot.cards.filter((card) => card.cardType === 'agent').map((card) => layout.positions.get(card.cardId));
  const turnCards = snapshot.cards.filter((card) => card.cardType === 'turn').map((card) => layout.positions.get(card.cardId));
  for (const agent of agentCards) {
    for (const turn of turnCards) {
      const separated = agent.x + agent.w <= turn.x + 1 || turn.x + turn.w <= agent.x + 1 || agent.y + agent.h <= turn.y + 1 || turn.y + turn.h <= agent.y + 1;
      assert.ok(separated, `${label}: agent ${agent.card.cardId} overlaps turn ${turn.card.cardId}`);
    }
  }
  return layout;
}

const small = makeSnapshot({ rootTurns: 4, agents: 8, branches: 6 });
const smallLayout = assertNoOverlap(small, 'small');
const rootX = smallLayout.positions.get('root::t:1').x;
const childX = smallLayout.positions.get('agent-1::agent').x;
assert.ok(childX > rootX, 'child agents sit in a column right of the root');

// Stress shape matching a session with many concurrently spawned subagents and own turns.
const large = makeSnapshot({ rootTurns: 12, agents: 48, branches: 32 });
assert.ok(large.cards.length > 120, 'stress fixture exceeds 120 cards');
assertNoOverlap(large, 'large');

console.log('PASS map layout: collision-free columns for 120+ cards, sibling and nested agents');
