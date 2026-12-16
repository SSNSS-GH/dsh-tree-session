/**
 * dsh-tree-session-persistence — shared-prefix branch session storage for DSH 0.2.1-rc.2.
 *
 * Non-seeded sessions keep using the official JSONL backend unchanged. A newly
 * created seeded session with a non-zero inherited prefix (`inheritedEventCount`)
 * is stored in a separate tree store that persists ONLY its own suffix events;
 * reads reconstruct the logical log by walking parentSession links and
 * prepending the immutable prefix from the parent chain.
 *
 * This is a plugin-level persistence backend for DSH 0.2.1: it reuses a local
 * copy of the official JSONL backend (jsonl-base.js, export-only fork of
 * @deepseek-ai/dsh-session-persistence-jsonl 0.2.1-rc.2) and is mounted as
 * `sessionPersistence` in place of the official JSONL row.
 */
import z from "@deepseek-ai/schemastery";
import { JsonlSessionPersistence, JsonlBackendTracker, JsonlCompressionSchema } from "./jsonl-base.js";
import {
  SessionAlreadyExistsError,
  SessionHandleClosedError,
  SessionPersistenceCorruptionError,
  SessionPersistenceNotFoundError,
  SessionPersistenceRevision,
  SessionReadOnlyError,
  assertContiguous,
  materializeAppendBatch,
  materializeCreateHeader,
  validateStoredEvents,
} from "@deepseek-ai/dsh-session-persistence";
import { Session, SessionId, SessionLogOffset } from "@deepseek-ai/dsh-session";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, stat, truncate } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const TREE_STORE_VERSION = 1;
const TREE_FILE_SUFFIX = ".jsonl";
const LIVE_WRITE_BATCH_MAX_DELAY_MS = 200;

/** Encode one arbitrary id into a single safe path segment (injective over UTF-16). */
function encodeSegment(raw) {
  if (raw.length === 0) throw new Error("cannot encode an empty path segment");
  if (raw === ".") return "~002E";
  if (raw === "..") return "~002E~002E";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) out += ch;
    else out += "~" + code.toString(16).toUpperCase().padStart(4, "0");
  }
  return out;
}

/** Deterministic JSON encoding used for prefix equality and content hashing. */
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((key) => JSON.stringify(key) + ":" + stableStringify(value[key])).join(",") + "}";
}

function hashPrefix(events) {
  return createHash("sha256").update(stableStringify(events)).digest("hex");
}

/** Deep-freeze one acyclic JSON event graph without recursion. */
function deepFreeze(value) {
  const pending = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === null || typeof current !== "object") continue;
    if (Object.isFrozen(current)) continue;
    Object.freeze(current);
    for (const key in current) {
      const child = current[key];
      if (child !== null && typeof child === "object") pending.push(child);
    }
  }
  return value;
}

function freezeEventList(events) {
  for (const event of events) deepFreeze(event);
  Object.freeze(events);
  return events;
}

function abortError(signal) {
  return signal.reason instanceof Error ? signal.reason : new Error("tree persistence operation aborted", { cause: signal.reason });
}

function treeFileRevision(identity) {
  return SessionPersistenceRevision(["tree", identity.dev, identity.ino, identity.size, identity.mtimeNs, identity.ctimeNs].join(":"));
}

function isENOENT(error) {
  return error?.code === "ENOENT";
}

function corruption(id, message, cause) {
  return new SessionPersistenceCorruptionError(`tree session "${id}": ${message}`, cause === undefined ? undefined : { cause });
}

/**
 * One open channel onto a tree-branch session. It behaves like the JSONL write
 * handle for the logical full log (prefix + own suffix) but persists only the
 * suffix rows. Create handles start at logical cursor 0 and receive the full
 * seed batch from the AgentLoop; events below `inheritedEventCount` are verified
 * against the parent prefix and dropped from storage.
 */
