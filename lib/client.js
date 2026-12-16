window.__ModuleLoader__.load({
  id: "dsh-tree-session",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require("react");
    const h = React.createElement;
    const { useEffect, useMemo, useRef, useState, useSyncExternalStore } = React;
    const PLUGIN_NAME = "dsh-tree-session/client";
    const TREE_VIEW_ID = "tree-map";
    const CHAT_VIEW_ID = "chat";
    let appCtx = null;
    let pendingMainSessionId = null;
    let directOpenSessionId = null;
    let watchGeneration = 0;
    let watchedSessionId = null;
    let indexRefreshTimer = undefined;
    const mapActiveSessions = new Set();
    const mapViewListeners = new Set();

    const CSS = `
.dsh-tree-v1-crumbs{display:flex;align-items:center;gap:5px;min-width:0;max-width:560px;padding:0 4px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-tree-v1-crumbs-label{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;letter-spacing:.02em;margin-right:2px}
.dsh-tree-v1-crumb{flex:none;max-width:128px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);border-radius:999px;padding:2px 9px;cursor:pointer;font:inherit;line-height:18px;transition:background-color .12s,color .12s,border-color .12s}
.dsh-tree-v1-crumb:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-tree-v1-crumb.is-current{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-button-tool-bar-fill,transparent);cursor:default;font-weight:600}
.dsh-tree-v1-crumb-sep{color:var(--dsw-alias-label-tertiary);flex:none}
.dsh-tree-v1-crumb-map{flex:none;border:1px solid var(--dsw-alias-state-business-primary);background:transparent;color:var(--dsw-alias-state-business-primary);border-radius:999px;padding:2px 10px;cursor:pointer;font:inherit;line-height:18px;margin-left:4px}
.dsh-tree-v1-crumb-map:hover{background:var(--dsw-alias-state-business-primary);color:#fff}
.dsh-tree-v1-chooser{margin-top:10px;border:1px solid var(--dsw-alias-border-l2);border-left:3px solid var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.07));border-radius:10px;padding:8px 10px;display:flex;flex-direction:column;gap:7px}
.dsh-tree-v1-chooser-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dsh-tree-v1-chooser-title{font-weight:600;color:var(--dsw-alias-label-secondary);letter-spacing:.01em}
.dsh-tree-v1-chooser-options{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.dsh-tree-v1-option{display:inline-flex;align-items:center;gap:6px;max-width:230px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:4px 9px;background:var(--dsw-specific-input-major,transparent);color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer;line-height:18px;font-family:inherit}
.dsh-tree-v1-option:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid,var(--dsw-alias-interactive-bg-hover))}
.dsh-tree-v1-option:disabled{cursor:default}
.dsh-tree-v1-option.is-selected{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary) inset;color:var(--dsw-alias-state-business-primary);font-weight:600}
.dsh-tree-v1-option.is-current-only{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary);opacity:.92;font-weight:600}
.dsh-tree-v1-option-new{border-style:dashed;color:var(--dsw-alias-state-business-primary);font-weight:600}
.dsh-tree-v1-option-new:hover:not(:disabled){background:rgba(75,139,255,.12)}
.dsh-tree-v1-option-wrap{display:inline-flex;align-items:center;gap:4px;max-width:290px}
.dsh-tree-v1-option-delete{flex:none;border:1px solid rgba(248,81,73,.5);background:transparent;color:#f85149;border-radius:6px;padding:3px 7px;font-size:11px;line-height:16px;font-family:inherit;cursor:pointer;white-space:nowrap}
.dsh-tree-v1-option-delete:hover:not(:disabled){background:#f85149;color:#fff}
.dsh-tree-v1-option-delete:disabled{opacity:.5;cursor:default}
.dsh-tree-v1-chooser.is-compact{flex-direction:row;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;margin-top:8px;background:transparent}
.dsh-tree-v1-chooser.is-compact .dsh-tree-v1-chooser-head{flex:none;gap:10px}
.dsh-tree-v1-chooser.is-compact .dsh-tree-v1-chooser-options{gap:5px}
.dsh-tree-v1-card-actions{display:inline-flex;align-items:center;gap:4px;flex:none}
.dsh-tree-v1-card-del-btn{flex:none;border:1px solid rgba(248,81,73,.5);background:transparent;color:#f85149;border-radius:6px;padding:1px 7px;font-size:10px;line-height:16px;font-family:inherit;font-weight:600;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s}
.dsh-tree-v1-card-del-btn:hover{background:#f85149;color:#fff}
.dsh-tree-v1-card-del-btn:focus-visible{outline:2px solid #f85149;outline-offset:2px}
.dsh-tree-v1-option-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tree-v1-dot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary)}
.dsh-tree-v1-dot[data-status="running"]{background:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 3px rgba(75,139,255,.2);animation:dsh-tree-v1-pulse 1.2s ease-in-out infinite}
.dsh-tree-v1-dot[data-status="ready"]{background:var(--dsw-alias-state-success-primary,#3fb950)}
.dsh-tree-v1-dot[data-status="failed"],.dsh-tree-v1-dot[data-status="error"]{background:var(--dsw-alias-state-error-primary,#f85149)}
.dsh-tree-v1-dot[data-status="empty"]{background:transparent;border:1px dashed var(--dsw-alias-label-tertiary)}
@keyframes dsh-tree-v1-pulse{0%,100%{opacity:.45}50%{opacity:1}}
.dsh-tree-v1-error{font-size:11px;color:var(--dsw-alias-state-error-primary,#f85149)}
.dsh-tree-v1-map-root{position:relative;width:100%;height:100%;min-height:440px;display:flex;flex-direction:column;overflow:hidden;background-color:var(--dsw-alias-bg-layer-2,transparent);background-image:radial-gradient(circle at 1px 1px,var(--dsw-alias-border-l3,rgba(127,127,127,.22)) 1px,transparent 0);background-size:22px 22px}
.dsh-tree-v1-map-viewport{position:relative;flex:1;overflow:hidden;cursor:grab;min-height:0;user-select:none;-webkit-user-select:none;touch-action:none}
.dsh-tree-v1-map-viewport.is-panning{cursor:grabbing}
.dsh-tree-v1-map-world{position:absolute;left:0;top:0;transform-origin:0 0;user-select:none;-webkit-user-select:none}
.dsh-tree-v1-map-edges{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.dsh-tree-v1-edge-sequence{fill:none;stroke:var(--dsw-alias-border-l2,rgba(127,127,127,.45));stroke-width:2}
.dsh-tree-v1-edge-branch{fill:none;stroke:var(--dsw-alias-state-business-primary,#4b8bff);stroke-width:2.2;opacity:.85;stroke-linecap:round;stroke-linejoin:round}
.dsh-tree-v1-edge-child{fill:none;stroke:var(--dsw-alias-label-tertiary,#8b949e);stroke-width:1.8;stroke-dasharray:6 5;stroke-linecap:round}
.dsh-tree-v1-card{position:absolute;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-1,#fff));border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,.05);padding:10px 12px;display:flex;flex-direction:column;gap:6px;overflow:hidden;cursor:pointer;transition:border-color .12s,box-shadow .12s;color:var(--dsw-alias-label-primary);text-align:left;font-family:inherit;user-select:none;-webkit-user-select:none}
.dsh-tree-v1-card:hover{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 3px 12px rgba(0,0,0,.10)}
.dsh-tree-v1-card.is-current{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary) inset}
.dsh-tree-v1-card.is-dim{opacity:.74}
.dsh-tree-v1-card-turn{border-left:4px solid var(--dsw-alias-border-l2)}
.dsh-tree-v1-card-turn.is-branch{border-left-color:var(--dsw-alias-state-business-primary)}
.dsh-tree-v1-card-agent{border-style:dashed;border-color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.06))}
.dsh-tree-v1-card-empty{border-style:dashed;background:transparent;justify-content:center;cursor:pointer}
.dsh-tree-v1-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--dsw-alias-label-tertiary);flex:none}
.dsh-tree-v1-card-title{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden}
.dsh-tree-v1-card-title-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dsh-tree-v1-chip{font-size:10px;font-weight:700;letter-spacing:.03em;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);flex:none;line-height:16px;white-space:nowrap}
.dsh-tree-v1-chip.branch{background:rgba(75,139,255,.14);color:var(--dsw-alias-state-business-primary,#4b8bff)}
.dsh-tree-v1-chip.subagent{background:rgba(155,123,255,.16);color:#9b7bff}
.dsh-tree-v1-chip.ready{background:rgba(63,185,80,.14);color:#3fb950}
.dsh-tree-v1-chip.running{background:rgba(75,139,255,.14);color:var(--dsw-alias-state-business-primary,#4b8bff)}
.dsh-tree-v1-chip.failed,.dsh-tree-v1-chip.error{background:rgba(248,81,73,.14);color:#f85149}
.dsh-tree-v1-chip.empty{background:transparent;border:1px dashed var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary)}
.dsh-tree-v1-chip.root{background:rgba(127,127,127,.12);color:var(--dsw-alias-label-secondary)}
.dsh-tree-v1-chip.current{background:var(--dsw-alias-state-business-primary,#4b8bff);color:#fff}
.dsh-tree-v1-card-user{font-size:13px;font-weight:600;line-height:19px;color:var(--dsw-alias-label-primary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.dsh-tree-v1-card-assistant{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.dsh-tree-v1-card-label{font-size:13px;font-weight:600;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.dsh-tree-v1-card-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:auto;flex:none;min-height:20px}
.dsh-tree-v1-jump-btn{flex:none;border:1px solid var(--dsw-alias-state-business-primary,#4b8bff);background:transparent;color:var(--dsw-alias-state-business-primary,#4b8bff);border-radius:6px;padding:1px 7px;font-size:10px;line-height:16px;font-family:inherit;font-weight:600;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s}
.dsh-tree-v1-jump-btn:hover{background:var(--dsw-alias-state-business-primary,#4b8bff);color:#fff}
.dsh-tree-v1-jump-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4b8bff);outline-offset:2px}
.dsh-tree-v1-card-sub{font-size:11px;color:var(--dsw-alias-label-tertiary);display:flex;gap:6px;align-items:center;flex-wrap:wrap;overflow:hidden}
.dsh-tree-v1-map-toolbar{position:absolute;top:12px;right:16px;z-index:5;display:flex;gap:4px;align-items:center;background:var(--dsw-specific-input-major,var(--dsw-alias-interactive-bg-hover));border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:4px 6px;box-shadow:0 2px 10px rgba(0,0,0,.08);user-select:none;-webkit-user-select:none}
.dsh-tree-v1-map-btn{border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:7px;min-width:28px;height:26px;padding:0 8px;font-size:12px;cursor:pointer;font-family:inherit}
.dsh-tree-v1-map-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-tree-v1-map-hint{position:absolute;left:16px;bottom:12px;z-index:5;font-size:11px;color:var(--dsw-alias-label-tertiary);background:var(--dsw-specific-input-major,var(--dsw-alias-interactive-bg-hover));border:1px solid var(--dsw-alias-border-l2);padding:4px 8px;border-radius:8px;pointer-events:none;user-select:none;-webkit-user-select:none}
.dsh-tree-v1-map-empty{margin:auto;padding:24px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:13px}
.dsh-tree-v1-tab-label{display:inline-flex;align-items:center;gap:5px}
.dsh-tree-v1-tab-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;margin-left:5px;border-radius:999px;background:#f5a623;color:#1f1300;font-size:11px;font-weight:800;line-height:16px;vertical-align:middle;box-shadow:0 0 0 2px rgba(245,166,35,.28);animation:dsh-tree-v1-tab-qpulse 1.5s ease-in-out infinite}
.dsh-tree-v1-card.is-question{border-color:#f5a623!important;box-shadow:0 0 0 2px rgba(245,166,35,.8),0 0 22px rgba(245,166,35,.35)!important;animation:dsh-tree-v1-cq-pulse 1.6s ease-in-out infinite}
.dsh-tree-v1-chip.question{background:#f5a623;color:#1f1300;font-weight:800}
.dsh-tree-v1-qp-frame{position:absolute;left:50%;bottom:46px;transform:translateX(-50%);z-index:12;width:min(720px,calc(100% - 40px));pointer-events:auto;display:flex;flex-direction:column;gap:5px}
.dsh-tree-v1-qp-card{border:1px solid rgba(245,166,35,.78);border-radius:16px;background:var(--dsw-specific-input-major,#fff);box-shadow:0 12px 40px rgba(0,0,0,.28),0 0 0 3px rgba(245,166,35,.18);color:var(--dsw-alias-label-primary);max-height:56vh;display:flex;flex-direction:column;overflow:hidden}
.dsh-tree-v1-qp-strip{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 14px;background:rgba(245,166,35,.16);color:#b26a00;font-size:12px;font-weight:600;line-height:18px;flex:none}
.dsh-tree-v1-qp-strip-left{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tree-v1-qp-dot{width:8px;height:8px;border-radius:50%;background:#f5a623;flex:none;box-shadow:0 0 0 3px rgba(245,166,35,.25)}
.dsh-tree-v1-qp-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:10px 14px 0 16px;flex:none}
.dsh-tree-v1-qp-heading{min-width:0}
.dsh-tree-v1-qp-eyebrow{font-size:11px;color:var(--dsw-alias-label-tertiary);margin-bottom:3px;line-height:16px}
.dsh-tree-v1-qp-title{margin:0;font-size:15px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary);word-break:break-word}
.dsh-tree-v1-qp-actions{display:flex;gap:4px;flex:none}
.dsh-tree-v1-qp-icon{width:24px;height:24px;border:none;background:transparent;border-radius:999px;color:var(--dsw-alias-label-tertiary);cursor:pointer;font-size:14px;line-height:24px;padding:0;display:grid;place-items:center;font-family:inherit}
.dsh-tree-v1-qp-icon:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-tree-v1-qp-icon:disabled{opacity:.4;cursor:default}
.dsh-tree-v1-qp-body{flex:1;min-height:0;overflow-y:auto;padding:4px 10px 2px;display:flex;flex-direction:column;gap:1px}
.dsh-tree-v1-qp-option{width:100%;display:flex;align-items:flex-start;gap:8px;text-align:left;background:transparent;border:1px solid transparent;border-radius:10px;padding:6px 8px;cursor:pointer;font-family:inherit;color:inherit}
.dsh-tree-v1-qp-option:hover:not(:disabled),.dsh-tree-v1-qp-option.is-selected{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-tree-v1-qp-option.is-selected{border-color:var(--dsw-alias-border-l2)}
.dsh-tree-v1-qp-option:disabled{cursor:default}
.dsh-tree-v1-qp-num{flex:none;width:20px;height:20px;border-radius:6px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600;display:grid;place-items:center;margin-top:2px}
.dsh-tree-v1-qp-check{flex:none;width:16px;height:16px;border:1px solid var(--dsw-alias-border-l4);border-radius:4px;display:grid;place-items:center;margin-top:3px;font-size:11px;color:#1f1300;background:transparent;font-weight:800}
.dsh-tree-v1-qp-check.is-checked{background:#f5a623;border-color:#f5a623}
.dsh-tree-v1-qp-option-main{flex:1;min-width:0}
.dsh-tree-v1-qp-option-line{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
.dsh-tree-v1-qp-option-label{font-size:14px;font-weight:500;line-height:21px}
.dsh-tree-v1-qp-rec{font-size:10px;font-weight:700;background:rgba(245,166,35,.22);color:#b26a00;border-radius:5px;padding:0 5px;line-height:16px}
.dsh-tree-v1-qp-desc{display:block;font-size:12px;color:var(--dsw-alias-label-tertiary);line-height:18px}
.dsh-tree-v1-qp-custom{display:flex;align-items:flex-start;gap:8px;margin:4px 2px 2px;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-module-platform,transparent)}
.dsh-tree-v1-qp-custom textarea{flex:1;min-height:22px;max-height:120px;resize:vertical;border:none;outline:none;background:transparent;color:inherit;font:inherit;font-size:13px;line-height:20px;padding:1px 2px}
.dsh-tree-v1-qp-custom textarea::placeholder{color:var(--dsw-alias-label-caption)}
.dsh-tree-v1-qp-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 12px 9px 14px;flex:none;border-top:1px solid var(--dsw-alias-border-l1)}
.dsh-tree-v1-qp-pager{display:flex;align-items:center;gap:3px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600}
.dsh-tree-v1-qp-progress{padding:0 4px;white-space:nowrap}
.dsh-tree-v1-qp-feedback{flex:1;text-align:right;font-size:11px;color:var(--dsw-alias-state-error-primary);min-height:16px}
.dsh-tree-v1-qp-foot-actions{display:flex;align-items:center;gap:6px;flex:none}
.dsh-tree-v1-qp-btn{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);border-radius:8px;padding:4px 10px;font:inherit;font-size:12px;font-weight:600;cursor:pointer;line-height:18px;white-space:nowrap}
.dsh-tree-v1-qp-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dsh-tree-v1-qp-btn.is-primary{background:#f5a623;border-color:#f5a623;color:#1f1300}
.dsh-tree-v1-qp-btn.is-primary:hover:not(:disabled){background:#f5a623;filter:brightness(1.05)}
.dsh-tree-v1-qp-btn:disabled{opacity:.5;cursor:default}
.dsh-tree-v1-qp-more{font-size:11px;color:#b26a00;background:rgba(245,166,35,.16);border-radius:8px;padding:1px 8px;align-self:flex-end;font-weight:600}
@keyframes dsh-tree-v1-cq-pulse{0%,100%{box-shadow:0 0 0 2px rgba(245,166,35,.75),0 0 14px rgba(245,166,35,.3)}50%{box-shadow:0 0 0 4px rgba(245,166,35,.35),0 0 24px rgba(245,166,35,.55)}}
@keyframes dsh-tree-v1-tab-qpulse{0%,100%{box-shadow:0 0 0 2px rgba(245,166,35,.28);transform:scale(1)}50%{box-shadow:0 0 0 5px rgba(245,166,35,.12);transform:scale(1.08)}}
`;
    function ensureStyle() {
      if (typeof document === "undefined") return;
      const existing = document.querySelector("style[data-dsh-tree-v1]");
      if (existing !== null) {
        if (existing.textContent !== CSS) existing.textContent = CSS;
        return;
      }
      const tag = document.createElement("style");
      tag.dataset.dshTreeV1 = "1";
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }
    const listeners = new Set();
    const hiddenSet = new Set();
    const rootToLastSession = new Map();
    const inflightSnapshots = new Map();
    let indexInflight = null;
    let state = {
      snapshots: Object.create(null),
      questions: [],
      treeIndex: { trees: [], hiddenSessionIds: [], loaded: false },
      errors: Object.create(null),
    };
    function emit() {
      // Publish a fresh snapshot object so useSyncExternalStore subscribers
      // re-render; in-place nested mutations would otherwise keep the same ref.
      state = { ...state };
      for (const listener of [...listeners]) {
        try { listener(); } catch (error) { console.error("[dsh-tree-session] listener", error); }
      }
    }
    function subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
    function getState() { return state; }
    function mapViewActive(sessionId) { return mapActiveSessions.has(String(sessionId)); }
    function subscribeMapView(listener) {
      mapViewListeners.add(listener);
      return () => { mapViewListeners.delete(listener); };
    }
    function setMapViewActive(sessionId, active) {
      const id = String(sessionId ?? "");
      if (id === "") return;
      const changed = active ? !mapActiveSessions.has(id) : mapActiveSessions.has(id);
      if (active) mapActiveSessions.add(id);
      else mapActiveSessions.delete(id);
      if (changed) {
        for (const listener of [...mapViewListeners]) {
          try { listener(); } catch (error) { console.error("[dsh-tree-session] mapView listener", error); }
        }
      }
    }

    async function callTree(method, request) {
      const rpc = appCtx?.connection?.rpc;
      if (!rpc || typeof rpc.call !== "function") throw new Error("treeSession: connection.rpc is unavailable");
      const result = await rpc.call("/api", "treeSession/" + method, { args: { request } });
      if (!result || result.ok !== true) {
        const error = result?.error ?? { code: "tree/transport", message: "treeSession RPC failed" };
        const wrapped = new Error(error.message || error.code || "treeSession RPC failed");
        wrapped.code = error.code;
        wrapped.details = error.details;
        throw wrapped;
      }
      return result.value;
    }

    function currentSessionIdOf(ctx) {
      try {
        const workspace = ctx.uiWorkspace;
        if (workspace !== undefined) {
          const selection = typeof workspace.selection?.getSnapshot === "function" ? workspace.selection.getSnapshot() : undefined;
          if (typeof selection?.sessionId === "string" && selection.sessionId.length > 0) return selection.sessionId;
          if (typeof workspace.mainReference?.sessionId === "string" && workspace.mainReference.sessionId.length > 0) return workspace.mainReference.sessionId;
        }
      } catch {}
      try {
        const snapshot = ctx.sessions?.list?.getSnapshot?.();
        if (typeof snapshot?.current === "string") return snapshot.current;
      } catch {}
      return undefined;
    }

    async function forceChatViewForSession(sessionId, timeoutMs = 1800) {
      if (typeof sessionId !== "string" || sessionId.length === 0) return false;
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        let controller;
        try { controller = globalThis.__DSH_TREE_CONVERSATION_VIEWS__?.get?.(sessionId); } catch {}
        if (typeof controller === "function") {
          try {
            controller(CHAT_VIEW_ID);
            if (pendingMainSessionId === sessionId) pendingMainSessionId = null;
            return true;
          } catch (error) {
            console.warn("[dsh-tree-session] switch to chat view failed:", error);
          }
        }
        if (Date.now() >= deadline) {
          if (pendingMainSessionId === sessionId) pendingMainSessionId = null;
          return false;
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }

    function TreeTabLabel() {
      const treeState = useSyncExternalStore(subscribe, getState, getState);
      const count = Array.isArray(treeState.questions) ? treeState.questions.length : 0;
      return h("span", { className: "dsh-tree-v1-tab-label" },
        "会话地图",
        count > 0 ? h("span", {
          className: "dsh-tree-v1-tab-badge",
          title: count > 1 ? `有 ${count} 个子会话正在提问，点击「会话地图」查看并回答` : "有子会话正在提问，点击「会话地图」查看并回答",
        }, count > 1 ? `!${count}` : "!") : null
      );
    }
    let treeTabLabelElement;
    function treeTabLabel() {
      if (treeTabLabelElement === undefined) treeTabLabelElement = h(TreeTabLabel);
      return treeTabLabelElement;
    }

    function syncQuestionsFromSnapshot(sessionId, snapshot) {
      if (currentSessionIdOf(appCtx) !== sessionId) return;
      state.questions = Array.isArray(snapshot?.pendingQuestions) ? snapshot.pendingQuestions : [];
    }

    function refreshQuestions(ctx, force = false) {
      const current = currentSessionIdOf(ctx);
      if (typeof current !== "string" || current.length === 0) {
        state.questions = [];
        emit();
        return Promise.resolve([]);
      }
      return ensureSnapshot(current, force).then((snapshot) => {
        syncQuestionsFromSnapshot(current, snapshot);
        emit();
        return state.questions;
      });
    }

    function setSnapshot(sessionId, snapshot) {
      state.snapshots = { ...state.snapshots, [sessionId]: snapshot };
      if (snapshot?.tree?.rootSessionId) rootToLastSession.set(snapshot.tree.rootSessionId, sessionId);
      syncQuestionsFromSnapshot(sessionId, snapshot);
      if (state.errors[sessionId] !== undefined) {
        const nextErrors = { ...state.errors };
        delete nextErrors[sessionId];
        state.errors = nextErrors;
      }
      emit();
    }

    function ensureSnapshot(sessionId, force = false) {
      if (!sessionId) return Promise.resolve(undefined);
      if (!force && state.snapshots[sessionId] !== undefined) return Promise.resolve(state.snapshots[sessionId]);
      if (inflightSnapshots.has(sessionId)) return inflightSnapshots.get(sessionId);
      const promise = callTree("readTree", { sessionId })
        .then((snapshot) => { setSnapshot(sessionId, snapshot); return snapshot; })
        .catch((error) => {
          state.errors = { ...state.errors, [sessionId]: error?.message ?? String(error) };
          emit();
          return undefined;
        })
        .finally(() => { inflightSnapshots.delete(sessionId); });
      inflightSnapshots.set(sessionId, promise);
      return promise;
    }

    function refreshTreeIndex(ctx, notifySessions = false) {
      if (indexInflight !== null) return indexInflight;
      indexInflight = callTree("listTrees", {})
        .then((result) => {
          hiddenSet.clear();
          for (const id of result.hiddenSessionIds ?? []) hiddenSet.add(String(id));
          state.treeIndex = {
            trees: result.trees ?? [],
            hiddenSessionIds: result.hiddenSessionIds ?? [],
            loaded: true,
            revision: result.revision,
          };
          emit();
          if (notifySessions && typeof ctx.sessions.refresh === "function") {
            try { Promise.resolve(ctx.sessions.refresh()).catch(() => {}); } catch {}
          }
          return result;
        })
        .catch((error) => {
          console.warn("[dsh-tree-session] listTrees failed:", error);
          state.treeIndex = { ...state.treeIndex, loaded: true, error: error?.message ?? String(error) };
          emit();
          return undefined;
        })
        .finally(() => { indexInflight = null; });
      return indexInflight;
    }

    async function waitForListed(ctx, sessionId, timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        try { if (ctx.sessions.list?.getSnapshot?.().byId?.[sessionId] !== undefined) return true; } catch {}
        if (Date.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    async function openSessionReliably(ctx, target, options = {}) {
      const isAddress = target !== null && typeof target === "object";
      const sessionId = isAddress ? String(target.childSessionId ?? "") : String(target ?? "");
      if (!isAddress) {
        let listed = await waitForListed(ctx, sessionId, 900);
        if (!listed) {
          try { await ctx.sessions.refresh(); } catch {}
          listed = await waitForListed(ctx, sessionId, 350);
        }
      }
      const workspace = ctx.uiWorkspace;
      if (workspace === undefined || typeof workspace.openSession !== "function") {
        throw new Error("uiWorkspace.openSession is unavailable");
      }
      const previousDirectOpen = directOpenSessionId;
      directOpenSessionId = isAddress ? null : sessionId;
      try {
        workspace.openSession(isAddress ? target : sessionId);
      } finally {
        directOpenSessionId = previousDirectOpen;
      }
      if (sessionId !== "") {
        if (options.forceChat === true) {
          pendingMainSessionId = sessionId;
          forceChatViewForSession(sessionId, 1800);
        } else if (options.awaitChat === true) {
          await forceChatViewForSession(sessionId, 1800);
        }
      }
      return sessionId;
    }
    async function afterBranchCreated(ctx, result) {
      try { await refreshTreeIndex(ctx, false); } catch {}
      await openSessionReliably(ctx, result.sessionId, { forceChat: true });
      await ensureSnapshot(result.sessionId, true);
      return result;
    }

    function startTreeWatch(ctx, sessionId) {
      const generation = ++watchGeneration;
      watchedSessionId = typeof sessionId === "string" && sessionId.length > 0 ? sessionId : null;
      if (watchedSessionId === null) {
        state.questions = [];
        emit();
        return;
      }
      (async () => {
        let snapshot = await ensureSnapshot(watchedSessionId, true);
        if (generation !== watchGeneration) return;
        if (snapshot === undefined) {
          state.questions = [];
          emit();
          return;
        }
        let revision = Number.isSafeInteger(snapshot?.tree?.revision) ? snapshot.tree.revision : 0;
        while (generation === watchGeneration) {
          let next;
          try {
            next = await callTree("watchTree", { sessionId: watchedSessionId, afterRevision: revision });
          } catch (error) {
            if (generation !== watchGeneration) return;
            await new Promise((resolve) => setTimeout(resolve, 1200));
            continue;
          }
          if (generation !== watchGeneration) return;
          if (next?.tree) {
            revision = Number.isSafeInteger(next.tree.revision) ? next.tree.revision : revision;
            setSnapshot(watchedSessionId, next);
          }
        }
      })();
    }

    async function forkAtAction(ctx, sessionId, seq) {
      const result = await callTree("createBranch", { sourceSessionId: sessionId, atSeq: seq, empty: true });
      return afterBranchCreated(ctx, result);
    }

    async function forkSessionAction(ctx, sessionId) {
      const result = await callTree("createBranch", { sourceSessionId: sessionId, empty: true });
      return afterBranchCreated(ctx, result);
    }

    async function createBranchFromChoice(ctx, options) {
      const request = {
        sourceSessionId: options.sessionId,
        atSeq: options.atSeq,
        empty: true,
      };
      if (options.parentNodeId) request.parentNodeId = options.parentNodeId;
      if (options.label) request.label = options.label;
      const result = await callTree("createBranch", request);
      return afterBranchCreated(ctx, result);
    }

    async function deleteBranchAction(ctx, options) {
      const result = await callTree("deleteBranch", {
        ...options.nodeId ? { nodeId: options.nodeId } : {},
        ...options.sessionId ? { sessionId: options.sessionId } : {},
      });
      const removed = new Set(result.deletedSessionIds ?? []);
      if (options.targetSessionId) removed.add(options.targetSessionId);
      const nextSnapshots = { ...state.snapshots };
      for (const id of removed) delete nextSnapshots[id];
      state = { ...state, snapshots: nextSnapshots };
      emit();
      await refreshTreeIndex(ctx, true);
      const current = currentSessionIdOf(ctx);
      const currentDeleted = typeof current === "string" && (removed.has(current) || current === options.targetSessionId);
      if (options.fallbackSessionId && (options.currentSessionId === options.targetSessionId || currentDeleted)) {
        pendingMainSessionId = options.fallbackSessionId;
        await openSessionReliably(ctx, options.fallbackSessionId, { forceChat: true });
        await ensureSnapshot(options.fallbackSessionId, true);
      } else if (typeof current === "string" && current.length > 0) {
        await ensureSnapshot(current, true);
      }
      for (const id of Object.keys(state.snapshots)) {
        if (removed.has(id)) continue;
        await ensureSnapshot(id, true);
      }
      const pruned = { ...state.snapshots };
      for (const id of removed) delete pruned[id];
      state = { ...state, snapshots: pruned };
      emit();
      return result;
    }

    async function openNodeSession(ctx, node) {
      if (!node) return;
      if (node.kind === "subagent" || node.origin === "subagent") {
        const parentSessionId = node.parentSessionId;
        try {
          let address;
          try {
            if (typeof ctx.sessions.subagentAddress === "function") address = ctx.sessions.subagentAddress(node.sessionId);
          } catch {}
          if (address === undefined && typeof parentSessionId === "string" && parentSessionId.length > 0) {
            try {
              if (typeof ctx.sessions.refreshProjections === "function") await ctx.sessions.refreshProjections(parentSessionId);
            } catch {}
            try {
              if (typeof ctx.sessions.subagentAddress === "function") address = ctx.sessions.subagentAddress(node.sessionId);
            } catch {}
            if (address === undefined) address = { parentSessionId, childSessionId: node.sessionId, mode: node.mode ?? "unknown" };
          }
          if (address !== undefined) {
            await openSessionReliably(ctx, address, { forceChat: true });
            return;
          }
        } catch (error) {
          console.warn("[dsh-tree-session] open subagent fallback:", error);
        }
      }
      try {
        await openSessionReliably(ctx, node.sessionId, { forceChat: true });
      } catch (error) {
        console.warn("[dsh-tree-session] open session failed:", error);
      }
    }

    function switchView(ctx, actions, viewId, sessionId) {
      if (actions && typeof actions.setView === "function") {
        actions.setView(viewId);
        return;
      }
      const target = typeof sessionId === "string" && sessionId.length > 0 ? sessionId : currentSessionIdOf(ctx);
      const controller = target === undefined ? undefined : globalThis.__DSH_TREE_CONVERSATION_VIEWS__?.get?.(target);
      if (typeof controller === "function") controller(viewId);
    }

    function shortLabel(text, max = 18) {
      const value = String(text ?? "").replace(/\s+/g, " ").trim() || "未命名";
      return value.length > max ? value.slice(0, max - 1) + "…" : value;
    }

    function statusClass(status) {
      if (status === "complete") return "ready";
      return String(status ?? "unknown");
    }

    function installGlobalHook(ctx) {
      globalThis.__DSH_TREE_UI__ = {
        version: 1,
        isHiddenSession(id) { return hiddenSet.has(String(id)); },
        resolveOpen(sessionId) { return rootToLastSession.get(String(sessionId)) ?? sessionId; },
        isDirectOpen(sessionId) { return directOpenSessionId !== null && String(sessionId) === directOpenSessionId; },
        openSession(sessionId) {
          const target = String(sessionId);
          pendingMainSessionId = target;
          openSessionReliably(appCtx, target, { forceChat: true }).catch((error) => console.warn("[dsh-tree-session] openSession", error));
          return true;
        },
        currentSession() {
          return currentSessionIdOf(appCtx) ?? null;
        },
        openView(viewId, sessionId) {
          const target = typeof sessionId === "string" && sessionId.length > 0 ? sessionId : currentSessionIdOf(appCtx);
          const controller = target === undefined ? undefined : globalThis.__DSH_TREE_CONVERSATION_VIEWS__?.get?.(target);
          if (typeof controller !== "function") return false;
          try { controller(String(viewId)); return true; } catch { return false; }
        },
        mapViewActive(sessionId) { return mapViewActive(sessionId); },
        subscribeMapView(listener) { return subscribeMapView(listener); },
        debugState(id) {
          let list = null;
          try {
            const snapshot = appCtx.sessions.list.getSnapshot();
            list = { current: currentSessionIdOf(appCtx) ?? null, count: snapshot.ids?.length ?? 0, listed: typeof id === "string" ? snapshot.byId?.[id] !== undefined : undefined };
          } catch {}
          return {
            list,
            snapshots: Object.keys(state.snapshots),
            errors: state.errors,
            inflight: [...inflightSnapshots.keys()],
            indexLoaded: state.treeIndex.loaded,
            watchedSessionId,
            questions: state.questions.length,
            pendingMainSessionId,
            mapActive: [...mapActiveSessions],
          };
        },
        forkAt(sessionId, seq) { return forkAtAction(ctx, sessionId, seq); },
        forkSession(sessionId) { return forkSessionAction(ctx, sessionId); },
        refreshIndex() { return refreshTreeIndex(ctx, true); },
        watchTree(sessionId) { startTreeWatch(ctx, sessionId ?? currentSessionIdOf(ctx)); },
      };
    }

    function useTreeSnapshot(sessionId) {
      const treeState = useSyncExternalStore(subscribe, getState, getState);
      useEffect(() => {
        if (sessionId) ensureSnapshot(sessionId, false);
      }, [sessionId]);
      return treeState;
    }

    function MainViewForcer(props) {
      const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
      useEffect(() => {
        if (!sessionId || pendingMainSessionId === null || pendingMainSessionId !== sessionId) return undefined;
        let cancelled = false;
        (async () => {
          const deadline = Date.now() + 1800;
          while (!cancelled && Date.now() < deadline) {
            const controller = globalThis.__DSH_TREE_CONVERSATION_VIEWS__?.get?.(sessionId);
            if (typeof controller === "function") {
              try { controller(CHAT_VIEW_ID); } catch (error) { console.warn("[dsh-tree-session] set main view", error); }
              if (pendingMainSessionId === sessionId) pendingMainSessionId = null;
              return;
            }
            await new Promise((resolve) => setTimeout(resolve, 40));
          }
          if (!cancelled && pendingMainSessionId === sessionId) pendingMainSessionId = null;
        })();
        return () => { cancelled = true; };
      }, [sessionId]);
      return null;
    }

    function ForkChooser(props) {
      const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
      const matched = props.matched ?? {};
      const rawTurn = props.turn;
      const turnNumber = Number(matched.turnNumber ?? props.turnNumber ?? (rawTurn !== null && typeof rawTurn === "object" ? rawTurn.turn : rawTurn));
      const seq = Number(matched.seq ?? props.seq);
      const turnClosedByOwner = rawTurn === null || typeof rawTurn !== "object" || rawTurn.status === "closed" || rawTurn.end !== undefined;
      const treeState = useTreeSnapshot(sessionId);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      if (!sessionId || !Number.isFinite(turnNumber)) return null;
      const snapshot = treeState.snapshots[sessionId];
      if (snapshot === undefined) return null;
      const pathIdsForTurn = snapshot.current?.pathNodeIds ?? [];
      const treeTurnCard = (snapshot.cards ?? []).find((card) => card.cardType === "turn"
        && Number(card.turn) === turnNumber
        && (card.sessionId === sessionId || pathIdsForTurn.includes(card.nodeId)));
      const turnClosed = treeTurnCard !== undefined
        ? treeTurnCard.turnEndSeq !== undefined && treeTurnCard.status !== "incomplete"
        : turnClosedByOwner;
      if (!turnClosed) return null;
      const anchorSeq = Number.isFinite(Number(treeTurnCard?.turnEndSeq)) ? Number(treeTurnCard.turnEndSeq) : seq;
      const nodes = snapshot.nodes ?? [];
      const pathIds = snapshot.current?.pathNodeIds ?? [];
      const nodeById = new Map(nodes.map((node) => [node.nodeId, node]));
      const pathNodes = pathIds.map((id) => nodeById.get(id)).filter((node) => node !== undefined);
      const ownerNode = [...pathNodes].reverse().find((node) => Array.isArray(node.ownTurnNumbers) && node.ownTurnNumbers.includes(turnNumber));
      const groupsAtTurn = (snapshot.forkGroups ?? []).filter((candidate) => candidate.anchorTurn === turnNumber);
      let group = ownerNode === undefined ? undefined : groupsAtTurn.find((candidate) => candidate.parentNodeId === ownerNode.nodeId);
      if (group === undefined) group = groupsAtTurn.find((candidate) => (candidate.siblings ?? []).some((sibling) => sibling.isOnPath === true));
      if (group === undefined) group = groupsAtTurn.find((candidate) => pathIds.includes(candidate.parentNodeId));
      if (group === undefined) group = null;
      let siblings;
      let groupParentNodeId = null;
      let groupParentSessionId = null;
      if (group !== null) {
        siblings = group.siblings ?? [];
        groupParentNodeId = group.parentNodeId;
        groupParentSessionId = group.parentSessionId;
      } else {
        const sourceOwner = ownerNode ?? nodeById.get(snapshot.current?.nodeId) ?? pathNodes.at(-1);
        siblings = [{
          nodeId: sourceOwner?.nodeId ?? snapshot.current?.nodeId ?? sessionId,
          sessionId: sourceOwner?.sessionId ?? sessionId,
          label: sourceOwner?.kind === "branch" ? "原路径" : "主路径",
          status: sourceOwner?.status ?? "ready",
          empty: false,
          ordinal: 0,
          isMain: true,
          isOnPath: true,
        }];
      }
      const compact = group === null;
      const handleNewBranch = async () => {
        if (busy || !turnClosed) return;
        setBusy(true);
        setError("");
        try {
          await createBranchFromChoice(appCtx, {
            sessionId,
            atSeq: Number.isFinite(anchorSeq) ? anchorSeq : undefined,
            parentNodeId: groupParentNodeId ?? undefined,
            turnNumber,
          });
        } catch (caught) {
          setError(caught?.message ?? String(caught));
        } finally {
          setBusy(false);
        }
      };
      const handleDelete = async (sibling) => {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
          await deleteBranchAction(appCtx, {
            nodeId: sibling.nodeId,
            sessionId: sibling.sessionId,
            targetSessionId: sibling.sessionId,
            currentSessionId: sessionId,
            fallbackSessionId: groupParentSessionId ?? undefined,
          });
        } catch (caught) {
          setError(caught?.message ?? String(caught));
        } finally {
          setBusy(false);
        }
      };
      const optionNodes = siblings.map((sibling) => {
        const isMain = sibling.isMain === true || sibling.nodeId === groupParentNodeId || (compact && sibling.isMain === true);
        const prefix = isMain ? "⌂ " : "⑂ ";
        const optionButton = h("button", {
          key: sibling.nodeId + ":option",
          type: "button",
          className: "dsh-tree-v1-option" + (sibling.isOnPath ? " is-selected" : "") + (isMain ? " is-main" : ""),
          title: (isMain ? "沿原主路径继续 · " : "分支 · ") + sibling.label + (sibling.empty ? "（空分支）" : ""),
          onClick: () => {
            if (!sibling.isOnPath) {
              try {
                pendingMainSessionId = sibling.sessionId;
                openSessionReliably(appCtx, sibling.sessionId, { forceChat: true }).catch((caught) => console.warn(caught));
              } catch (caught) { console.warn(caught); }
            }
          },
        },
          h("span", { className: "dsh-tree-v1-dot", "data-status": sibling.status }),
          h("span", { className: "dsh-tree-v1-option-label" }, prefix + sibling.label),
          sibling.empty ? h("span", { className: "dsh-tree-v1-chip empty" }, "空") : null,
          sibling.isOnPath ? h("span", { className: "dsh-tree-v1-chip current" }, "当前") : null
        );
        if (isMain || sibling.empty !== true) return optionButton;
        return h("div", { key: sibling.nodeId + ":wrap", className: "dsh-tree-v1-option-wrap" },
          optionButton,
          h("button", {
            type: "button",
            className: "dsh-tree-v1-option-delete",
            title: "删除空分支",
            "aria-label": "删除空分支 " + sibling.label,
            disabled: busy,
            onClick: (event) => {
              event.stopPropagation();
              event.preventDefault();
              handleDelete(sibling);
            },
          }, busy ? "…" : "删除")
        );
      });
      return h("div", { className: "dsh-tree-v1-chooser" + (compact ? " is-compact" : ""), "data-dsh-tree-chooser": String(turnNumber) },
        h("div", { className: "dsh-tree-v1-chooser-head" },
          h("span", { className: "dsh-tree-v1-chooser-title" }, `分叉点 · 第 ${turnNumber} 轮`),
          h("span", null, `共 ${siblings.length} 条路径`)
        ),
        h("div", { className: "dsh-tree-v1-chooser-options" },
          ...optionNodes,
          h("button", {
            type: "button",
            className: "dsh-tree-v1-option dsh-tree-v1-option-new",
            disabled: busy || !turnClosed,
            title: turnClosed ? "从此轮创建新分支" : "本轮完成后可创建分支",
            onClick: handleNewBranch,
          }, busy ? "创建中…" : "+ 新分支")
        ),
        error ? h("div", { className: "dsh-tree-v1-error" }, error) : null
      );
    }

    const MAP_PAD = 36;
    const TURN_W = 340;
    const TURN_H = 150;
    const TURN_GAP = 26;
    const AGENT_W = 230;
    const AGENT_H = 112;
    const AGENT_GAP = 22;
    const EMPTY_W = 260;
    const EMPTY_H = 112;
    const LANE_GAP = 86;

    function computeMapLayout(snapshot) {
      const cards = snapshot.cards ?? [];
      const edges = snapshot.edges ?? [];
      const nodes = snapshot.nodes ?? [];
      const positions = new Map();
      const nodeById = new Map(nodes.map((node) => [node.nodeId, node]));
      const rootNode = nodes.find((node) => node.kind === "root") ?? nodes[0];
      const wOf = (card) => card.cardType === "turn" ? TURN_W : card.cardType === "agent" ? AGENT_W : EMPTY_W;
      const hOf = (card) => card.cardType === "turn" ? TURN_H : card.cardType === "agent" ? AGENT_H : EMPTY_H;
      const chainCards = (nodeId) => cards
        .filter((card) => card.nodeId === nodeId && (card.cardType === "turn" || card.cardType === "branch-empty"))
        .sort((left, right) => (left.turn ?? 0) - (right.turn ?? 0));
      const agentCardByNode = new Map();
      for (const card of cards) if (card.cardType === "agent") agentCardByNode.set(card.nodeId, card);
      const agentChildren = new Map();
      for (const node of nodes) {
        if ((node.kind === "subagent" || node.kind === "child-session") && node.parentNodeId) {
          const list = agentChildren.get(node.parentNodeId) ?? [];
          list.push(node);
          agentChildren.set(node.parentNodeId, list);
        }
      }
      for (const list of agentChildren.values()) {
        list.sort((left, right) => ((left.anchor?.turn ?? 0) - (right.anchor?.turn ?? 0)) || ((left.createdAt ?? 0) - (right.createdAt ?? 0)));
      }
      const branchChildren = new Map();
      for (const node of nodes) {
        if (node.kind === "branch" && node.parentNodeId) {
          const list = branchChildren.get(node.parentNodeId) ?? [];
          list.push(node);
          branchChildren.set(node.parentNodeId, list);
        }
      }
      for (const list of branchChildren.values()) {
        list.sort((left, right) => ((left.anchor?.turn ?? 0) - (right.anchor?.turn ?? 0)) || ((left.ordinal ?? 0) - (right.ordinal ?? 0)) || String(left.nodeId).localeCompare(String(right.nodeId)));
      }
      const laneByNode = new Map();
      if (rootNode) laneByNode.set(rootNode.nodeId, 0);
      let nextLane = 1;
      const laneQueue = rootNode ? [rootNode.nodeId] : [];
      const laneSeen = new Set(laneQueue);
      while (laneQueue.length > 0) {
        const parentId = laneQueue.shift();
        for (const child of branchChildren.get(parentId) ?? []) {
          if (laneSeen.has(child.nodeId)) continue;
          laneSeen.add(child.nodeId);
          laneByNode.set(child.nodeId, nextLane++);
          laneQueue.push(child.nodeId);
        }
      }
      for (const node of nodes) if (node.kind === "branch" && !laneByNode.has(node.nodeId)) laneByNode.set(node.nodeId, nextLane++);
      const laneX = (nodeId) => MAP_PAD + (laneByNode.get(nodeId) ?? 0) * (TURN_W + LANE_GAP);
      const sourceCardOfAgent = new Map();
      const branchSourceCard = new Map();
      for (const edge of edges) {
        if (edge.kind === "child-dashed") sourceCardOfAgent.set(edge.targetCardId, edge.sourceCardId);
        if (edge.kind === "branch") branchSourceCard.set(edge.targetCardId, edge.sourceCardId);
      }
      const positionChain = (nodeId, startY) => {
        const list = chainCards(nodeId);
        const x = laneX(nodeId);
        let y = startY;
        for (const card of list) {
          const w = wOf(card);
          const height = hOf(card);
          positions.set(card.cardId, { x, y, w, h: height, card });
          y += height + TURN_GAP;
        }
        return list;
      };
      const rootCards = rootNode ? positionChain(rootNode.nodeId, MAP_PAD) : [];
      const branchNodes = nodes.filter((node) => node.kind === "branch").sort((left, right) => (laneByNode.get(left.nodeId) ?? 0) - (laneByNode.get(right.nodeId) ?? 0));
      const positionedBranches = new Map();
      for (const node of branchNodes) {
        const firstCard = chainCards(node.nodeId)[0];
        const emptyCard = cards.find((card) => card.nodeId === node.nodeId && card.cardType === "branch-empty");
        const sourceCardId = firstCard ? branchSourceCard.get(firstCard.cardId) : emptyCard ? branchSourceCard.get(emptyCard.cardId) : undefined;
        const sourcePos = sourceCardId ? positions.get(sourceCardId) : undefined;
        const startY = sourcePos ? sourcePos.y + sourcePos.h + 42 : MAP_PAD;
        positionedBranches.set(node.nodeId, positionChain(node.nodeId, startY));
      }
      const positionedAgents = new Set();
      const layoutAgentChildren = (parentNode, parentCards) => {
        const kids = agentChildren.get(parentNode.nodeId) ?? [];
        const usedBySource = new Map();
        for (const kid of kids) {
          if (positionedAgents.has(kid.nodeId)) continue;
          positionedAgents.add(kid.nodeId);
          const agentCard = agentCardByNode.get(kid.nodeId);
          if (!agentCard) continue;
          let sourcePos = positions.get(sourceCardOfAgent.get(agentCard.cardId));
          if (!sourcePos) sourcePos = parentCards.map((card) => positions.get(card.cardId)).filter(Boolean).at(-1);
          if (!sourcePos) sourcePos = { x: MAP_PAD, y: MAP_PAD, w: TURN_W, h: TURN_H };
          const sourceKey = sourcePos.x + ":" + sourcePos.y;
          const ordinal = usedBySource.get(sourceKey) ?? 0;
          usedBySource.set(sourceKey, ordinal + 1);
          const ax = sourcePos.x + sourcePos.w + 96;
          const ay = sourcePos.y + 20 + ordinal * (AGENT_H + AGENT_GAP);
          positions.set(agentCard.cardId, { x: ax, y: ay, w: AGENT_W, h: AGENT_H, card: agentCard });
          const childChain = chainCards(kid.nodeId);
          let cy = ay + AGENT_H + 20;
          for (const card of childChain) {
            positions.set(card.cardId, { x: ax, y: cy, w: wOf(card), h: hOf(card), card });
            cy += hOf(card) + TURN_GAP;
          }
          layoutAgentChildren(kid, childChain.length > 0 ? childChain : [agentCard]);
        }
      };
      if (rootNode) layoutAgentChildren(rootNode, rootCards);
      for (const node of branchNodes) layoutAgentChildren(node, positionedBranches.get(node.nodeId) ?? []);
      for (const node of nodes) {
        if ((node.kind !== "subagent" && node.kind !== "child-session") || positionedAgents.has(node.nodeId)) continue;
        const agentCard = agentCardByNode.get(node.nodeId);
        if (!agentCard) continue;
        positionedAgents.add(node.nodeId);
        const ax = MAP_PAD + 360;
        const ay = MAP_PAD + positionedAgents.size * (AGENT_H + 24);
        positions.set(agentCard.cardId, { x: ax, y: ay, w: AGENT_W, h: AGENT_H, card: agentCard });
        let cy = ay + AGENT_H + 20;
        for (const card of chainCards(node.nodeId)) {
          positions.set(card.cardId, { x: ax, y: cy, w: wOf(card), h: hOf(card), card });
          cy += hOf(card) + TURN_GAP;
        }
      }
      let fallbackY = MAP_PAD;
      for (const pos of positions.values()) fallbackY = Math.max(fallbackY, pos.y + pos.h + 30);
      for (const card of cards) {
        if (positions.has(card.cardId)) continue;
        positions.set(card.cardId, { x: MAP_PAD, y: fallbackY, w: wOf(card), h: hOf(card), card });
        fallbackY += hOf(card) + 20;
      }
      let maxX = MAP_PAD;
      let maxY = MAP_PAD;
      for (const pos of positions.values()) {
        maxX = Math.max(maxX, pos.x + pos.w);
        maxY = Math.max(maxY, pos.y + pos.h);
      }
      const paths = [];
      for (const edge of edges) {
        const sp = positions.get(edge.sourceCardId);
        const tp = positions.get(edge.targetCardId);
        if (!sp || !tp) continue;
        let d;
        if (edge.kind === "sequence") {
          const sx = sp.x + sp.w / 2;
          const sy = sp.y + sp.h;
          const tx = tp.x + tp.w / 2;
          const ty = tp.y;
          d = Math.abs(sx - tx) < 2 ? `M ${sx} ${sy} L ${tx} ${ty}` : `M ${sx} ${sy} L ${sx} ${ty - 18} L ${tx} ${ty - 18} L ${tx} ${ty}`;
        } else if (edge.kind === "branch") {
          const sx = sp.x + sp.w;
          const sy = sp.y + sp.h / 2;
          const tx = tp.x;
          const ty = tp.y + tp.h / 2;
          const fromX = sp.x + sp.w + 24;
          const gutterX = tx - 24;
          const corridorY = Math.min(sp.y + sp.h + 18, ty - 18);
          if (gutterX > fromX) {
            d = `M ${sx} ${sy} L ${fromX} ${sy} L ${fromX} ${corridorY} L ${gutterX} ${corridorY} L ${gutterX} ${ty} L ${tx} ${ty}`;
          } else {
            const midX = sx + Math.max(28, Math.min(64, (tx - sx) * 0.45));
            d = `M ${sx} ${sy} L ${midX} ${sy} L ${midX} ${ty} L ${tx} ${ty}`;
          }
        } else {
          const sx = sp.x + sp.w;
          const sy = sp.y + sp.h / 2;
          const tx = tp.x;
          const ty = tp.y + tp.h / 2;
          const c1 = sx + Math.max(34, (tx - sx) * 0.45);
          d = `M ${sx} ${sy} C ${c1} ${sy} ${c1} ${ty} ${tx} ${ty}`;
        }
        paths.push({ edge, d });
      }
      return { positions, paths, worldW: maxX + MAP_PAD, worldH: maxY + MAP_PAD };
    }

    function statusText(status) {
      switch (status) {
        case "complete":
        case "ready": return "已完成";
        case "running": return "运行中";
        case "error":
        case "failed": return "失败";
        case "aborted": return "已中止";
        case "empty": return "空";
        case "missing": return "缺失";
        case "external": return "外部";
        case "incomplete": return "未完成";
        default: return String(status ?? "未知");
      }
    }

    function MapCard(props) {
      const { pos, snapshot, onOpen, onJump, onDelete, question, showQuestionChip } = props;
      const card = pos.card;
      const node = (snapshot.nodes ?? []).find((candidate) => candidate.nodeId === card.nodeId);
      const isCurrentNode = snapshot.current?.nodeId === card.nodeId;
      const style = { left: pos.x, top: pos.y, width: pos.w, height: pos.h };
      const open = () => onOpen(node, card);
      const jump = (event) => {
        event?.stopPropagation?.();
        event?.preventDefault?.();
        onJump?.(node, card);
      };
      const remove = (event) => {
        event?.stopPropagation?.();
        event?.preventDefault?.();
        onDelete?.(node, card);
      };
      const onKeyDown = (event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      };
      const isQuestion = question !== undefined && question !== null;
      const questionChip = isQuestion && showQuestionChip === true ? h("span", { className: "dsh-tree-v1-chip question" }, "提问中") : null;
      const questionClass = isQuestion ? " is-question" : "";
      const jumpButton = h("button", {
        type: "button",
        className: "dsh-tree-v1-jump-btn",
        title: "进入该会话的主界面",
        onClick: jump,
        onKeyDown: (event) => event.stopPropagation(),
      }, "进入会话");
      if (card.cardType === "agent") {
        return h("div", {
          role: "button",
          tabIndex: 0,
          className: "dsh-tree-v1-card dsh-tree-v1-card-agent" + (isCurrentNode ? " is-current" : "") + questionClass,
          style,
          "data-card-type": "agent",
          "data-node-kind": card.nodeKind,
          onClick: open,
          onKeyDown,
        },
          h("div", { className: "dsh-tree-v1-card-head" },
            h("div", { className: "dsh-tree-v1-card-title" },
              h("span", { className: "dsh-tree-v1-chip subagent" }, card.nodeKind === "subagent" ? "子代理" : "子会话"),
              h("span", { className: "dsh-tree-v1-card-title-text" }, shortLabel(card.label, 16)),
              questionChip
            ),
            h("span", { className: "dsh-tree-v1-chip " + statusClass(card.status) }, statusText(card.status))
          ),
          h("div", { className: "dsh-tree-v1-card-sub" },
            card.mode ? h("span", { className: "dsh-tree-v1-chip" }, card.mode === "continuable" ? "可继续" : "一次性") : null,
            h("span", null, card.anchor ? `来自第 ${card.anchor.turn} 轮` : "未锚定")
          ),
          h("div", { className: "dsh-tree-v1-card-foot" },
            h("span", { className: "dsh-tree-v1-card-sub" },
              card.status === "running" ? "正在运行" : card.status === "ready" ? "已完成，可查看" : card.status === "empty" ? "等待输入" : statusText(card.status)
            ),
            jumpButton
          )
        );
      }
      if (card.cardType === "branch-empty") {
        return h("div", {
          role: "button",
          tabIndex: 0,
          className: "dsh-tree-v1-card dsh-tree-v1-card-empty" + (isCurrentNode ? " is-current" : "") + questionClass,
          style,
          "data-card-type": "branch-empty",
          onClick: open,
          onKeyDown,
        },
          h("div", { className: "dsh-tree-v1-card-head" },
            h("span", { className: "dsh-tree-v1-chip branch" }, "空分支"),
            questionChip,
            h("span", { className: "dsh-tree-v1-chip empty" }, "等待输入")
          ),
          h("div", { className: "dsh-tree-v1-card-label" }, card.label || "新分支"),
          h("div", { className: "dsh-tree-v1-card-foot" },
            h("span", { className: "dsh-tree-v1-card-sub" }, "空分支"),
            h("div", { className: "dsh-tree-v1-card-actions" },
              h("button", {
                type: "button",
                className: "dsh-tree-v1-card-del-btn",
                title: "删除空分支",
                "aria-label": "删除空分支",
                onClick: remove,
              }, "删除"),
              jumpButton
            )
          )
        );
      }
      const nodeKind = node?.kind ?? card.nodeKind;
      const isBranch = nodeKind === "branch";
      const isAgent = nodeKind === "subagent" || nodeKind === "child-session";
      const kindLabel = nodeKind === "subagent" ? "子代理" : nodeKind === "child-session" ? "子会话" : isBranch ? (node?.ordinal ? `分支 ${node.ordinal}` : "分支") : "主链";
      const kindClass = isAgent ? "subagent" : isBranch ? "branch" : "root";
      return h("div", {
        role: "button",
        tabIndex: 0,
        className: "dsh-tree-v1-card dsh-tree-v1-card-turn" + (isBranch ? " is-branch" : "") + (isCurrentNode ? " is-current" : "") + questionClass,
        style,
        "data-card-type": "turn",
        "data-turn": String(card.turn),
        "data-on-path": card.onCurrentPath ? "1" : "0",
        onClick: open,
        onKeyDown,
      },
        h("div", { className: "dsh-tree-v1-card-head" },
          h("div", { className: "dsh-tree-v1-card-title" },
            h("span", { className: "dsh-tree-v1-chip " + kindClass }, kindLabel),
            h("span", { className: "dsh-tree-v1-card-title-text" }, shortLabel(card.branchLabel ?? node?.label ?? "主会话", 20)),
            questionChip
          ),
          h("span", { className: "dsh-tree-v1-chip " + statusClass(card.status) }, statusText(card.status))
        ),
        h("div", { className: "dsh-tree-v1-card-user" }, card.userText || "（无用户文本）"),
        h("div", { className: "dsh-tree-v1-card-assistant" }, card.assistantText || (card.errorText ? `错误：${card.errorText}` : "（等待回复）")),
        h("div", { className: "dsh-tree-v1-card-foot" },
          h("div", { className: "dsh-tree-v1-card-sub" },
            h("span", null, `第 ${card.turn} 轮`),
            card.onCurrentPath ? h("span", { className: "dsh-tree-v1-chip" }, "当前路径") : null
          ),
          jumpButton
        )
      );
    }

    function parseRecommendedLabel(label) {
      const text = String(label ?? "");
      const suffix = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
      return suffix.test(text)
        ? { label: text.replace(suffix, ""), recommended: true }
        : { label: text, recommended: false };
    }

    function QuestionPanel(props) {
      const { entry, askingLabel, remaining, onSettled } = props;
      const questions = Array.isArray(entry?.questions) ? entry.questions : [];
      const [index, setIndex] = useState(0);
      const [drafts, setDrafts] = useState(() => questions.map(() => ({ selected: [], custom: "", skipped: false })));
      const [busy, setBusy] = useState(null);
      const [error, setError] = useState(null);
      const [minimized, setMinimized] = useState(false);
      useEffect(() => {
        setIndex(0);
        setDrafts(questions.map(() => ({ selected: [], custom: "", skipped: false })));
        setBusy(null);
        setError(null);
        setMinimized(false);
      }, [entry?.questionId, questions.length]);
      if (entry === undefined || questions.length === 0) return null;
      const safeIndex = Math.max(0, Math.min(index, questions.length - 1));
      const question = questions[safeIndex];
      const draft = drafts[safeIndex] ?? { selected: [], custom: "", skipped: false };
      const hasOptions = Array.isArray(question.options) && question.options.length > 0;
      const answered = (item) => item.selected.length > 0 || item.custom.trim() !== "";
      const completed = (item) => answered(item) || item.skipped === true;
      const replaceDraft = (updater, nextIndex = safeIndex) => {
        setDrafts((current) => current.map((item, i) => i === safeIndex ? updater(item) : item));
        if (nextIndex !== safeIndex) setIndex(nextIndex);
        setError(null);
      };
      const choose = (label) => {
        if (question.multiSelect === true) {
          replaceDraft((current) => ({
            ...current,
            selected: current.selected.includes(label) ? current.selected.filter((item) => item !== label) : [...current.selected, label],
            skipped: false,
          }));
          return;
        }
        replaceDraft((current) => ({ ...current, selected: [label], custom: "", skipped: false }), safeIndex < questions.length - 1 ? safeIndex + 1 : safeIndex);
      };
      const submitDrafts = (values) => {
        const missing = values.findIndex((item) => !completed(item));
        if (missing >= 0) {
          setIndex(missing);
          setError("请先完成这道问题。");
          return;
        }
        const answers = questions.map((item, itemIndex) => {
          const value = values[itemIndex];
          if (value.skipped) return { id: item.id, selected: [] };
          const custom = value.custom.trim();
          return {
            id: item.id,
            selected: custom === "" || item.multiSelect === true ? value.selected : [],
            ...(custom === "" ? {} : { custom }),
          };
        });
        setBusy("answer");
        setError(null);
        Promise.resolve(callTree("answerQuestion", { questionId: entry.questionId, answers }))
          .then(() => { onSettled?.(); })
          .catch((cause) => { setBusy(null); setError(cause?.message ?? String(cause)); });
      };
      const continueFlow = () => {
        if (!answered(draft)) {
          setError("请选择一个选项或填写自定义答案。");
          return;
        }
        if (safeIndex < questions.length - 1) {
          setIndex(safeIndex + 1);
          setError(null);
          return;
        }
        submitDrafts(drafts);
      };
      const draftCustom = (event) => {
        const value = event.target.value;
        replaceDraft((current) => ({
          ...current,
          selected: question.multiSelect === true ? current.selected : [],
          custom: value,
          skipped: false,
        }));
      };
      const continueFromCustom = (event) => {
        if (event.key !== "Enter" || event.shiftKey) return;
        if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
        event.preventDefault();
        continueFlow();
      };
      const skipQuestion = () => {
        const nextDrafts = drafts.map((item, i) => i === safeIndex ? { selected: [], custom: "", skipped: true } : item);
        setDrafts(nextDrafts);
        setError(null);
        if (safeIndex < questions.length - 1) {
          setIndex(safeIndex + 1);
          return;
        }
        submitDrafts(nextDrafts);
      };
      const cancelFlow = () => {
        setBusy("cancel");
        setError(null);
        Promise.resolve(callTree("cancelQuestion", { questionId: entry.questionId }))
          .then(() => { onSettled?.(); })
          .catch((cause) => { setBusy(null); setError(cause?.message ?? String(cause)); });
      };
      const optionNodes = (question.options ?? []).map((option, optionIndex) => {
        const selected = draft.selected.includes(option.label);
        const display = parseRecommendedLabel(option.label);
        return h("button", {
          key: option.label + ":" + String(optionIndex),
          type: "button",
          role: question.multiSelect === true ? "checkbox" : "radio",
          "aria-checked": selected,
          className: "dsh-tree-v1-qp-option" + (selected ? " is-selected" : ""),
          disabled: busy !== null,
          onClick: () => choose(option.label),
        },
          question.multiSelect === true
            ? h("span", { className: "dsh-tree-v1-qp-check" + (selected ? " is-checked" : ""), "aria-hidden": "true" }, selected ? "✓" : "")
            : h("span", { className: "dsh-tree-v1-qp-num", "aria-hidden": "true" }, String(optionIndex + 1)),
          h("span", { className: "dsh-tree-v1-qp-option-main" },
            h("span", { className: "dsh-tree-v1-qp-option-line" },
              h("span", { className: "dsh-tree-v1-qp-option-label" }, display.label),
              display.recommended ? h("span", { className: "dsh-tree-v1-qp-rec" }, "推荐") : null
            ),
            option.description !== undefined ? h("span", { className: "dsh-tree-v1-qp-desc" }, option.description) : null
          )
        );
      });
      const customField = h("div", { className: "dsh-tree-v1-qp-custom" },
        hasOptions && question.multiSelect === true
          ? h("span", { className: "dsh-tree-v1-qp-check" + (draft.custom !== "" ? " is-checked" : ""), "aria-hidden": "true" }, draft.custom !== "" ? "✓" : "")
          : null,
        h("textarea", {
          rows: hasOptions ? 1 : 3,
          value: draft.custom,
          disabled: busy !== null,
          placeholder: hasOptions ? "其他答案（自定义）" : "输入你的答案",
          onChange: draftCustom,
          onKeyDown: continueFromCustom,
          autoFocus: !hasOptions,
        })
      );
      const isLast = safeIndex === questions.length - 1;
      return h("div", { className: "dsh-tree-v1-qp-frame", "data-dsh-question-id": entry.questionId },
        h("section", { className: "dsh-tree-v1-qp-card", "aria-label": "子会话提问" },
          h("div", { className: "dsh-tree-v1-qp-strip" },
            h("div", { className: "dsh-tree-v1-qp-strip-left" },
              h("span", { className: "dsh-tree-v1-qp-dot" }),
              h("span", null, `子会话提问中${askingLabel ? " · " + askingLabel : ""}`)
            ),
            remaining > 1 ? h("span", null, `共 ${remaining} 个待回答`) : null
          ),
          h("div", { className: "dsh-tree-v1-qp-head" },
            h("div", { className: "dsh-tree-v1-qp-heading" },
              question.header !== undefined ? h("div", { className: "dsh-tree-v1-qp-eyebrow" }, question.header) : null,
              h("h2", { className: "dsh-tree-v1-qp-title" }, question.question)
            ),
            h("div", { className: "dsh-tree-v1-qp-actions" },
              h("button", {
                type: "button",
                className: "dsh-tree-v1-qp-icon",
                title: minimized ? "展开问题卡片" : "收起问题卡片",
                "aria-label": minimized ? "展开问题卡片" : "收起问题卡片",
                disabled: busy !== null,
                onClick: () => setMinimized((value) => !value),
              }, minimized ? "▸" : "▾"),
              h("button", {
                type: "button",
                className: "dsh-tree-v1-qp-icon",
                title: "放弃整组问题",
                "aria-label": "放弃整组问题",
                disabled: busy !== null,
                onClick: cancelFlow,
              }, "×")
            )
          ),
          minimized ? null : h("div", { className: "dsh-tree-v1-qp-body" }, optionNodes, customField),
          minimized ? null : h("div", { className: "dsh-tree-v1-qp-foot" },
            h("div", { className: "dsh-tree-v1-qp-pager" },
              h("button", {
                type: "button",
                className: "dsh-tree-v1-qp-icon",
                title: "上一题",
                "aria-label": "上一题",
                disabled: safeIndex === 0 || busy !== null,
                onClick: () => { setIndex(safeIndex - 1); setError(null); },
              }, "‹"),
              h("span", { className: "dsh-tree-v1-qp-progress" }, `${safeIndex + 1} / ${questions.length}`),
              h("button", {
                type: "button",
                className: "dsh-tree-v1-qp-icon",
                title: "下一题",
                "aria-label": "下一题",
                disabled: isLast || busy !== null,
                onClick: () => { setIndex(safeIndex + 1); setError(null); },
              }, "›")
            ),
            h("div", { className: "dsh-tree-v1-qp-feedback", role: "status" }, error ?? ""),
            h("div", { className: "dsh-tree-v1-qp-foot-actions" },
              h("button", {
                type: "button",
                className: "dsh-tree-v1-qp-btn",
                disabled: busy !== null,
                onClick: skipQuestion,
              }, "跳过本题"),
              h("button", {
                type: "button",
                className: "dsh-tree-v1-qp-btn is-primary",
                disabled: busy !== null || !answered(draft),
                onClick: continueFlow,
              }, busy === "answer" ? "提交中…" : isLast ? "提交" : "下一题")
            )
          )
        )
      );
    }

    const MAP_PAN_BLOCK_SELECTOR = "button, a, input, textarea, select, [data-map-interactive]";
    function canPanFromMapTarget(target) {
      return !(target instanceof Element) || target.closest(MAP_PAN_BLOCK_SELECTOR) === null;
    }

    function TreeMapView(props) {
      const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
      useEffect(() => {
        if (!sessionId) return undefined;
        setMapViewActive(sessionId, true);
        return () => setMapViewActive(sessionId, false);
      }, [sessionId]);
      const treeState = useTreeSnapshot(sessionId);
      const snapshot = treeState.snapshots[sessionId];
      const pendingQuestions = Array.isArray(snapshot?.pendingQuestions) ? snapshot.pendingQuestions : (Array.isArray(treeState.questions) ? treeState.questions : []);
      const layout = useMemo(() => snapshot === undefined ? null : computeMapLayout(snapshot), [snapshot]);
      const viewportRef = useRef(null);
      const dragRef = useRef(null);
      const suppressClickRef = useRef(false);
      const dragResetTimerRef = useRef(undefined);
      const fittedRef = useRef("");
      const zoomRef = useRef(0.92);
      const panRef = useRef({ x: 16, y: 16 });
      const [zoom, setZoom] = useState(0.92);
      const [pan, setPan] = useState({ x: 16, y: 16 });
      const [panning, setPanning] = useState(false);
      const onChange = (nextZoom, nextPan) => {
        zoomRef.current = nextZoom;
        panRef.current = nextPan;
        setZoom(nextZoom);
        setPan(nextPan);
      };
      const fitView = () => {
        const el = viewportRef.current;
        if (!el || !layout) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 80 || rect.height < 80) return false;
        const nextZoom = Math.max(0.36, Math.min(1, (rect.width - 56) / layout.worldW, (rect.height - 56) / layout.worldH));
        onChange(nextZoom, {
          x: Math.max(18, (rect.width - layout.worldW * nextZoom) / 2),
          y: Math.max(18, (rect.height - layout.worldH * nextZoom) / 2),
        });
        return true;
      };
      useEffect(() => {
        if (!layout || !snapshot || !viewportRef.current) return;
        const key = snapshot.tree?.treeId ?? sessionId;
        if (fittedRef.current === key) return;
        let cancelled = false;
        const run = () => {
          if (cancelled) return;
          if (fitView()) fittedRef.current = key;
        };
        run();
        const retry = setTimeout(run, 260);
        return () => { cancelled = true; clearTimeout(retry); };
      }, [sessionId, snapshot?.tree?.treeId, layout?.worldW, layout?.worldH]);
      useEffect(() => {
        const el = viewportRef.current;
        if (!el) return;
        const handler = (event) => {
          event.preventDefault();
          const rect = el.getBoundingClientRect();
          const px = event.clientX - rect.left;
          const py = event.clientY - rect.top;
          const factor = event.deltaY < 0 ? 1.12 : 0.89;
          const previous = zoomRef.current;
          const next = Math.max(0.35, Math.min(2, previous * factor));
          onChange(next, {
            x: px - (px - panRef.current.x) * (next / previous),
            y: py - (py - panRef.current.y) * (next / previous),
          });
        };
        el.addEventListener("wheel", handler, { passive: false });
        return () => el.removeEventListener("wheel", handler);
      }, [sessionId]);
      useEffect(() => {
        const up = () => {
          const drag = dragRef.current;
          dragRef.current = null;
          setPanning(false);
          if (drag?.moved) {
            if (dragResetTimerRef.current !== undefined) clearTimeout(dragResetTimerRef.current);
            dragResetTimerRef.current = setTimeout(() => {
              dragResetTimerRef.current = undefined;
              suppressClickRef.current = false;
            }, 0);
          }
        };
        window.addEventListener("mouseup", up);
        window.addEventListener("blur", up);
        return () => {
          window.removeEventListener("mouseup", up);
          window.removeEventListener("blur", up);
          if (dragResetTimerRef.current !== undefined) clearTimeout(dragResetTimerRef.current);
        };
      }, []);
      const zoomBy = (factor) => {
        const el = viewportRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const px = rect.width / 2;
        const py = rect.height / 2;
        const previous = zoomRef.current;
        const next = Math.max(0.35, Math.min(2, previous * factor));
        onChange(next, {
          x: px - (px - panRef.current.x) * (next / previous),
          y: py - (py - panRef.current.y) * (next / previous),
        });
      };
      const onMouseDown = (event) => {
        if (event.button !== 0 || !canPanFromMapTarget(event.target)) return;
        event.preventDefault();
        suppressClickRef.current = false;
        dragRef.current = { startX: event.clientX, startY: event.clientY, panX: panRef.current.x, panY: panRef.current.y, moved: false };
      };
      const onMouseMove = (event) => {
        const drag = dragRef.current;
        if (drag === null) return;
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (!drag.moved) {
          if (Math.hypot(dx, dy) < 4) return;
          drag.moved = true;
          suppressClickRef.current = true;
          setPanning(true);
        }
        onChange(zoomRef.current, { x: drag.panX + dx, y: drag.panY + dy });
      };
      const onClickCapture = (event) => {
        if (!suppressClickRef.current) return;
        suppressClickRef.current = false;
        event.preventDefault();
        event.stopPropagation();
      };
      const onDragStart = (event) => event.preventDefault();
      const openCard = async (node) => {
        if (!node || node.sessionId === sessionId) return;
        try {
          await openNodeSession(appCtx, node);
        } catch (error) {
          console.warn("[dsh-tree-session] open card", error);
        }
      };
      const jumpToMain = async (node) => {
        if (!node) return;
        const targetId = node.sessionId;
        if (targetId === sessionId) {
          pendingMainSessionId = null;
          if (typeof props.openView === "function") props.openView(CHAT_VIEW_ID);
          else forceChatViewForSession(targetId, 1800);
          return;
        }
        pendingMainSessionId = targetId;
        try {
          await openNodeSession(appCtx, node);
          forceChatViewForSession(targetId, 1800);
        } catch (error) {
          if (pendingMainSessionId === targetId) pendingMainSessionId = null;
          console.warn("[dsh-tree-session] jump to main", error);
        }
      };
      const deleteEmptyBranch = async (node) => {
        if (!node) return;
        try {
          await deleteBranchAction(appCtx, {
            nodeId: node.nodeId,
            sessionId: node.sessionId,
            targetSessionId: node.sessionId,
            currentSessionId: sessionId,
            fallbackSessionId: node.parentSessionId ?? undefined,
          });
        } catch (error) {
          console.warn("[dsh-tree-session] delete branch", error);
        }
      };
      const positionedCards = layout === null ? [] : [...layout.positions.values()];
      const allNodes = snapshot?.nodes ?? [];
      const branchCount = allNodes.filter((node) => node.kind === "branch").length;
      const agentCount = allNodes.filter((node) => node.kind === "subagent" || node.kind === "child-session").length;
      const focusNode = allNodes.find((node) => node.nodeId === snapshot?.current?.nodeId);
      const questionBySessionId = new Map();
      for (const entry of pendingQuestions) {
        if (typeof entry?.sessionId === "string" && !questionBySessionId.has(entry.sessionId)) questionBySessionId.set(entry.sessionId, entry);
      }
      const lastTurnCardByNode = new Map();
      for (const card of snapshot?.cards ?? []) {
        if (card.cardType !== "turn") continue;
        const previous = lastTurnCardByNode.get(card.nodeId);
        if (previous === undefined || (card.turn ?? 0) > (previous.turn ?? 0)) lastTurnCardByNode.set(card.nodeId, card);
      }
      const activeQuestion = pendingQuestions.length > 0 ? pendingQuestions[0] : undefined;
      const activeQuestionNode = activeQuestion === undefined ? undefined : allNodes.find((node) => node.sessionId === activeQuestion.sessionId);
      const settleQuestion = async () => {
        const nextSnapshot = await ensureSnapshot(sessionId, true);
        syncQuestionsFromSnapshot(sessionId, nextSnapshot);
        emit();
      };
      return h("div", { className: "dsh-tree-v1-map-root", "data-dsh-tree-map": "" },
        h("div", { className: "dsh-tree-v1-map-toolbar" },
          h("span", { className: "dsh-tree-v1-map-btn", style: { cursor: "default", pointerEvents: "none", fontWeight: 600 } }, shortLabel(focusNode?.label ?? "会话地图", 16)),
          h("button", { type: "button", className: "dsh-tree-v1-map-btn", title: "放大", onClick: () => zoomBy(1.15) }, "＋"),
          h("button", { type: "button", className: "dsh-tree-v1-map-btn", title: "缩小", onClick: () => zoomBy(0.87) }, "－"),
          h("button", {
            type: "button",
            className: "dsh-tree-v1-map-btn",
            title: "适应窗口",
            onClick: () => { if (fitView()) fittedRef.current = snapshot?.tree?.treeId ?? sessionId; },
          }, "适应"),
          h("button", { type: "button", className: "dsh-tree-v1-map-btn", title: "刷新", onClick: () => ensureSnapshot(sessionId, true) }, "刷新")
        ),
        h("div", {
          ref: viewportRef,
          className: "dsh-tree-v1-map-viewport" + (panning ? " is-panning" : ""),
          onMouseDown,
          onMouseMove,
          onClickCapture,
          onDragStart,
          "data-dsh-tree-viewport": "",
        },
          snapshot === undefined || layout === null
            ? h("div", { className: "dsh-tree-v1-map-empty" }, treeState.errors[sessionId] ? `加载失败：${treeState.errors[sessionId]}` : "正在加载会话地图…")
            : h("div", {
                className: "dsh-tree-v1-map-world",
                style: {
                  width: layout.worldW,
                  height: layout.worldH,
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                },
              },
                h("svg", {
                  className: "dsh-tree-v1-map-edges",
                  width: layout.worldW,
                  height: layout.worldH,
                  viewBox: `0 0 ${layout.worldW} ${layout.worldH}`,
                }, ...layout.paths.map((entry) => h("path", {
                  key: entry.edge.edgeId,
                  d: entry.d,
                  className: entry.edge.kind === "sequence" ? "dsh-tree-v1-edge-sequence" : entry.edge.kind === "branch" ? "dsh-tree-v1-edge-branch" : "dsh-tree-v1-edge-child",
                }))),
                ...positionedCards.map((pos) => {
                  const question = questionBySessionId.get(pos.card.sessionId);
                  const showQuestionChip = question !== undefined && (pos.card.cardType === "agent" || pos.card.cardType === "branch-empty" || lastTurnCardByNode.get(pos.card.nodeId)?.cardId === pos.card.cardId);
                  return h(MapCard, { key: pos.card.cardId, pos, snapshot, question, showQuestionChip, onOpen: openCard, onJump: jumpToMain, onDelete: deleteEmptyBranch });
                })
              )
        ),
        activeQuestion === undefined ? null : h(QuestionPanel, {
          key: activeQuestion.questionId,
          entry: activeQuestion,
          askingLabel: activeQuestionNode === undefined
            ? activeQuestion.sessionId
            : (activeQuestionNode.kind === "subagent" ? "子代理 " : activeQuestionNode.kind === "branch" ? "分支 " : "主链 ") + (activeQuestionNode.label ?? activeQuestion.sessionId),
          remaining: pendingQuestions.length,
          onSettled: settleQuestion,
        }),
        h("div", { className: "dsh-tree-v1-map-hint" },
          `拖动平移 · 滚轮缩放 · 点击卡片切换 · 点「进入会话」回主界面 · ${positionedCards.length} 张卡片 · ${branchCount} 分支 · ${agentCount} 子节点` + (pendingQuestions.length > 0 ? ` · ${pendingQuestions.length} 个待回答问题` : "")
        )
      );
    }

    const inject = ["slots", "sessions", "locale", "connection", "uiWorkspace"];
    function apply(ctx) {
      appCtx = ctx;
      let disposed = false;
      let cleanup = () => {};
      const start = async () => {
        try {
          await callTree("ping", {});
        } catch (error) {
          console.warn("[dsh-tree-session] treeSession host service is not active yet; restart DSH after upgrading");
          return;
        }
        if (disposed) return;
        ensureStyle();
        installGlobalHook(ctx);
        refreshTreeIndex(ctx, true);
      const scheduleIndexRefresh = () => {
        if (indexRefreshTimer !== undefined) return;
        indexRefreshTimer = setTimeout(() => {
          indexRefreshTimer = undefined;
          refreshTreeIndex(ctx, false);
        }, 350);
      };
      let unsubscribeSessions = () => {};
      let unsubscribeSelection = () => {};
      try {
        const list = ctx.sessions?.list;
        if (list !== undefined && typeof list.subscribe === "function") {
          unsubscribeSessions = list.subscribe(() => {
            const current = currentSessionIdOf(ctx);
            if (current !== watchedSessionId) startTreeWatch(ctx, current);
            scheduleIndexRefresh();
          });
        }
      } catch (error) {
        console.warn("[dsh-tree-session] sessions subscription unavailable:", error);
      }
      try {
        const selection = ctx.uiWorkspace?.selection;
        if (selection !== undefined && typeof selection.subscribe === "function") {
          unsubscribeSelection = selection.subscribe(() => {
            const current = currentSessionIdOf(ctx);
            if (current !== watchedSessionId) startTreeWatch(ctx, current);
            refreshQuestions(ctx, false);
            emit();
          });
        }
      } catch (error) {
        console.warn("[dsh-tree-session] workspace selection subscription unavailable:", error);
      }
      startTreeWatch(ctx, currentSessionIdOf(ctx));
      ctx.slots.inject("conversation.session.header.utilities", () => ctx.slots.register({
        name: "conversation.session.header.utilities",
        id: "dsh-tree-v1-main-view-forcer",
        order: 15,
        inject: (sessionId) => ({ sessionId: String(sessionId ?? "") }),
      }, MainViewForcer));
      ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({
        name: "conversation.chat.turnTail",
        id: "dsh-tree-v1-fork-chooser",
        order: 50,
        inject: (sessionId) => ({ sessionId: String(sessionId ?? "") }),
      }, ForkChooser));
      ctx.slots.inject("conversation.view", () => ctx.slots.register({
        name: "conversation.view",
        id: TREE_VIEW_ID,
        order: 30,
        label: treeTabLabel,
        inject: (sessionId) => ({ sessionId: String(sessionId ?? "") }),
      }, TreeMapView));
        cleanup = () => {
          watchGeneration += 1;
          watchedSessionId = null;
          unsubscribeSessions();
          unsubscribeSelection();
          for (const id of [...mapActiveSessions]) setMapViewActive(id, false);
          if (indexRefreshTimer !== undefined) {
            clearTimeout(indexRefreshTimer);
            indexRefreshTimer = undefined;
          }
          if (globalThis.__DSH_TREE_UI__?.version === 1) {
            try { delete globalThis.__DSH_TREE_UI__; } catch {}
          }
        };
      };
      ctx.effect(() => () => {
        disposed = true;
        cleanup();
      }, "dsh-tree-session: tree client lifecycle");
      start().catch((error) => console.warn("[dsh-tree-session] tree client startup failed:", error));
    }
    exports.name = PLUGIN_NAME;
    exports.inject = inject;
    exports.apply = apply;
    exports.TREE_VIEW_ID = TREE_VIEW_ID;
    exports.MainViewForcer = MainViewForcer;
    exports.ForkChooser = ForkChooser;
    exports.TreeMapView = TreeMapView;
    return module.exports;
  }
});