class TreeBranchSessionHandle {
  constructor(backend, id, header, access, state) {
    this.backend = backend;
    this.id = id;
    this.header = header;
    this.access = access;
    this.state = state;
    this.chain = Promise.resolve();
    this.closing = undefined;
    this.observedLength = 0;
    this.buffered = [];
    this.batchTimer = undefined;
    this.drainPaused = false;
    this.draining = undefined;
  }

  get inheritedEventCount() {
    return this.state.inheritedEventCount;
  }

  assertOpen(operation) {
    if (this.closing !== undefined) throw new SessionHandleClosedError(this.id, operation);
  }

  enqueueChain(op) {
    const next = this.chain.then(op);
    this.chain = next.catch(() => {});
    return next;
  }

  run(operation, op) {
    this.assertOpen(operation);
    return this.enqueueChain(async () => {
      this.assertOpen(operation);
      return op();
    });
  }

  fullEvents() {
    if (this.state.fullCache === undefined) {
      this.state.fullCache = freezeEventList([...this.state.parentPrefix, ...this.state.ownEvents]);
    }
    return this.state.fullCache;
  }

  async read(offset = 0, length = Number.MAX_SAFE_INTEGER, options) {
    this.assertOpen("read");
    if (!Number.isSafeInteger(offset) || offset < 0) throw new TypeError(`read offset must be a non-negative safe integer, got ${String(offset)}`);
    if (!Number.isSafeInteger(length) || length < 0) throw new TypeError(`read length must be a non-negative safe integer, got ${String(length)}`);
    options?.signal?.throwIfAborted();
    let events;
    if (this.access === "write") {
      if (!this.state.materialized || !this.state.hasAppended) {
        return { eventState: "detached", events: [] };
      }
      events = this.fullEvents();
    } else {
      const stored = await this.backend.readLogicalSession(this.id, options?.signal);
      if (stored === undefined) throw new SessionPersistenceNotFoundError(this.id);
      if (stored.pending === true) return { eventState: "detached", events: [] };
      events = stored.events;
    }
    if (events.length < this.observedLength) {
      throw new Error(`session "${this.id}": stored log shrank below a previously observed prefix (${events.length} < ${this.observedLength})`);
    }
    this.observedLength = Math.max(this.observedLength, events.length);
    return { eventState: "shared-frozen", events: events.slice(offset, offset + length) };
  }

  async append(events, options) {
    this.assertOpen("append");
    if (this.access !== "write") throw new SessionReadOnlyError(this.id, "append");
    const batch = materializeAppendBatch(events);
    if (batch.length === 0) return;
    options?.signal?.throwIfAborted();
    return this.run("append", async () => {
      options?.signal?.throwIfAborted();
      await this.appendInternal(batch);
    });
  }

  /** Shared durable-append body for explicit appends and live routed drains. */
  async appendInternal(batch) {
    if (this.access !== "write") throw new SessionReadOnlyError(this.id, "append");
    if (batch.length === 0) return;
    const cursor = this.state.cursor;
    assertContiguous(this.id, batch, cursor);
    let ownToStore;
    if (!this.state.hasAppended) {
      const cut = this.state.inheritedEventCount;
      if (cursor === 0 && cut > 0) {
        if (batch.length < cut) {
          throw new Error(`session "${this.id}": first append must include the full inherited prefix (${cut} events), got ${batch.length}`);
        }
        const incomingPrefix = batch.slice(0, cut);
        if (hashPrefix(incomingPrefix) !== this.state.prefixHash) {
          throw corruption(this.id, "first append inherited prefix does not match the parent prefix captured at create");
        }
        ownToStore = batch.slice(cut);
      } else {
        ownToStore = batch;
      }
    } else {
      ownToStore = batch;
    }
    if (!this.state.materialized) {
      await this.backend.materializeTreeFile(
        this.header,
        this.state.inheritedEventCount,
        ownToStore,
        this.state.prefixHash,
        this.state.parentSession,
      );
      this.state.materialized = true;
      this.backend.tracker.materialized(this.id);
      this.backend.deltaPending.delete(this.id);
    } else if (ownToStore.length > 0) {
      await this.backend.appendTreeEvents(this.id, ownToStore);
    }
    if (ownToStore.length > 0) {
      const frozen = freezeEventList(ownToStore);
      this.state.ownEvents = freezeEventList([...this.state.ownEvents, ...frozen]);
      this.state.fullCache = undefined;
    }
    this.state.cursor = cursor + batch.length;
    this.state.hasAppended = true;
    this.observedLength = Math.max(this.observedLength, this.state.cursor);
  }

  flush(options) {
    this.assertOpen("flush");
    if (this.access !== "write") return Promise.reject(new SessionReadOnlyError(this.id, "flush"));
    return this.run("flush", async () => {
      options?.signal?.throwIfAborted();
      if (this.state.materialized) return;
      await this.backend.materializeTreeFile(
        this.header,
        this.state.inheritedEventCount,
        [],
        this.state.prefixHash,
        this.state.parentSession,
      );
      this.state.materialized = true;
      this.backend.tracker.materialized(this.id);
      this.backend.deltaPending.delete(this.id);
    });
  }

  enqueueLive(event, reportBackgroundFailure) {
    this.buffered.push(structuredClone(event));
    if (this.batchTimer !== undefined || this.drainPaused) return;
    this.batchTimer = setTimeout(() => {
      this.batchTimer = undefined;
      this.drainLive().catch(reportBackgroundFailure);
    }, LIVE_WRITE_BATCH_MAX_DELAY_MS);
  }

  drainLive() {
    return this.draining ??= this.drainBuffered().finally(() => {
      this.draining = undefined;
    });
  }

  async drainBuffered() {
    if (this.batchTimer !== undefined) {
      clearTimeout(this.batchTimer);
      this.batchTimer = undefined;
    }
    this.drainPaused = false;
    while (this.buffered.length > 0) await this.enqueueChain(async () => {
      const batch = this.buffered.splice(0);
      try {
        await this.appendInternal(materializeAppendBatch(batch));
      } catch (error) {
        this.buffered = batch.concat(this.buffered);
        this.drainPaused = true;
        throw error;
      }
    });
  }

  close() {
    return this.closing ??= (async () => {
      let drainFailure;
      for (;;) {
        try {
          await this.drainLive();
        } catch (error) {
          drainFailure = error;
          break;
        }
        await this.chain;
        if (this.buffered.length === 0) break;
      }
      await this.chain;
      const failures = [];
      if (drainFailure !== undefined) failures.push(drainFailure instanceof Error ? drainFailure : new Error(String(drainFailure)));
      this.backend.releaseHandle(this, this.state.materialized);
      if (failures.length > 0) throw failures[0];
    })();
  }

  [Symbol.asyncDispose]() {
    return this.close();
  }
}

/**
 * Persistence backend combining official JSONL storage (whole-log sessions)
 * with a suffix-only tree store (newly created seeded branches).
 */
class TreeSessionPersistence extends JsonlSessionPersistence {
  treeRoot;
  name = "dsh-tree-session-persistence";
  deltaPending = new Map();

  constructor(ctx, config, tracker) {
    super(ctx, config, tracker);
    this.treeRoot = resolve(config.treeRoot);
    this.deltaPending = new Map();
  }

  treePath(id) {
    return join(this.treeRoot, encodeSegment(id) + TREE_FILE_SUFFIX);
  }

  async hasTreeFile(id) {
    try {
      await stat(this.treePath(id));
      return true;
    } catch (error) {
      if (isENOENT(error)) return false;
      throw error;
    }
  }

  async ensureTreeRoot() {
    await mkdir(this.treeRoot, { recursive: true });
  }

  /** Parse one tree-store file; complete lines only, torn tail ignored and reported. */
  async readTreeFile(id, signal) {
    const path = this.treePath(id);
    signal?.throwIfAborted();
    let buffer;
    let identity;
    try {
      [buffer, identity] = await Promise.all([readFile(path), stat(path, { bigint: true })]);
    } catch (error) {
      if (isENOENT(error)) throw new SessionPersistenceNotFoundError(id);
      throw error;
    }
    signal?.throwIfAborted();
    let lastNewline = -1;
    for (let i = buffer.length - 1; i >= 0; i--) {
      if (buffer[i] === 10) {
        lastNewline = i;
        break;
      }
    }
    if (lastNewline < 0) throw corruption(id, "tree store file has no complete header line");
    const committedBytes = lastNewline + 1;
    const text = buffer.subarray(0, committedBytes).toString("utf8");
    const lines = text.split("\n");
    lines.pop();
    let headerRecord;
    try {
      headerRecord = JSON.parse(lines[0]);
    } catch (cause) {
      throw corruption(id, "tree store header line is not valid JSON", cause);
    }
    if (typeof headerRecord !== "object" || headerRecord === null || Array.isArray(headerRecord) || headerRecord.type !== "tree-session" || headerRecord.version !== TREE_STORE_VERSION || typeof headerRecord.header !== "object" || headerRecord.header === null || headerRecord.header.id !== id || !Number.isSafeInteger(headerRecord.inheritedEventCount) || headerRecord.inheritedEventCount <= 0 || typeof headerRecord.parentSession !== "string") {
      throw corruption(id, "tree store header record is malformed");
    }
    const ownEvents = [];
    for (let index = 1; index < lines.length; index++) {
      if (lines[index].length === 0) continue;
      let event;
      try {
        event = JSON.parse(lines[index]);
      } catch (cause) {
        throw corruption(id, `tree store event row ${index} is not valid JSON`, cause);
      }
      if (typeof event !== "object" || event === null || Array.isArray(event)) throw corruption(id, `tree store event row ${index} is not an object`);
      ownEvents.push(event);
    }
    return {
      header: headerRecord.header,
      inheritedEventCount: SessionLogOffset(headerRecord.inheritedEventCount),
      parentSession: headerRecord.parentSession,
      prefixHash: typeof headerRecord.prefixHash === "string" ? headerRecord.prefixHash : undefined,
      ownEvents,
      revision: treeFileRevision(identity),
      sizeBytes: Number(identity.size),
      tornTruncateTo: committedBytes < buffer.length ? committedBytes : undefined,
    };
  }

  /** Read only the header line of a tree-store file for list()/stat(). */
  async readTreeHeader(id, signal) {
    const path = this.treePath(id);
    signal?.throwIfAborted();
    let buffer;
    let identity;
    try {
      [buffer, identity] = await Promise.all([readFile(path), stat(path, { bigint: true })]);
    } catch (error) {
      if (isENOENT(error)) return undefined;
      throw error;
    }
    const newline = buffer.indexOf(10);
    if (newline < 0) throw corruption(id, "tree store file has no complete header line");
    let record;
    try {
      record = JSON.parse(buffer.subarray(0, newline).toString("utf8"));
    } catch (cause) {
      throw corruption(id, "tree store header line is not valid JSON", cause);
    }
    if (typeof record !== "object" || record === null || record.type !== "tree-session" || record.version !== TREE_STORE_VERSION || typeof record.header !== "object" || record.header === null || record.header.id !== id || !Number.isSafeInteger(record.inheritedEventCount) || record.inheritedEventCount <= 0) {
      throw corruption(id, "tree store header record is malformed");
    }
    return { header: record.header, revision: treeFileRevision(identity), sizeBytes: Number(identity.size) };
  }

  async listTreeSnapshots(signal) {
    let entries;
    try {
      entries = await readdir(this.treeRoot, { withFileTypes: true });
    } catch (error) {
      if (isENOENT(error)) return [];
      throw error;
    }
    const snapshots = [];
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (!entry.isFile() || !entry.name.endsWith(TREE_FILE_SUFFIX)) continue;
      const path = join(this.treeRoot, entry.name);
      let buffer;
      let identity;
      try {
        [buffer, identity] = await Promise.all([readFile(path), stat(path, { bigint: true })]);
      } catch (error) {
        if (isENOENT(error)) continue;
        throw error;
      }
      const newline = buffer.indexOf(10);
      if (newline < 0) continue;
      let record;
      try {
        record = JSON.parse(buffer.subarray(0, newline).toString("utf8"));
      } catch {
        continue;
      }
      if (typeof record !== "object" || record === null || record.type !== "tree-session" || record.version !== TREE_STORE_VERSION || typeof record.header !== "object" || record.header === null) continue;
      snapshots.push({ header: record.header, revision: treeFileRevision(identity), sizeBytes: Number(identity.size), formatStatus: "current" });
    }
    return snapshots;
  }

  async listTreeDeltaIds() {
    // Discovery reads each header record directly so encoded file names are
    // never re-encoded; corrupt files stay visible to explicit reads, not to
    // discovery.
    let snapshots = [];
    try {
      snapshots = await this.listTreeSnapshots();
    } catch (error) {
      if (!isENOENT(error)) throw error;
    }
    const ids = [];
    for (const snapshot of snapshots) {
      const id = snapshot?.header?.id;
      if (typeof id === "string" && id.length > 0 && !ids.includes(id)) ids.push(id);
    }
    for (const id of this.deltaPending.keys()) if (!ids.includes(id)) ids.push(id);
    return ids;
  }

  async isTreeDelta(id) {
    return this.deltaPending.has(id) || await this.hasTreeFile(id);
  }

  /** Reconstruct the full logical log for one session, resolving delta parent chains. */
  async readLogicalSession(id, signal, visited = new Set()) {
    signal?.throwIfAborted();
    if (visited.has(id)) throw corruption(id, "cycle detected in tree parent chain");
    const nextVisited = new Set(visited);
    nextVisited.add(id);
    const pending = this.deltaPending.get(id);
    if (pending !== undefined) {
      return {
        status: "pending",
        pending: true,
        meta: pending.header,
        inheritedEventCount: pending.inheritedEventCount,
        events: freezeEventList([]),
        revision: undefined,
      };
    }
    if (await this.hasTreeFile(id)) {
      const file = await this.readTreeFile(id, signal);
      signal?.throwIfAborted();
      let parent;
      try {
        parent = await this.readLogicalSession(file.parentSession, signal, nextVisited);
      } catch (error) {
        if (error instanceof SessionPersistenceCorruptionError) throw error;
        throw corruption(id, `parent session "${file.parentSession}" could not be read: ${String(error)}`, error);
      }
      if (parent === undefined) {
        throw corruption(id, `parent session "${file.parentSession}" is missing (need ${file.inheritedEventCount} inherited events)`);
      }
      if (parent.events.length < file.inheritedEventCount) {
        throw corruption(id, `parent session "${file.parentSession}" has ${parent.events.length} events, fewer than inheritedEventCount ${file.inheritedEventCount}`);
      }
      const prefix = parent.events.slice(0, file.inheritedEventCount);
      if (file.prefixHash !== undefined && hashPrefix(prefix) !== file.prefixHash) {
        throw corruption(id, "inherited parent prefix hash mismatch");
      }
      for (let index = 0; index < file.ownEvents.length; index++) {
        if (file.ownEvents[index].seq !== file.inheritedEventCount + index) {
          throw corruption(id, `own event row ${index} has seq ${String(file.ownEvents[index].seq)}, expected ${file.inheritedEventCount + index}`);
        }
      }
      const combined = [...prefix, ...file.ownEvents];
      const location = { kind: "jsonl", path: this.treePath(id) };
      let validated;
      try {
        validated = validateStoredEvents(file.header, combined.slice(), location);
      } catch (error) {
        if (error instanceof SessionPersistenceCorruptionError) throw error;
        throw corruption(id, `stored events failed validation: ${String(error)}`, error);
      }
      try {
        Session.fromRestore(SessionId(id), validated, file.header, SessionLogOffset(file.inheritedEventCount), "detached");
      } catch (error) {
        throw corruption(id, `log failed session validation: ${String(error)}`, error);
      }
      const frozen = freezeEventList(validated);
      return {
        status: "current",
        pending: false,
        meta: file.header,
        eventState: "shared-frozen",
        events: frozen,
        inheritedEventCount: SessionLogOffset(file.inheritedEventCount),
        parentPrefix: freezeEventList(prefix),
        ownEvents: freezeEventList(file.ownEvents),
        prefixHash: file.prefixHash,
        revision: file.revision,
        tornTruncateTo: file.tornTruncateTo,
        sizeBytes: file.sizeBytes,
      };
    }
    // Whole-log session handled by the official JSONL backend.
    let handle;
    try {
      handle = await super.open(id, "read", signal === undefined ? undefined : { signal });
    } catch (error) {
      if (error instanceof SessionPersistenceNotFoundError) return undefined;
      throw error;
    }
    try {
      const result = await handle.read(0, Number.MAX_SAFE_INTEGER, signal === undefined ? undefined : { signal });
      const cut = handle.inheritedEventCount;
      return {
        status: "current",
        pending: false,
        meta: handle.header,
        eventState: result.eventState,
        events: result.events,
        inheritedEventCount: cut,
        parentPrefix: result.events.slice(0, cut),
        ownEvents: result.events.slice(cut),
        revision: undefined,
      };
    } finally {
      await handle.close();
    }
  }

  /** Make sure the live parent's prefix is durable before capturing it. */
  async prepareParentPrefix(parentId, cut, signal) {
    signal?.throwIfAborted();
    try {
      const sessions = this.ctx.get("sessions");
      const live = sessions?.get?.(parentId);
      if (live !== undefined) await sessions.flush(live);
    } catch (error) {
      this.ctx.logger?.warn?.(`tree-persistence: flushing live parent "${parentId}" failed: ${String(error)}`);
    }
    signal?.throwIfAborted();
    const parent = await this.readLogicalSession(parentId, signal);
    if (parent === undefined) {
      throw corruption(parentId, `parent session "${parentId}" was not found while creating a branch`);
    }
    if (parent.events.length < cut) {
      throw corruption(parentId, `parent session "${parentId}" has ${parent.events.length} durable events, fewer than inheritedEventCount ${cut}`);
    }
    return parent.events.slice(0, cut);
  }

  async create(header, options) {
    options?.signal?.throwIfAborted();
    const snapshot = materializeCreateHeader(header);
    const cut = SessionLogOffset(options?.inheritedEventCount ?? 0);
    if (!snapshot.isSeeded && cut !== 0) throw new TypeError("unseeded session inherited event count must be 0");
    if (snapshot.isSeeded && options?.inheritedEventCount === undefined) throw new TypeError("seeded session header requires an inherited event count");
    if (snapshot.isSeeded && cut > 0 && typeof snapshot.parentSession !== "string") {
      throw new TypeError("seeded branch session requires a parentSession header field");
    }
    // Whole-log sessions stay on the official JSONL backend.
    if (!snapshot.isSeeded || cut === 0) return super.create(snapshot, options);
    options?.signal?.throwIfAborted();
    if (this.tracker.hasPending(snapshot.id) || this.deltaPending.has(snapshot.id) || await this.hasTreeFile(snapshot.id) || await this.findLog(snapshot.id, options?.signal) !== undefined) {
      throw new SessionAlreadyExistsError(snapshot.id);
    }
    options?.signal?.throwIfAborted();
    const prefix = await this.prepareParentPrefix(snapshot.parentSession, cut, options?.signal);
    options?.signal?.throwIfAborted();
    const frozenPrefix = freezeEventList(prefix);
    const prefixHash = hashPrefix(frozenPrefix);
    this.tracker.registerCreated(snapshot, cut);
    this.deltaPending.set(snapshot.id, { header: snapshot, inheritedEventCount: cut });
    const handle = new TreeBranchSessionHandle(this, snapshot.id, snapshot, "write", {
      cursor: 0,
      materialized: false,
      hasAppended: false,
      inheritedEventCount: cut,
      parentPrefix: frozenPrefix,
      ownEvents: freezeEventList([]),
      prefixHash,
      parentSession: snapshot.parentSession,
      fullCache: undefined,
    });
    return this.tracker.adopt(handle);
  }

  async open(id, access, options) {
    options?.signal?.throwIfAborted();
    const pendingDelta = this.deltaPending.get(id);
    const isDelta = pendingDelta !== undefined || await this.hasTreeFile(id);
    if (!isDelta) return super.open(id, access, options);
    if (access === "read") {
      if (pendingDelta !== undefined) {
        return this.tracker.adopt(new TreeBranchSessionHandle(this, id, pendingDelta.header, "read", {
          cursor: 0,
          materialized: false,
          hasAppended: false,
          inheritedEventCount: pendingDelta.inheritedEventCount,
          parentPrefix: freezeEventList([]),
          ownEvents: freezeEventList([]),
          prefixHash: undefined,
          parentSession: pendingDelta.header.parentSession,
          fullCache: undefined,
        }));
      }
      const stored = await this.readLogicalSession(id, options?.signal);
      if (stored === undefined) throw new SessionPersistenceNotFoundError(id);
      return this.tracker.adopt(new TreeBranchSessionHandle(this, id, stored.meta, "read", {
        cursor: stored.events.length,
        materialized: true,
        hasAppended: stored.events.length > 0,
        inheritedEventCount: stored.inheritedEventCount,
        parentPrefix: stored.parentPrefix,
        ownEvents: stored.ownEvents,
        prefixHash: stored.prefixHash,
        parentSession: stored.meta.parentSession,
        fullCache: undefined,
      }));
    }
    this.tracker.claimWrite(id);
    try {
      const stored = await this.readLogicalSession(id, options?.signal);
      if (stored === undefined) throw new SessionPersistenceNotFoundError(id);
      if (stored.tornTruncateTo !== undefined) {
        await this.truncateTreeFile(id, stored.tornTruncateTo);
        stored.tornTruncateTo = undefined;
      }
      options?.signal?.throwIfAborted();
      const handle = new TreeBranchSessionHandle(this, id, stored.meta, "write", {
        cursor: stored.events.length,
        materialized: true,
        hasAppended: true,
        inheritedEventCount: stored.inheritedEventCount,
        parentPrefix: stored.parentPrefix,
        ownEvents: stored.ownEvents,
        prefixHash: stored.prefixHash,
        parentSession: stored.meta.parentSession,
        fullCache: undefined,
      });
      handle.observedLength = stored.events.length;
      return this.tracker.adopt(handle);
    } catch (error) {
      this.tracker.releaseClaim(id);
      throw error;
    }
  }
  async stat(id, options) {
    options?.signal?.throwIfAborted();
    const pending = this.tracker.pendingOf(id);
    if (pending !== undefined) return { header: pending.header, revision: pending.revision, formatStatus: "current" };
    if (await this.hasTreeFile(id)) {
      const info = await this.readTreeHeader(id, options?.signal);
      if (info === undefined) return undefined;
      return { ...info, formatStatus: "current" };
    }
    return super.stat(id, options);
  }

  async list(options) {
    const base = await super.list(options);
    const byId = new Map(base.map((snapshot) => [snapshot.header.id, snapshot]));
    for (const snapshot of await this.listTreeSnapshots(options?.signal)) byId.set(snapshot.header.id, snapshot);
    return [...byId.values()];
  }

  releaseHandle(handle, materialized) {
    this.deltaPending.delete(handle.id);
    return super.releaseHandle(handle, materialized);
  }

  /** Atomically materialize a tree-store header + own suffix rows. */
  async materializeTreeFile(header, inheritedEventCount, ownEvents, prefixHash, parentSession) {
    await this.ensureTreeRoot();
    const id = header.id;
    const path = this.treePath(id);
    if (await this.hasTreeFile(id)) throw new SessionAlreadyExistsError(id);
    const record = {
      type: "tree-session",
      version: TREE_STORE_VERSION,
      header,
      inheritedEventCount,
      parentSession: parentSession ?? header.parentSession,
      ...prefixHash === undefined ? {} : { prefixHash },
    };
    const lines = [JSON.stringify(record)];
    for (const event of ownEvents) lines.push(JSON.stringify(event));
    const content = lines.join("\n") + "\n";
    const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    let handle;
    try {
      handle = await open(tmp, "wx", 384);
      await handle.writeFile(content);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(tmp, path);
    } catch (error) {
      try {
        await handle?.close();
      } catch {}
      await rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  /** Append own suffix event rows to an existing tree-store file. */
  async appendTreeEvents(id, events) {
    const path = this.treePath(id);
    const body = events.map((event) => JSON.stringify(event)).join("\n") + "\n";
    const handle = await open(path, "a");
    let closed = false;
    const closeAppendHandle = async () => {
      if (closed) return;
      closed = true;
      await handle.close();
    };
    try {
      const { size: before } = await handle.stat();
      try {
        await handle.writeFile(body);
        await handle.sync();
      } catch (error) {
        try {
          await closeAppendHandle();
          const repair = await open(path, "r+");
          try {
            await repair.truncate(before);
            await repair.sync();
          } finally {
            await repair.close();
          }
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], `failed to roll back tree append to "${path}"`);
        }
        throw error;
      }
    } finally {
      await closeAppendHandle();
    }
  }

  async truncateTreeFile(id, offset) {
    const path = this.treePath(id);
    await truncate(path, offset);
    const handle = await open(path, "r+");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  /** Delete one tree-store branch session after closing any active writer. */
  async removeTreeSession(id) {
    this.deltaPending.delete(id);
    const writer = this.tracker?.writers?.get?.(id);
    if (writer !== null && writer !== undefined && typeof writer.close === "function") {
      try {
        await writer.close();
      } catch {}
    }
    const exists = await this.hasTreeFile(id);
    await rm(this.treePath(id), { force: true });
    this.coldLogMemo?.delete?.(id);
    return exists;
  }

  /** Remove either a tree-delta branch or a whole-log official JSONL session. */
  async removeAnySession(id) {
    this.deltaPending.delete(id);
    const writer = this.tracker?.writers?.get?.(id);
    if (writer !== null && writer !== undefined && typeof writer.close === "function") {
      try {
        await writer.close();
      } catch {}
    }
    if (await this.hasTreeFile(id)) {
      await rm(this.treePath(id), { force: true });
      this.coldLogMemo?.delete?.(id);
      return true;
    }
    let selected;
    try {
      selected = await this.findLog(id);
    } catch {
      selected = undefined;
    }
    if (selected === undefined) {
      this.coldLogMemo?.delete?.(id);
      return false;
    }
    const paths = new Set([selected.sourcePath, selected.currentPath].filter((item) => typeof item === "string"));
    for (const target of paths) {
      try { await rm(target, { force: true }); } catch {}
    }
    if (typeof selected.sourcePath === "string") {
      try { await rm(dirname(selected.sourcePath), { recursive: true, force: true }); } catch {}
    }
    this.coldLogMemo?.delete?.(id);
    return true;
  }
}

/** JSONL/tree persistence plugin label. */
const name = "dsh-tree-session-persistence";
/** Loader schema for the backend root, physical encoding, and tree delta root. */
const Config = z.object({
  root: z.string().required(),
  compression: JsonlCompressionSchema,
  treeRoot: z.string().required(),
});
/**
 * Mount persistence with live routing and handles retained through consumer
 * unloads triggered by removing this provider. Mirrors the official 0.2.1 JSONL
 * plugin lifecycle, with tree branch handles registered in the same tracker.
 */
async function apply(ctx, config) {
  let service;
  ctx.effect(function* () {
    const tracker = new JsonlBackendTracker(name);
    yield tracker.install(ctx);
    service = ctx.plugin({
      name: "dsh-tree-session-persistence-service",
      apply(serviceCtx) {
        new TreeSessionPersistence(serviceCtx, config, tracker);
      },
    });
    yield service.dispose;
  }, "dsh-tree-session-persistence resources");
  await service.await();
}

export { Config, TreeSessionPersistence, apply, name };
