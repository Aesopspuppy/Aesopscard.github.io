/* 系统预设字卡编辑器：新增/编辑/删除字卡、分组改名/移动、长按拖动字卡（可跨分组）。
   数据以覆盖层形式保存在 localStorage（xy-home-v2:sys-ovr:<id>），各模块加载时套用；保存后刷新页面生效。 */
(function () {
'use strict';
var PFX = 'xy-home-v2:sys-ovr:';
var DEFS = window.__sysDefs = window.__sysDefs || {};
var META = window.__sysMeta = window.__sysMeta || {};
var LIVE = {}; // 各模块正在使用的数组引用，左滑删除时同步移除
function clone(x) { return JSON.parse(JSON.stringify(x)); }
function load(id) { try { var v = JSON.parse(localStorage.getItem(PFX + id) || 'null'); return Array.isArray(v) ? v : null; } catch (e) { return null; } }
var SYS_KEY_RE = /^xy-home-v2:(sys-ovr:|sys-keep:|dc-edits$)/;
// localStorage 是系统预设覆盖层的唯一权威；IndexedDB 里的旧副本（旧版导入留下的）一律清掉，免得导出时被当成最新值
function dropIdbCopy(k) { try { if (window.idbDelete) window.idbDelete(k); } catch (e) {} mirrorSoon(); }
/* —— 双轨防丢：每次改动后把全部系统预设覆盖层整份抄到独立的 IndexedDB 库；启动时 localStorage 缺了就抄回来 ——
   独立库（不走 xy-home-v2 主库）是为了不进备份导出、不被主库的搬移/恢复逻辑碰到；清空网站时随主库一起清。 */
var MDB = 'aesop-sys-mirror', MST = 'kv', MSTAMP = 'xy-home-v2:sys-mirror-t';
var mirOff = false, mirTimer = null, mirLast = null;
function mdbRun(mode, fn) {
  return new Promise(function (res) {
    var db = null, out = null, done = false;
    function fin(v) { if (done) return; done = true; try { if (db) db.close(); } catch (e) {} res(v); }
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) return fin(null);
      var rq = indexedDB.open(MDB, 1);
      rq.onupgradeneeded = function () { try { rq.result.createObjectStore(MST); } catch (e) {} };
      rq.onerror = rq.onblocked = function () { fin(null); };
      rq.onsuccess = function () {
        db = rq.result;
        try {
          var tx = db.transaction(MST, mode), r = fn(tx.objectStore(MST));
          if (r) r.onsuccess = function () { out = r.result; };
          tx.oncomplete = function () { fin(out === undefined || out === null ? (mode === 'readonly' ? null : true) : out); };
          tx.onerror = tx.onabort = function () { fin(null); };
        } catch (e) { fin(null); }
      };
      setTimeout(function () { fin(null); }, 5000);
    } catch (e) { fin(null); }
  });
}
function mirrorRead() { return mdbRun('readonly', function (st) { return st.get('snap'); }); }
function mirrorClear() { mirOff = true; if (mirTimer) { clearTimeout(mirTimer); mirTimer = null; } mirLast = null; return mdbRun('readwrite', function (st) { st.delete('snap'); }); }
function mirrorFlush() {
  if (mirTimer) { clearTimeout(mirTimer); mirTimer = null; }
  if (mirOff) return Promise.resolve(false);
  var pack, t = Date.now();
  try { pack = sysPack(); localStorage.setItem(MSTAMP, String(t)); } catch (e) { return Promise.resolve(false); }
  var snap = { v: 1, t: t, keys: pack.keys };
  mirLast = JSON.stringify(pack.keys);
  return mdbRun('readwrite', function (st) { st.put(snap, 'snap'); }).then(function (ok) { if (!ok) mirLast = null; return !!ok; });
}
function mirrorSoon() { if (mirOff || mirTimer) return; try { mirTimer = setTimeout(function () { mirTimer = null; mirrorFlush(); }, 150); } catch (e) {} }
function mirrorCheck() { try { if (mirOff) return; if (JSON.stringify(sysPack().keys) !== mirLast) mirrorFlush(); } catch (e) {} }
/* 纯判断：镜像里有、localStorage 里没有的键才补回；localStorage 的时间戳比镜像新，说明是用户刚删的（如恢复默认），不补 */
function mirrorPlan(snap, ls) {
  var ks = snap && snap.keys; if (!ks || typeof ks !== 'object') return [];
  var lsT = 0; try { lsT = +ls.getItem(MSTAMP) || 0; } catch (e) {}
  if (lsT && lsT > (+snap.t || 0)) return [];
  return Object.keys(ks).filter(function (k) { return SYS_KEY_RE.test(k) && typeof ks[k] === 'string' && ls.getItem(k) == null; });
}
function mirrorBoot() {
  return mirrorRead().then(function (snap) {
    var todo = mirrorPlan(snap, localStorage), n = 0;
    todo.forEach(function (k) { try { localStorage.setItem(k, snap.keys[k]); n++; } catch (e) {} });
    if (n) { try { localStorage.setItem(MSTAMP, String(+snap.t || Date.now())); } catch (e) {} return n; }
    if (snap && snap.keys) mirLast = JSON.stringify(snap.keys);
    mirrorCheck(); return 0;
  });
}
function askPersist() { try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); } catch (e) {} }
window.__sysMirror = { soon: mirrorSoon, flush: mirrorFlush, boot: mirrorBoot, clear: mirrorClear, plan: mirrorPlan, persist: askPersist };
/* 清空网站 / 整包导入会清主库：镜像也一起清，免得把清掉的内容又补回来 */
['idbClearAll', 'idbDestroy'].forEach(function (name) {
  var orig = window[name]; if (typeof orig !== 'function') return;
  window[name] = function () { var a = arguments, self = this; return mirrorClear().then(function () { return orig.apply(self, a); }, function () { return orig.apply(self, a); }); };
});
try {
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') leaveSave(); });
  window.addEventListener('pagehide', leaveSave);
} catch (e) {}
/* 离开页面（切后台、划掉、关标签）时：编辑窗口里没点「保存」的改动自动存下来，再把镜像补齐 */
function leaveSave() {
  try { if (S && Object.keys(S.dirty).length && persistDirty()) S.auto = 1; } catch (e) {}
  mirrorCheck();
}
function save(id, m) { try { if (m) localStorage.setItem(PFX + id, JSON.stringify(m)); else localStorage.removeItem(PFX + id); } catch (e) { alert('保存失败：存储空间不足'); return false; } dropIdbCopy(PFX + id); return true; }
/* 打包/恢复：字卡库导出导入、整包备份共用。ls 参数便于测试，默认 localStorage */
function sysPack(ls) {
  ls = ls || localStorage; var keys = {};
  try { for (var i = 0; i < ls.length; i++) { var k = ls.key(i); if (!k || !SYS_KEY_RE.test(k)) continue; var v = ls.getItem(k); if (v != null) keys[k] = v; } } catch (e) {}
  return { v: 1, keys: keys };
}
function sysPackCount(p) {
  var n = { ovr: 0, keep: 0 };
  Object.keys((p && p.keys) || {}).forEach(function (k) { if (/^xy-home-v2:sys-ovr:/.test(k)) n.ovr++; else if (/^xy-home-v2:sys-keep:/.test(k)) n.keep++; });
  return n;
}
function sysUnpack(p, ls) {
  ls = ls || localStorage; var r = { ovr: 0, keep: 0, fail: 0 }, ks = p && p.keys;
  if (!ks || typeof ks !== 'object') return r;
  Object.keys(ks).forEach(function (k) {
    if (!SYS_KEY_RE.test(k)) return;
    var v = ks[k]; if (v == null) return; if (typeof v !== 'string') v = JSON.stringify(v);
    var parsed; try { parsed = JSON.parse(v); } catch (e) { return; }
    var isOvr = /^xy-home-v2:sys-ovr:/.test(k), isKeep = /^xy-home-v2:sys-keep:/.test(k);
    if (isOvr && !Array.isArray(parsed)) return;
    if (isKeep) {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      var cur = {}; try { cur = JSON.parse(ls.getItem(k) || '{}') || {}; } catch (e) { cur = {}; }
      Object.keys(parsed).forEach(function (t) { if (parsed[t]) cur[t] = 1; });
      v = JSON.stringify(cur);
    }
    try { ls.setItem(k, v); dropIdbCopy(k); if (isOvr) r.ovr++; else if (isKeep) r.keep++; } catch (e) { r.fail++; }
  });
  return r;
}
window.__sysPack = sysPack; window.__sysPackCount = sysPackCount; window.__sysUnpack = sysUnpack;
window.__sysRestored = function (r) {
  if (!r || !(r.ovr || r.keep)) return;
  var txt = '已恢复 ' + r.ovr + ' 类修改过的系统预设字卡（含字卡和分组名' + (r.keep ? '，以及 ' + r.keep + ' 类的蓝色保留开关' : '') + '）。' + (r.fail ? '\n⚠ 有 ' + r.fail + ' 项因存储空间不足没能写入。' : '') + '\n点「确定」刷新页面后就能看到。';
  if (window.openModal) window.openModal('系统预设字卡已恢复', '', function () { location.reload(); }, { noInput: true, staticText: txt });
  else { alert(txt); location.reload(); }
};
function uid() { return 'sx' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function refill(arr, items) { arr.length = 0; Array.prototype.push.apply(arr, items); }
function reg(id, def, meta) { if (!DEFS[id]) DEFS[id] = clone(def); META[id] = Object.assign(META[id] || {}, meta || {}); return load(id); }

/* —— 1. 默认字卡数据 [[组名,[文字]]] —— */
var DC_CATS = ['main', 'kaomoji', 'emoji', 'touch', 'dict', 'dict_ext', 'fish', 'eat', 'period', 'water', 'garden', 'sync', 'reach', 'cjian', 'room', 'piggy', 'drift', 'interact', 'music', 'deskcheck'];
function applyDC() {
  var D = window.DEFAULT_CARD_DATA; if (!D) return;
  DC_CATS.forEach(function (cat) {
    if (!Array.isArray(D[cat])) return;
    var id = 'dc:' + cat;
    var def = D[cat].map(function (g) { return { k: g[0], n: g[0], items: (g[1] || []).map(function (c) { return typeof c === 'string' ? { t: c } : (function(){var t=String(c && (c.text || c.t || c.content) || '[特殊卡]');return { t: t, o: c, ot: t };})(); }) }; });
    var m = reg(id, def, { kind: 'pairs' });
    META[id].ren = function (k, o, n) {
      if (window.__dcRenameGroup) return window.__dcRenameGroup(cat, o, n);
      ((window.DEFAULT_CARD_DATA || {})[cat] || []).forEach(function (g) { if (g && g[0] === o) g[0] = n; });
    };
    if (m) D[cat] = m.map(function (g) { return [g.n, g.items.map(function (i) { return i.o && i.t === i.ot ? i.o : i.t; })]; });
  });
}

/* —— 2. 情绪/心意/意图/状态 + 回应连接词 —— */
var FU_LABEL = { echo: '接话', confirm: '确认', keep: '继续', probe: '轻追问', bridge: '连接', shift: '转折', tone: '停顿', close: '收束' };
function deepRename(obj, from, to) {
  if (!obj || typeof obj !== 'object') return obj;
  Object.keys(obj).forEach(function (k) {
    var v = obj[k];
    if (v === from) obj[k] = to; else if (v && typeof v === 'object') deepRename(v, from, to);
    if (k === from) { obj[to] = obj[k]; delete obj[k]; }
  });
  return obj;
}
function applyMood() {
  var M = window.MOOD_FOLLOWUP_DATA; if (!M) return;
  if (!Array.isArray(M.status)) M.status = [];
  ['mood', 'heart', 'intent', 'status'].forEach(function (key) {
    if (!Array.isArray(M[key])) return;
    var id = 'mc:' + key;
    var def = M[key].map(function (g) { var meta = Object.assign({}, g); delete meta.cards; return { k: g.group, n: g.group, m: meta, items: (g.cards || []).map(function (c) { return { t: c.content, o: c }; }) }; });
    var m = reg(id, def, { kind: 'nested' });
    META[id].ren = function (k, o, n) {
      var MM = window.MOOD_FOLLOWUP_DATA || {};
      (MM[key] || []).forEach(function (g) { if (g && g.group === o) g.group = n; });
      ['emotionToHeart', 'heartToIntent', 'specialHeart', 'generalHeartPool'].forEach(function (f) { if (MM[f]) deepRename(MM[f], o, n); });
    };
    if (!m) return;
    M[key] = m.map(function (g) {
      var base = Object.assign({ weight: 10, emoji: '🤍' }, g.m || {}); base.group = g.n;
      base.cards = g.items.map(function (i) { var c = Object.assign({ rarity: 'normal' }, key === 'heart' ? { level: 1 } : {}, i.o || {}); c.content = i.t; return c; });
      return base;
    });
    m.forEach(function (g) { if (g.k && g.k !== g.n) ['emotionToHeart', 'heartToIntent', 'specialHeart', 'generalHeartPool'].forEach(function (f) { if (M[f]) deepRename(M[f], g.k, g.n); }); });
  });
  if (M.followup && typeof M.followup === 'object') {
    var def = Object.keys(M.followup).map(function (k) { return { k: k, n: FU_LABEL[k] || k, items: (M.followup[k] || []).map(function (t) { return { t: t }; }) }; });
    var m = reg('mc:followup', def, { kind: 'map', fixed: true });
    if (m) m.forEach(function (g) { M.followup[g.k] = g.items.map(function (i) { return i.t; }); });
  }
}
window.__sysCats = function (id, pairs) {
  var m = load(id); if (!m) return pairs;
  refill(pairs, m.map(function (g) { return [g.k, g.n]; }));
  return pairs;
};

/* —— 3. TA 的心情 —— */
function applyTaMood() {
  var T = window.TA_MOOD_DATA; if (!T || !Array.isArray(T.groups)) return;
  var def = T.groups.map(function (g) { return { k: g.group, n: g.group, m: Object.assign({}, g), items: T.cards.filter(function (c) { return c.group === g.group; }).map(function (c) { return { t: c.content, o: c }; }) }; });
  var m = reg('tamood', def, { kind: 'tamood' });
  META.tamood.ren = function (k, o, n) {
    var TT = window.TA_MOOD_DATA || {};
    (TT.groups || []).forEach(function (g) { if (g && g.group === o) g.group = n; });
    (TT.cards || []).forEach(function (c) { if (c && c.group === o) c.group = n; });
  };
  if (!m) return;
  T.groups = m.map(function (g) { var b = Object.assign({ weight: 10 }, g.m || {}); b.group = g.n; return b; });
  T.cards = []; m.forEach(function (g) { g.items.forEach(function (i) { var c = Object.assign({}, i.o || {}); c.group = g.n; c.content = i.t; T.cards.push(c); }); });
}

/* —— 4. 映射型（位置卡 / 寻踪日常）：分组固定 —— */
window.__sysMap = function (id, map, label, order) {
  LIVE[id] = map;
  try {
    var keys = order || Object.keys(map);
    var def = keys.map(function (k) { return { k: k, n: (label && label[k]) || k, items: (map[k] || []).map(function (t) { return { t: t }; }) }; });
    var m = reg(id, def, { kind: 'map', fixed: true });
    META[id].ren = function (k, o, n) { if (label) label[k] = n; };
    if (!m) return;
    m.forEach(function (g) {
      if (!Array.isArray(map[g.k])) map[g.k] = [];
      refill(map[g.k], g.items.map(function (i) { return i.t; }));
      if (label) label[g.k] = g.n;
    });
    if (order) refill(order, m.map(function (g) { return g.k; }));
  } catch (e) {}
};

/* —— 5. 平铺列表（今日情话） —— */
window.__sysFlat = function (id, arr, name) {
  LIVE[id] = arr;
  try {
    var m = reg(id, [{ k: 'all', n: name, items: arr.map(function (t) { return { t: t }; }) }], { kind: 'flat' });
    if (m) refill(arr, [].concat.apply([], m.map(function (g) { return g.items.map(function (i) { return i.t; }); })));
  } catch (e) {}
};

/* —— 6. 题库型（TA 的询问/小问题/好奇/吐槽/查岗/邀请） —— */
window.__sysObj = function (id, arr, opt) {
  LIVE[id] = arr;
  try {
    opt = opt || {};
    var pairs = opt.cats || (opt.order || []).map(function (k) { return [k, (opt.label && opt.label[k]) || k]; });
    var keys = pairs.map(function (p) { return p[0]; });
    arr.forEach(function (q) { if (keys.indexOf(q.cat) < 0) { keys.push(q.cat); pairs.push([q.cat, (opt.label && opt.label[q.cat]) || q.cat]); } });
    var def = pairs.map(function (p) { return { k: p[0], n: p[1], items: arr.filter(function (q) { return q.cat === p[0]; }).map(function (q) { return { t: q.text, o: q }; }) }; });
    var m = reg(id, def, { kind: 'obj', blob: opt.blob });
    META[id].ren = function (k, o, n) {
      if (opt.cats) opt.cats.forEach(function (p) { if (p && p[0] === k) p[1] = n; });
      if (opt.label) opt.label[k] = n;
    };
    if (!m) return;
    refill(arr, objItems(id, m));
    var np = m.map(function (g) { return [g.k, g.n]; });
    if (opt.cats) refill(opt.cats, np);
    if (opt.label) np.forEach(function (p) { opt.label[p[0]] = p[1]; });
    if (opt.order) refill(opt.order, np.map(function (p) { return p[0]; }));
  } catch (e) {}
};
function objItems(id, m) {
  var tpl = null; (DEFS[id] || []).some(function (g) { return g.items.some(function (i) { tpl = i.o; return true; }); });
  var out = [];
  m.forEach(function (g) {
    var gtpl = null; (DEFS[id] || []).some(function (dg) { if (dg.k === g.k && dg.items[0]) { gtpl = dg.items[0].o; return true; } });
    g.items.forEach(function (i) {
      var q = Object.assign({}, i.o || clone(gtpl || g.items.filter(function (x) { return x.o; }).map(function (x) { return x.o; })[0] || tpl || {}));
      if (!i.o) { q.id = uid(); delete q.isPreset; i.o = clone(q); }
      q.text = i.t; q.cat = g.k; if (q.enabled === undefined) q.enabled = true;
      out.push(q);
    });
  });
  return out;
}
function syncBlob(id, m) {
  var key = (META[id] || {}).blob; if (!key) return;
  try {
    var st = window.activeStore ? window.activeStore() : null; if (!st) return;
    var d = JSON.parse(st.get(key) || 'null');
    if (!d || !Array.isArray(d.questions)) return;
    var old = {}; d.questions.forEach(function (q) { if (q && q.isPreset) old[q.id] = q; });
    var items = objItems(id, m).map(function (q) { var o = old[q.id]; var n = Object.assign({}, q); if (o && o.enabled !== undefined) n.enabled = o.enabled; n.isPreset = true; return n; });
    d.questions = items.concat(d.questions.filter(function (q) { return !q || !q.isPreset; }));
    var mg = Array.isArray(d.mergedIds) ? d.mergedIds : [];
    items.forEach(function (q) { if (mg.indexOf(q.id) < 0) mg.push(q.id); });
    Object.keys(old).forEach(function (k) { if (mg.indexOf(k) < 0) mg.push(k); });
    d.mergedIds = mg;
    st.set(key, JSON.stringify(d));
  } catch (e) {}
}

window.__sysData = function (which) {
  try {
    if (which === 'dc') applyDC();
    else if (which === 'mood') applyMood();
    else if (which === 'tamood') applyTaMood();
  } catch (e) { try { console.error('[sys-edit]', e); } catch (x) {} }
};

/* —— 字卡库列表左滑删除：立即从覆盖层和正在使用的数据里移除这一张 —— */
function spliceWhere(arr, fn) { if (!Array.isArray(arr)) return; for (var i = 0; i < arr.length; i++) if (fn(arr[i])) { arr.splice(i, 1); return; } }
function txtOf(c) { return typeof c === 'string' ? c : String(c && (c.text || c.t || c.content) || ''); }
function liveRename(id, k, o, n) { try { var f = (META[id] || {}).ren; if (f) f(k, o, n); } catch (e) {} }
function liveRemove(id, g, t, qid) {
  var kind = (META[id] || {}).kind;
  if (id.indexOf('dc:') === 0) {
    var D = window.DEFAULT_CARD_DATA || {}, cat = id.slice(3);
    (D[cat] || []).some(function (grp) { if (grp && grp[0] === g && Array.isArray(grp[1]) && grp[1].some(function (c) { return txtOf(c) === t; })) { spliceWhere(grp[1], function (c) { return txtOf(c) === t; }); return true; } });
  } else if (id === 'mc:followup') {
    var F = (window.MOOD_FOLLOWUP_DATA || {}).followup || {}; spliceWhere(F[g], function (x) { return x === t; });
  } else if (id.indexOf('mc:') === 0) {
    var M = (window.MOOD_FOLLOWUP_DATA || {})[id.slice(3)] || [];
    M.forEach(function (grp) { if (grp && grp.group === g) spliceWhere(grp.cards, function (c) { return c && c.content === t; }); });
  } else if (id === 'tamood') {
    spliceWhere((window.TA_MOOD_DATA || {}).cards, function (c) { return c && c.group === g && c.content === t; });
  } else if (kind === 'map') { var mp = LIVE[id] || {}; spliceWhere(mp[g], function (x) { return x === t; }); }
  else if (kind === 'flat') spliceWhere(LIVE[id], function (x) { return x === t; });
  else if (kind === 'obj') spliceWhere(LIVE[id], function (q) { return q && (qid ? q.id === qid : q.text === t); });
}
function removeOne(id, g, t, qid) {
  if (!DEFS[id]) return false;
  var m = curModel(id), orig = t, edits = null, cat = '';
  if (id.indexOf('dc:') === 0) {
    cat = id.slice(3);
    try { edits = JSON.parse(localStorage.getItem('xy-home-v2:dc-edits') || '{}') || {}; } catch (e) { edits = {}; }
    Object.keys(edits[cat] || {}).forEach(function (o) { if (edits[cat][o] === t) orig = o; });
  }
  var hit = null;
  function scan(strict, byId) {
    m.some(function (G, gi) {
      if (strict && g && G.k !== g && G.n !== g) return false;
      return G.items.some(function (it, ii) {
        var ok = byId ? !!(it.o && it.o.id === qid) : (it.t === t || it.t === orig || it.ot === orig);
        if (ok) hit = [gi, ii];
        return ok;
      });
    });
  }
  if (qid) { scan(true, true); if (!hit) scan(false, true); }
  if (!hit) scan(true, false);
  if (!hit) scan(false, false);
  if (!hit) return false;
  m[hit[0]].items.splice(hit[1], 1);
  if (!save(id, m)) return false;
  syncBlob(id, m);
  dropDcEdits(id); // 覆盖层已含直接页面的改字，旧改字表一并收进来
  try { liveRemove(id, m[hit[0]] ? m[hit[0]].n : g, t, qid); if (g && m[hit[0]] && g !== m[hit[0]].n) liveRemove(id, g, t, qid); } catch (e) {}
  return true;
}
window.__sysRemove = removeOne;
if (window.mxSwipeDel) window.mxSwipeDel('[data-sxid]', function (el) {
  var ok = false;
  try { ok = removeOne(el.dataset.sxid, el.dataset.sxg || '', el.dataset.sxt || '', el.dataset.sxq || ''); } catch (e) { try { console.error('[sys-edit]', e); } catch (x) {} }
  if (!ok) { el.style.transform = ''; el.style.opacity = ''; notify('这张字卡没能删除，请刷新后再试'); return; }
  var host = el.parentNode;
  document.dispatchEvent(new CustomEvent('sys-card-removed', { detail: { id: el.dataset.sxid } }));
  if (el.isConnected && host) {
    var tab = host.querySelector && host.querySelector('.cc-tab.sel[data-cat]');
    if (tab) tab.click();
  }
  if (el.isConnected) el.remove();
  if (window.toast) window.toast('已删除 1 张字卡');
});

/* ================= 编辑器界面 ================= */
var SETS = {
  'li-default-cards': [['dc:main', '主字卡'], ['dc:kaomoji', '颜文字'], ['dc:emoji', 'emoji'], ['dc:touch', '拍一拍']],
  'li-dict-cards': [['dc:dict', '词典·语录'], ['dc:dict_ext', '词典·词库']],
  'li-fun-cards': [['dc:fish', '摸鱼'], ['dc:eat', '吃饭'], ['dc:period', '经期'], ['dc:water', '喝水'], ['dc:garden', '花园'], ['dc:sync', '同频'], ['dc:reach', '伸手'], ['dc:cjian', '此间'], ['dc:room', '房间'], ['dc:piggy', '存钱罐'], ['dc:drift', '漂流瓶'], ['dc:interact', '互动回应'], ['dc:music', '音乐']],
  'li-deskcheck': [['dc:deskcheck', '联系人跨桌面查岗']],
  'li-mood-cards': [['mc:mood', '情绪'], ['mc:heart', '心意'], ['mc:intent', '交流意图'], ['mc:status', '状态']],
  'li-ta-mood': [['tamood', 'TA的心情']],
  'li-reply-cards': [['mc:followup', '聊天回应字卡']],
  'li-checkin-cards': [['ck:daily', '寻踪日常字卡']],
  'li-quote-cards': [['quote', '桌面今日情话']],
  'li-loc-cards': [['loc', 'TA在身边位置卡']],
  'li-ta-ask': [['ta-ask', 'TA的询问']],
  'li-ta-choose': [['ta-choose', 'TA的小问题']],
  'li-ta-curious': [['ta-curious', 'TA的好奇']],
  'li-ta-roast': [['ta-roast', 'TA的吐槽']],
  'li-ta-checkin': [['ta-checkin', 'TA的查岗']],
  'li-ta-invite': [['ta-invite', 'TA的邀请']]
};
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function ask(title, val, cb) {
  if (window.openModal) window.openModal(title, val || '', function (v) { v = String(v == null ? '' : v).trim(); if (v) cb(v); });
  else { var v = prompt(title, val || ''); if (v != null && v.trim()) cb(v.trim()); }
}
function confirmBox(msg, cb) { if (confirm(msg)) cb(); }

var css = document.createElement('style');
css.textContent =
'.sxe-btn{flex:none;margin-left:6px;padding:4px 10px;border-radius:999px;border:1px solid var(--line,#ddd);background:var(--card,#fff);color:var(--ink,#111);font-size:12px}' +
'#sxe{user-select:none;-webkit-user-select:none;position:fixed;inset:0;z-index:99990;background:var(--bg,#f6f6f6);color:var(--ink,#111);display:flex;flex-direction:column;font-size:14px}' +
'#sxe .sxe-hd{display:flex;align-items:center;gap:8px;padding:calc(env(safe-area-inset-top,0px) + 10px) 12px 8px;border-bottom:1px solid var(--line,#e5e5e5)}' +
'#sxe .sxe-hd b{flex:1;font-size:16px}' +
'#sxe button{font:inherit;color:inherit;border:1px solid var(--line,#ddd);background:var(--card,#fff);border-radius:8px;padding:5px 10px}' +
'#sxe .sxe-pri{background:#111;color:#fff;border-color:#111}' +
'#sxe .sxe-tabs{display:flex;gap:6px;overflow-x:auto;padding:8px 12px;flex:none}' +
'#sxe .sxe-tabs button{white-space:nowrap;border-radius:999px}#sxe .sxe-tabs .on{background:#111;color:#fff}' +
'#sxe .sxe-body{flex:1;overflow-y:auto;padding:4px 12px 90px;-webkit-overflow-scrolling:touch;scrollbar-width:thin}' +
'#sxe .sxe-tip{font-size:12px;opacity:.6;padding:4px 12px}' +
'#sxe .sxe-g{background:var(--card,#fff);border-radius:12px;margin:8px 0;border:1px solid var(--line,#eee);overflow:hidden}' +
'#sxe .sxe-gh{display:flex;align-items:center;gap:4px;padding:8px 10px;font-weight:600}' +
'#sxe .sxe-gh span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
'#sxe .sxe-gh button{padding:3px 7px;font-size:12px;font-weight:400}' +
'#sxe .sxe-c{display:flex;align-items:center;gap:6px;padding:8px 10px;border-top:1px solid var(--line,#f0f0f0);user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;touch-action:pan-y}' +
'#sxe .sxe-c span{flex:1;min-width:0;word-break:break-all}' +
'#sxe .sxe-c button{padding:2px 7px;font-size:12px}' +
'#sxe .sxe-drag{opacity:.35}#sxe .sxe-ghost{position:fixed;left:12px;right:12px;z-index:99999;pointer-events:none;background:#111;color:#fff;border-radius:10px;padding:10px;box-shadow:0 6px 20px rgba(0,0,0,.3)}' +
'#sxe .sxe-mark{height:3px;background:#111;margin:0 10px;border-radius:2px}' +
'#sxe .sxe-ft{position:absolute;left:0;right:0;bottom:0;display:flex;gap:8px;padding:10px 12px calc(env(safe-area-inset-bottom,0px) + 10px);background:var(--bg,#f6f6f6);border-top:1px solid var(--line,#e5e5e5)}#sxe .sxe-ft button{flex:1;padding:10px}';
document.head.appendChild(css);

window.__sysSrc = { SETS: SETS, model: function (id) { return curModel(id); } };
var S = null; // { sets, cur, models:{id:model}, open:{}, dirty:{} }
function model(id) {
  if (!S.models[id]) S.models[id] = curModel(id);
  return S.models[id];
}
function openEditor(liId) {
  var sets = (SETS[liId] || []).filter(function (s) { return DEFS[s[0]]; });
  if (!sets.length) { alert('该字卡数据尚未加载，请稍后再试'); return; }
  S = { sets: sets, cur: sets[0][0], models: {}, open: {}, dirty: {}, moves: [] };
  var mask = document.getElementById('modal-mask');
  if (mask) { S.modalParent = mask.parentNode; S.modalNext = mask.nextSibling; document.body.appendChild(mask); }
  var el = document.createElement('div'); el.id = 'sxe';
  document.body.appendChild(el);
  render();
}
function close(force) {
  var dirty = Object.keys(S.dirty).length;
  if (!force && dirty && !confirm('有未保存的修改，确定放弃吗？')) return;
  var mask = document.getElementById('modal-mask');
  if (mask && S.modalParent) S.modalParent.insertBefore(mask, S.modalNext && S.modalNext.parentNode === S.modalParent ? S.modalNext : null);
  var auto = S.auto;
  var el = document.getElementById('sxe'); if (el) el.remove(); S = null;
  if (auto && !force) reloadSoon(); // 离开页面时已自动存过：刷新一下让页面显示已保存的内容
}
/* 站内弹窗要带用户离开时调用：有改动→存好并刷新（返回 true，去向记在 sessionStorage）；没改动→直接收起（返回 false） */
function leaveTo(target) {
  if (!S) return false;
  try { if (Object.keys(S.dirty).length && persistDirty()) S.auto = 1; } catch (e) {}
  if (S.auto) { try { sessionStorage.setItem('aesop-go', target || 'chat'); } catch (e) {} close(false); return true; }
  close(true); return false;
}
window.__sysLeave = leaveTo;
function persistDirty() {
  var n = 0;
  Object.keys(S.dirty).forEach(function (id) {
    var m = S.models[id], prev = curModel(id);
    if (!save(id, m)) return;
    dropDcEdits(id);
    syncBlob(id, m);
    migrateGroupNames(id, prev, m);
    S.moves.forEach(function (mv) { if (mv[0] === id) moveCardState(id, mv[1], mv[2], mv[3]); });
    S.moves = S.moves.filter(function (mv) { return mv[0] !== id; });
    delete S.dirty[id]; n++;
  });
  return n;
}
function reloadSoon() {
  var done = false, p = mirrorFlush();
  function go() { if (done) return; done = true; location.reload(); }
  setTimeout(function () { p.then(go, go); }, 400);
  setTimeout(go, 2500);
}
function saveAll() {
  persistDirty();
  askPersist();
  close(true);
  if (window.toast) window.toast('已保存，正在刷新…');
  reloadSoon();
}
function resetCur() {
  confirmBox('把「' + curName() + '」恢复成系统原始内容？你在这里做的所有修改都会清除。', function () {
    S.models[S.cur] = clone(DEFS[S.cur]); S.dirty[S.cur] = 1; render();
  });
}
function curName() { var n = ''; S.sets.forEach(function (s) { if (s[0] === S.cur) n = s[1]; }); return n; }
function touch() { S.dirty[S.cur] = 1; }

/* 与可自定义字卡一致：按行/分组导入，组内导入去重，库内手动去重。 */
function importCards(m, raw, target, fixed) {
  var added = 0, dup = 0, created = 0, current = null;
  var lines = String(raw || '').split(/\r\n|\r|\n/).map(function (x) { return x.trim(); }).filter(Boolean);
  if (fixed) lines.forEach(function (line) {
    var match = line.match(/^[【\[](.*?)[】\]](.*)$/);
    if (match && match[1].trim() && !m.some(function (g) { return g.n === match[1].trim(); })) throw new Error('本类分组与功能绑定，请使用现有分组：' + match[1].trim());
  });
  function group(name) {
    var g = m.filter(function (g) { return g.n === name; })[0];
    if (!g) { g = { k: uid(), n: name, items: [] }; m.push(g); created++; }
    return g;
  }
  if (target) current = group(target);
  lines.forEach(function (line) {
    var match = line.match(/^[【\[](.*?)[】\]](.*)$/);
    if (match && match[1].trim()) { current = group(match[1].trim()); line = match[2].trim(); }
    if (!line) return;
    if (!current) current = fixed ? m[0] : group('未分组');
    if (!current) throw new Error('请先新建分组');
    if (current.items.some(function (i) { return i.t === line; })) dup++;
    else { current.items.push({ t: line }); added++; }
  });
  return { added: added, dup: dup, created: created };
}
function dedupeCards(m, apply) {
  var seen = new Set(), count = 0;
  m.forEach(function (g) {
    var kept = g.items.filter(function (i) {
      // 忽略来源 ID 等元数据，保留首张原始卡及其选项/权重。
      if (seen.has(i.t)) { count++; return false; }
      seen.add(i.t); return true;
    });
    if (apply) g.items = kept;
  });
  return count;
}
function selectedCards(m, selected, target) {
  var moved = [], count = 0;
  m.forEach(function (g, gi) {
    g.items = g.items.filter(function (i, ii) {
      if (!selected[gi + ':' + ii] || g === target) return true;
      moved.push(i); count++; return false;
    });
  });
  if (target) Array.prototype.push.apply(target.items, moved);
  return count;
}
function moveGroup(m, from, to) {
  if (from < 0 || from >= m.length || to < 0 || to >= m.length || from === to) return false;
  m.splice(to, 0, m.splice(from, 1)[0]); return true;
}
function renameGroup(m, index, name) {
  name = String(name || '').trim();
  if (!m[index] || !name || m.some(function (g, i) { return i !== index && g.n === name; })) return false;
  m[index].n = name; return true;
}

/* —— 停用字卡判定（读取各模块原有开关存储） —— */
function itemOff(id, g, it) {
  try {
    var st = window.activeStore ? window.activeStore() : null, t = it.t;
    var get = function (k) { try { return st ? st.get(k) : null; } catch (e) { return null; } };
    var pg = window.presetGroup, gk = g.k, gn = g.n;
    var pgOff = function (pid) { return !!(pg && pg.isOff && (pg.isOff(pid, gk) || pg.isOff(pid, gn))); };
    if (id.indexOf('dc:') === 0) {
      var api = window.defaultCardApiFor && st ? window.defaultCardApiFor(st) : null;
      return !!(api && api.isOff && api.isOff(id.slice(3), t));
    }
    if (id === 'mc:mood' || id === 'mc:heart' || id === 'mc:intent' || id === 'mc:status') return get('mc-off-' + id.slice(3) + ':' + t) === '1' || pgOff(id);
    if (id === 'mc:followup') return get('rc-off-' + gk + ':' + t) === '1' || pgOff('rc');
    if (id === 'tamood') return get('tm-off-' + gn + ':' + t) === '1' || get('tm-off-' + gk + ':' + t) === '1' || pgOff('tm');
    if (id === 'quote') return get('quote-off:' + t) === '1';
    if (id === 'loc') return get('loc-off-' + gk + ':' + t) === '1' || pgOff('loc');
    if (id === 'ck:daily') return get('ck-off-' + gk + ':' + t) === '1' || pgOff('cck');
    var bk = (META[id] || {}).blob;
    if (bk) {
      if (it.o && it.o.enabled === false) return true;
      var d = JSON.parse(get(bk) || 'null');
      if (d && Array.isArray(d.questions) && it.o) {
        for (var i = 0; i < d.questions.length; i++) { var q = d.questions[i]; if (q && q.id === it.o.id) return q.enabled === false; }
      }
    }
  } catch (e) {}
  return false;
}
function keepKey(id) { return 'xy-home-v2:sys-keep:' + id; }
function keepMap(id) { try { return JSON.parse(localStorage.getItem(keepKey(id)) || '{}') || {}; } catch (e) { return {}; } }
function isKept(id, it) { return !!keepMap(id)[it.t]; }
function setKept(id, it, on) { var k = keepMap(id); if (on) k[it.t] = 1; else delete k[it.t]; try { localStorage.setItem(keepKey(id), JSON.stringify(k)); } catch (e) {} dropIdbCopy(keepKey(id)); }
function removeOff(id, m, apply) {
  var n = 0;
  m.forEach(function (g) { var keep = g.items.filter(function (it) { var off = itemOff(id, g, it) && !isKept(id, it); if (off) n++; return !off; }); if (apply) g.items = keep; });
  return n;
}
/* —— 当前生效的字卡数据：覆盖层（或原始数据）+ 直接页面里改过的字（dc-edits） —— */
var DC_EDITS = 'xy-home-v2:dc-edits';
function dcEditsAll() { try { return JSON.parse(localStorage.getItem(DC_EDITS) || '{}') || {}; } catch (e) { return {}; } }
function curModel(id) {
  var m = clone(load(id) || DEFS[id] || []);
  if (id.indexOf('dc:') === 0) {
    var e = dcEditsAll()[id.slice(3)];
    if (e) Object.keys(e).forEach(function (o) { m.forEach(function (g) { g.items.forEach(function (it) { if (!it.o && it.t === o) it.t = e[o]; }); }); });
  }
  return m;
}
function dropDcEdits(id) {
  if (id.indexOf('dc:') !== 0) return;
  var e = dcEditsAll(), cat = id.slice(3); if (!e[cat]) return;
  delete e[cat]; try { localStorage.setItem(DC_EDITS, JSON.stringify(e)); } catch (x) {} mirrorSoon();
}

/* —— 改字 / 改分组名时，把停用、蓝色保留、整组停用状态跟着搬过去（所有联系人） —— */
var NS = 'xy-home-v2';
function nsList() {
  var set = {}; set[NS] = 1; set[NS + ':default'] = 1;
  try { for (var i = 0; i < localStorage.length; i++) { var mm = String(localStorage.key(i) || '').match(/^xy-home-v2:(default|c[0-9a-z]{5,}):/); if (mm) set[NS + ':' + mm[1]] = 1; } } catch (e) {}
  return Object.keys(set);
}
function stOf(ns) {
  if (window.xyStore) return window.xyStore(ns);
  return { get: function (k) { return localStorage.getItem(ns + ':' + k); }, set: function (k, v) { localStorage.setItem(ns + ':' + k, v); }, remove: function (k) { localStorage.removeItem(ns + ':' + k); } };
}
function moveFlag(oldK, newK) {
  if (!oldK || !newK || oldK === newK) return;
  nsList().forEach(function (ns) { try { var s = stOf(ns), v = s.get(oldK); if (v === '1') { s.set(newK, '1'); s.remove(oldK); } } catch (e) {} });
}
function offFlagKeys(id, g, t) {
  g = g || {};
  if (id.indexOf('dc:') === 0) return ['dc-off-' + id.slice(3) + ':' + t];
  if (/^mc:(mood|heart|intent|status)$/.test(id)) return ['mc-off-' + id.slice(3) + ':' + t];
  if (id === 'mc:followup') return ['rc-off-' + g.k + ':' + t];
  if (id === 'tamood') return g.n && g.n !== g.k ? ['tm-off-' + g.n + ':' + t, 'tm-off-' + g.k + ':' + t] : ['tm-off-' + g.k + ':' + t];
  if (id === 'quote') return ['quote-off:' + t];
  if (id === 'loc') return ['loc-off-' + g.k + ':' + t];
  if (id === 'ck:daily') return ['ck-off-' + g.k + ':' + t];
  return []; // 题库类按题目 ID 记开关，改字不影响
}
function moveCardState(id, g, oldT, newT) {
  if (!oldT || !newT || oldT === newT) return;
  var a = offFlagKeys(id, g, oldT), b = offFlagKeys(id, g, newT);
  a.forEach(function (k, i) { moveFlag(k, b[i]); });
  var km = keepMap(id);
  if (km[oldT]) { delete km[oldT]; km[newT] = 1; try { localStorage.setItem(keepKey(id), JSON.stringify(km)); } catch (e) {} dropIdbCopy(keepKey(id)); }
}
var PG_PID = { 'mc:mood': 'mc:mood', 'mc:heart': 'mc:heart', 'mc:intent': 'mc:intent', 'mc:status': 'mc:status', tamood: 'tm' };
function renameInList(s, key, field, oldN, newN) {
  try {
    var o = JSON.parse(s.get(key) || 'null'); if (!o || typeof o !== 'object' || !Array.isArray(o[field])) return;
    var i = o[field].indexOf(oldN); if (i < 0) return;
    o[field][i] = newN; s.set(key, JSON.stringify(o));
  } catch (e) {}
}
function renameState(id, oldN, newN) {
  if (!oldN || !newN || oldN === newN) return;
  nsList().forEach(function (ns) {
    var s = stOf(ns);
    if (id.indexOf('dc:') === 0) renameInList(s, 'dc-groups-off', id.slice(3), oldN, newN);
    if (PG_PID[id]) renameInList(s, 'pg-groups-off', PG_PID[id], oldN, newN);
  });
  if (id === 'tamood') {
    var from = 'tm-off-' + oldN + ':', hits = [];
    try { for (var i = 0; i < localStorage.length; i++) { var k = String(localStorage.key(i) || ''), mm = k.match(/^(xy-home-v2(?::(?:default|c[0-9a-z]{5,}))?):(.*)$/); if (mm && mm[2].indexOf(from) === 0) hits.push([mm[1], mm[2]]); } } catch (e) {}
    hits.forEach(function (h) { try { var s = stOf(h[0]); if (s.get(h[1]) === '1') { s.set('tm-off-' + newN + ':' + h[1].slice(from.length), '1'); s.remove(h[1]); } } catch (e) {} });
  }
}
function migrateGroupNames(id, prev, m) {
  var was = {}; (prev || []).forEach(function (g) { if (g && g.k != null) was[g.k] = g.n; });
  (m || []).forEach(function (g) { if (g && was[g.k] != null && was[g.k] !== g.n) renameState(id, was[g.k], g.n); });
}
window.__sysMoveCardState = moveCardState;

/* —— 增量合并：本机优先，只补进文件里有而本机没有的分组和字卡 —— */
function mergeModel(cur, inc) {
  var out = clone(cur || []), have = {}, added = 0, groups = 0;
  out.forEach(function (g) { (g.items || []).forEach(function (it) { have[it.t] = 1; }); });
  (Array.isArray(inc) ? inc : []).forEach(function (g) {
    if (!g || !Array.isArray(g.items)) return;
    var t = null;
    out.forEach(function (x) { if (!t && x.k === g.k) t = x; });
    if (!t) out.forEach(function (x) { if (!t && x.n === g.n) t = x; });
    if (!t) { t = clone(g); t.items = []; out.push(t); groups++; }
    g.items.forEach(function (it) { if (it && it.t != null && !have[it.t]) { t.items.push(clone(it)); have[it.t] = 1; added++; } });
  });
  return { model: out, added: added, groups: groups };
}
function sysMergePack(p) {
  var r = { ovr: 0, merged: 0, added: 0, keep: 0, fail: 0 }, ks = (p && p.keys) || {};
  var val = function (k) { var v = ks[k]; if (v == null) return null; try { return typeof v === 'string' ? JSON.parse(v) : v; } catch (e) { return null; } };
  var incEdits = val(DC_EDITS); if (!incEdits || typeof incEdits !== 'object' || Array.isArray(incEdits)) incEdits = {};
  var ids = {};
  Object.keys(ks).forEach(function (k) { if (k.indexOf(PFX) === 0) ids[k.slice(PFX.length)] = 1; });
  Object.keys(incEdits).forEach(function (cat) { ids['dc:' + cat] = 1; });
  Object.keys(ids).forEach(function (id) {
    var inc = val(PFX + id), cat = id.indexOf('dc:') === 0 ? id.slice(3) : '', e = cat ? incEdits[cat] : null;
    if (inc != null && !Array.isArray(inc)) return;
    var mine = dcEditsAll(), touched = !!load(id) || !!(cat && mine[cat]);
    try {
      if (!touched) { // 本机这一类没动过：直接用文件里的样子
        if (inc) localStorage.setItem(PFX + id, JSON.stringify(inc));
        if (e) { mine[cat] = e; localStorage.setItem(DC_EDITS, JSON.stringify(mine)); }
        if (inc) dropIdbCopy(PFX + id);
        r.ovr++; return;
      }
      var eff = clone(inc || DEFS[id] || []);
      if (e) Object.keys(e).forEach(function (o) { eff.forEach(function (g) { (g.items || []).forEach(function (it) { if (!it.o && it.t === o) it.t = e[o]; }); }); });
      var m = mergeModel(curModel(id), eff);
      localStorage.setItem(PFX + id, JSON.stringify(m.model)); dropIdbCopy(PFX + id); dropDcEdits(id);
      r.merged++; r.added += m.added;
    } catch (x) { r.fail++; }
  });
  Object.keys(ks).forEach(function (k) {
    if (!/^xy-home-v2:sys-keep:/.test(k)) return;
    var inc = val(k); if (!inc || typeof inc !== 'object' || Array.isArray(inc)) return;
    var cur = {}; try { cur = JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (x) { cur = {}; }
    Object.keys(inc).forEach(function (t) { if (inc[t]) cur[t] = 1; });
    try { localStorage.setItem(k, JSON.stringify(cur)); dropIdbCopy(k); r.keep++; } catch (x) { r.fail++; }
  });
  mirrorSoon();
  return r;
}
window.__sysMergePack = sysMergePack;
window.__sysTools = { mergeModel: mergeModel, curModel: curModel, moveCardState: moveCardState, renameState: renameState, migrateGroupNames: migrateGroupNames, sysPack: sysPack, sysUnpack: sysUnpack, sysPackCount: sysPackCount, removeOff: removeOff, setKept: setKept,  importCards: importCards, dedupeCards: dedupeCards, selectedCards: selectedCards, moveGroup: moveGroup, renameGroup: renameGroup };
function notify(text) { if (window.toast) window.toast(text); else alert(text); }
function toolIcon(id) { var el = document.getElementById(id); var svg = el && el.querySelector('svg'); return svg ? svg.outerHTML : ''; }
function batchImport() {
  var id = S.cur, m = model(id), fixed = !!(META[id] || {}).fixed;
  function done(raw, target) {
    if (!S || S.cur !== id) return;
    try {
      var result = importCards(m, raw, target, fixed);
      if (result.added || result.created) { touch(); render(); }
      notify('已导入 ' + result.added + ' 条字卡' + (result.dup ? '，自动去重 ' + result.dup + ' 条' : ''));
    } catch (e) { notify(e.message); }
  }
  if (window.openModal) window.openModal('批量导入字卡（一行一个）', '', done, {
    big: true, textarea: true, textareaRows: 14, txtImport: true,
    textareaPlaceholder: '【日常】\n你今天真好看\n我想你了', groups: m.map(function (g) { return g.n; })
  });
  else { var raw = prompt('批量导入字卡（一行一个）'); if (raw != null) done(raw); }
}
function bulkMove() {
  var m = model(S.cur);
  if (!Object.keys(S.selected || {}).length) { notify('请先勾选字卡'); return; }
  if (!m.length) return;
  function done(name) {
    var target = m.filter(function (g) { return g.n === name; })[0]; if (!target) return;
    var count = selectedCards(m, S.selected, target); S.selected = {};
    if (count) touch(); render(); notify('已移动 ' + count + ' 张字卡');
  }
  if (window.openModal) window.openModal('移动到分组', '', done, {
    noInput: true, pills: m.map(function (g) { return { label: g.n, value: g.n }; }), pill: m[0].n
  });
  else { var name = prompt('移动到分组', m[0].n); if (name) done(name); }
}

css.textContent += '#sxe .sxe-off{flex:none;font-style:normal;font-size:11px;line-height:1;color:#d32f2f;background:#fdecea;border:1px solid #e57373;border-radius:4px;padding:3px 5px}#sxe .sxe-tools .sxe-deloff{grid-column:1/-1;color:#d33;border-color:#f3b4b4}#sxe .sxe-tools{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;padding:8px 12px;flex:none}#sxe .sxe-tools button{display:flex;align-items:center;justify-content:center;gap:5px;min-width:0;padding:8px;font-size:13px}#sxe .sxe-tools svg{width:16px;height:16px;flex:none}#sxe .sxe-gh{flex-wrap:wrap}#sxe .sxe-gh span{flex-basis:100%}#sxe .sxe-search{margin:0 12px 8px;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--input-bg);color:var(--ink);min-width:0}#sxe .sxe-c input{accent-color:var(--btn-bg);width:18px;height:18px;flex:none}#sxe .sxe-ft{flex-wrap:wrap}#sxe .sxe-ft small{flex-basis:100%;color:var(--muted)}#sxe .sxe-body{padding-bottom:140px}#sxe .sxe-pri,#sxe .sxe-tabs .on{background:var(--btn-bg);color:var(--btn-ink);border-color:var(--btn-bg)}';
css.textContent += '#sxe .sxe-keep{flex:none;width:36px;height:20px;padding:0!important;border-radius:10px!important;border:1px solid #9bb8e6!important;background:#dfe6f0!important;position:relative}#sxe .sxe-keep i{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.3);transition:left .15s}#sxe .sxe-keep.on{background:#1e88e5!important;border-color:#1e88e5!important}#sxe .sxe-keep.on i{left:18px}';
css.textContent += 'body:has(#sxe)>#modal-mask{position:fixed;z-index:100010}#sxe{background:var(--page-bg)}#sxe button,#sxe .sxe-g{background:var(--card-bg)}';
css.textContent += '#sxe .sxe-gmask{position:absolute;inset:0;z-index:2;background:var(--overlay-bg);display:flex;align-items:center;justify-content:center;padding:16px}#sxe .sxe-gpanel{width:min(400px,100%);max-height:72dvh;display:flex;flex-direction:column;background:var(--card-bg);border:1px solid var(--line);border-radius:8px;overflow:hidden}#sxe .sxe-gtitle{display:flex;align-items:center;gap:8px;padding:12px;border-bottom:1px solid var(--line)}#sxe .sxe-gtitle b{flex:1;min-width:0}#sxe .sxe-glist{overflow-y:auto;overscroll-behavior:contain;min-height:0;scrollbar-width:thin;padding:0 12px}#sxe .sxe-grow{display:flex;align-items:center;gap:10px;min-height:52px;border-bottom:1px solid var(--line);touch-action:pan-y;-webkit-touch-callout:none}#sxe .sxe-grow>span{flex:1;min-width:0;overflow-wrap:anywhere}#sxe .sxe-handle{color:var(--muted);font-size:20px}#sxe .sxe-grow small{color:var(--muted)}#sxe .sxe-gfooter{padding:10px 12px;display:flex;gap:8px;border-top:1px solid var(--line)}#sxe .sxe-gfooter button{flex:1}#sxe .sxe-grename{display:flex;gap:6px;padding:10px 12px;flex-wrap:wrap;border-top:1px solid var(--line)}#sxe .sxe-grename input{width:100%;padding:10px;background:var(--input-bg);color:var(--ink);border:1px solid var(--line);border-radius:8px;user-select:text;-webkit-user-select:text}#sxe .sxe-ghost{background:var(--btn-bg);color:var(--btn-ink)}';

function render() {
  var el = document.getElementById('sxe'); if (!el) return;
  var id = S.cur, m = model(id), fixed = !!(META[id] || {}).fixed;
  var st = el.querySelector('.sxe-body'); var top = st ? st.scrollTop : 0;
  var h = '<div class="sxe-hd"><b>编辑 · ' + esc(curName()) + '</b><button data-a="reset">恢复默认</button><button data-a="close">关闭</button></div>';
  if (S.sets.length > 1) h += '<div class="sxe-tabs">' + S.sets.map(function (s) { return '<button data-tab="' + s[0] + '" class="' + (s[0] === id ? 'on' : '') + '">' + esc(s[1]) + (S.dirty[s[0]] ? ' •' : '') + '</button>'; }).join('') + '</div>';
  h += '<div class="sxe-tools"><button class="cc-tool" data-a="groups">' + toolIcon('cc-new-group') + '管理分组</button><button class="cc-tool" data-a="import">' + toolIcon('cc-import') + '批量导入</button><button class="cc-tool" data-a="manage">' + toolIcon('cc-manage-cards') + '管理字卡</button><button class="cc-tool" data-a="dedupe">' + toolIcon('cc-dedupe') + '去重复</button><button class="cc-tool sxe-deloff" data-a="deloff">删除停用字卡</button></div>';
  if (S.mode === 'manage') h += '<input data-ce-done="1" class="sxe-search" aria-label="搜索字卡" placeholder="搜索字卡" value="' + esc(S.query || '') + '">';
  h += '<div class="sxe-body">';
  m.forEach(function (g, gi) {
    if (S.mode === 'manage' && S.query && !g.items.some(function (it) { return it.t.toLowerCase().indexOf(S.query.toLowerCase()) >= 0; })) return;
    var open = S.mode === 'manage' || S.open[id + '|' + gi];
    h += '<div class="sxe-g" data-g="' + gi + '"><div class="sxe-gh" data-g="' + gi + '"><span data-a="tog">' + (open ? '▾ ' : '▸ ') + esc(g.n) + ' <small style="opacity:.5;font-weight:400">(' + g.items.length + ')</small></span>' +
      '<button data-a="add">＋字卡</button><button data-a="ren">编辑</button><button data-a="gup">↑</button><button data-a="gdn">↓</button>' + (fixed ? '' : '<button data-a="gdel">删</button>') + '</div>';
    if (open && S.mode !== 'groups') g.items.forEach(function (it, ii) {
      if (S.mode === 'manage' && S.query && it.t.toLowerCase().indexOf(S.query.toLowerCase()) < 0) return;
      h += '<div class="sxe-c" data-g="' + gi + '" data-i="' + ii + '">' + (S.mode === 'manage' ? '<input type="checkbox" data-select="' + gi + ':' + ii + '" aria-label="选择字卡" ' + ((S.selected || {})[gi + ':' + ii] ? 'checked' : '') + '>' : '') + '<span>' + esc(it.t) + '</span>' + (itemOff(S.cur, g, it) ? '<em class="sxe-off">已停用</em><button class="sxe-keep' + (isKept(S.cur, it) ? ' on' : '') + '" data-a="keep" role="switch" aria-checked="' + isKept(S.cur, it) + '" aria-label="保留，不被一键删除"><i></i></button>' : '') + '<button data-a="edit">编辑</button>' + (S.mode === 'manage' ? '' : '<button data-a="del">删除</button>') + '</div>';
    });
    h += '</div>';
  });
  if (!fixed) h += '<button data-a="gnew" style="width:100%;margin-top:8px;padding:10px">＋ 新建分组</button>';
  h += '</div><div class="sxe-ft">';
  if (S.mode === 'manage') h += '<small>已选 ' + Object.keys(S.selected || {}).length + ' 张</small><button data-a="all">全选</button><button data-a="bulkdel">删除</button><button data-a="bulkmove">移动</button><button data-a="exitmode">退出</button>';
  else if (S.mode === 'groups') h += '<button data-a="exitmode">完成分组管理</button>';
  h += '<button data-a="close">取消</button><button class="sxe-pri" data-a="save">保存</button></div>';
  if (S.groupsOpen) {
    h += '<div class="sxe-gmask"><section class="sxe-gpanel" role="dialog" aria-modal="true" aria-label="管理分组"><div class="sxe-gtitle"><b>管理分组 · ' + esc(curName()) + '</b><button data-a="groupsclose" aria-label="关闭分组管理">✕</button></div><div class="sxe-glist">';
    m.forEach(function (g, gi) {
      h += '<div class="sxe-grow" data-g="' + gi + '"><i class="sxe-handle" aria-hidden="true">≡</i><span>' + esc(g.n) + '</span><small>' + g.items.length + '</small><button data-a="grename">改名</button>' + (fixed ? '' : '<button data-a="gdel">删</button>') + '</div>';
    });
    h += '</div>';
    if (S.renameIndex != null && m[S.renameIndex]) h += '<form class="sxe-grename"><input data-ce-done="1" aria-label="分组名字" value="' + esc(m[S.renameIndex].n) + '"><button type="submit">确认改名</button><button type="button" data-a="grenamecancel">取消</button></form>';
    h += '<div class="sxe-gfooter">' + (fixed ? '' : '<button data-a="gnew">＋ 新建分组</button>') + '<button data-a="groupsclose">完成</button></div></section></div>';
  }
  el.innerHTML = h;
  el.querySelector('.sxe-body').scrollTop = top;
}

document.addEventListener('submit', function (e) {
  if (!S || !e.target.matches('#sxe .sxe-grename')) return;
  e.preventDefault();
  if (!renameGroup(model(S.cur), S.renameIndex, e.target.querySelector('input').value)) { notify('分组名称不能为空，也不能与其他分组重名'); return; }
  S.renameIndex = null; touch(); render();
});

document.addEventListener('input', function (e) {
  if (!S || e.isComposing || !e.target.matches('#sxe .sxe-search')) return;
  var start = e.target.selectionStart; S.query = e.target.value; render();
  var input = document.querySelector('#sxe .sxe-search'); input.focus(); input.setSelectionRange(start, start);
});
document.addEventListener('compositionend', function (e) {
  if (e.target.matches('#sxe .sxe-search')) e.target.dispatchEvent(new Event('input', { bubbles: true }));
});
document.addEventListener('change', function (e) {
  if (!S || !e.target.matches('#sxe [data-select]')) return;
  S.selected = S.selected || {};
  if (e.target.checked) S.selected[e.target.dataset.select] = true; else delete S.selected[e.target.dataset.select];
  render();
});

document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('.sxe-btn');
  if (b) { e.preventDefault(); e.stopPropagation(); openEditor(b.dataset.li); return; }
  if (!S || !e.target.closest('#sxe')) return;
  if (S.justDragged) return;
  if (e.target.matches('.sxe-gmask')) { S.groupsOpen = false; S.renameIndex = null; render(); return; }
  var t = e.target.closest('[data-tab]');
  if (t) { S.cur = t.dataset.tab; S.selected = {}; S.query = ''; render(); return; }
  var a = e.target.closest('[data-a]'); if (!a) return;
  var act = a.dataset.a, m = model(S.cur);
  var row = a.closest('[data-g]'); var gi = row ? +row.dataset.g : -1; var g = m[gi];
  var ci = a.closest('.sxe-c'); var ii = ci ? +ci.dataset.i : -1;
  var okey = S.cur + '|' + gi;
  switch (act) {
    case 'groups': S.groupsOpen = true; S.renameIndex = null; render(); break;
    case 'groupsclose': S.groupsOpen = false; S.renameIndex = null; render(); break;
    case 'grename': S.renameIndex = gi; render(); var inp = document.querySelector('#sxe .sxe-grename input'); if (inp) inp.focus(); break;
    case 'grenamecancel': S.renameIndex = null; render(); break;
    case 'manage': S.mode = S.mode === 'manage' ? '' : 'manage'; S.selected = {}; S.query = ''; render(); break;
    case 'exitmode': S.mode = ''; S.selected = {}; S.query = ''; render(); break;
    case 'import': batchImport(); break;
    case 'all':
      var keys = [];
      m.forEach(function (g, gi) { g.items.forEach(function (it, ii) { if (!S.query || it.t.toLowerCase().indexOf(S.query.toLowerCase()) >= 0) keys.push(gi + ':' + ii); }); });
      var all = keys.length && keys.every(function (k) { return (S.selected || {})[k]; });
      S.selected = S.selected || {}; keys.forEach(function (k) { if (all) delete S.selected[k]; else S.selected[k] = true; }); render(); break;
    case 'bulkdel':
      var count = Object.keys(S.selected || {}).length;
      if (!count) { notify('请先勾选字卡'); break; }
      confirmBox('删除选中的 ' + count + ' 张字卡？', function () { selectedCards(m, S.selected); S.selected = {}; touch(); render(); }); break;
    case 'bulkmove': bulkMove(); break;
    case 'dedupe':
      var total = S.sets.reduce(function (n, s) { return n + dedupeCards(model(s[0]), false); }, 0);
      if (!total) { notify('没有发现重复字卡'); break; }
      confirmBox('去重 ' + total + ' 张重复字卡？保留每类中最先出现的字卡。', function () {
        S.sets.forEach(function (s) { if (dedupeCards(model(s[0]), true)) S.dirty[s[0]] = 1; });
        S.selected = {}; render(); notify('已去重 ' + total + ' 张字卡');
      }); break;
    case 'deloff':
      var offN = S.sets.reduce(function (n, s) { return n + removeOff(s[0], model(s[0]), false); }, 0);
      if (!offN) { notify('没有停用的字卡'); break; }
      confirmBox('一键删除 ' + offN + ' 张停用字卡？点「保存」后生效。', function () {
        S.sets.forEach(function (s) { if (removeOff(s[0], model(s[0]), true)) S.dirty[s[0]] = 1; });
        S.selected = {}; render(); notify('已删除 ' + offN + ' 张停用字卡');
      }); break;
    case 'close': close(); break;
    case 'save': saveAll(); break;
    case 'reset': resetCur(); break;
    case 'tog': S.open[okey] = !S.open[okey]; render(); break;
    case 'add': ask('新增字卡（' + g.n + '）', '', function (v) { v.split(/\n+/).forEach(function (x) { x = x.trim(); if (x) g.items.push({ t: x }); }); S.open[okey] = true; touch(); render(); }); break;
    case 'ren': ask('分组改名', g.n, function (v) { g.n = v; touch(); render(); }); break;
    case 'gup': case 'gdn':
      var j = act === 'gup' ? gi - 1 : gi + 1; if (j < 0 || j >= m.length) return;
      var ok = S.open[okey], oj = S.open[S.cur + '|' + j];
      m.splice(j, 0, m.splice(gi, 1)[0]); S.open[S.cur + '|' + j] = ok; S.open[okey] = oj; S.selected = {}; touch(); render(); break;
    case 'gdel': confirmBox('删除分组「' + g.n + '」以及其中 ' + g.items.length + ' 张字卡？', function () { m.splice(gi, 1); S.open = {}; S.selected = {}; touch(); render(); }); break;
    case 'gnew': ask('新分组名字', '', function (v) { if (m.some(function (g) { return g.n === v; })) { notify('分组「' + v + '」已存在'); return; } m.push({ k: uid(), n: v, items: [] }); S.open[S.cur + '|' + (m.length - 1)] = true; touch(); render(); }); break;
    case 'keep': setKept(S.cur, g.items[ii], !isKept(S.cur, g.items[ii])); render(); break;
    case 'edit': ask('编辑字卡', g.items[ii].t, function (v) { var old = g.items[ii].t; if (v === old) return; g.items[ii].t = v; S.moves.push([S.cur, g, old, v]); touch(); render(); }); break;
    case 'del': confirmBox('删除这张字卡？\n' + g.items[ii].t, function () { g.items.splice(ii, 1); touch(); render(); }); break;
  }
}, true);
if (window.mxSwipeDel) window.mxSwipeDel('#sxe .sxe-c', function (el) { var m = model(S.cur), g = m[+el.dataset.g]; if (!g || !g.items[+el.dataset.i]) return; g.items.splice(+el.dataset.i, 1); S.selected = {}; touch(); render(); notify('已删除 1 张字卡'); });

/* 长按拖动 */
var D = null;
function pt(e) { var p = e.touches ? e.touches[0] || e.changedTouches[0] : e; return { x: p.clientX, y: p.clientY }; }
function onDown(e) {
  if (!S || D || e.target.closest('button,input')) return;
  var c = e.target.closest && e.target.closest('#sxe .sxe-grow');
  var group = !!c;
  if (!group) { if (S.mode === 'manage' || S.groupsOpen) return; c = e.target.closest('#sxe .sxe-c'); }
  if (!c) return;
  var p = pt(e);
  D = { c: c, group: group, x: p.x, y: p.y, on: false, timer: setTimeout(function () { startDrag(p); }, 450) };
}
function startDrag(p) {
  if (!D) return; D.on = true;
  try { navigator.vibrate && navigator.vibrate(15); } catch (e) {}
  D.c.classList.add('sxe-drag');
  D.ghost = document.createElement('div'); D.ghost.className = 'sxe-ghost'; D.ghost.textContent = D.c.querySelector('span').textContent;
  document.getElementById('sxe').appendChild(D.ghost);
  D.mark = document.createElement('div'); D.mark.className = 'sxe-mark';
  moveDrag(p);
  if (D.group) {
    function autoScroll() {
      if (!D || !D.on || !D.group) return;
      if (D.last) moveDrag(D.last);
      D.raf = requestAnimationFrame(autoScroll);
    }
    D.raf = requestAnimationFrame(autoScroll);
  }
}
function moveDrag(p) {
  D.last = p;
  D.ghost.style.top = (p.y - 20) + 'px';
  D.ghost.style.display = 'none';
  var under = document.elementFromPoint(p.x, p.y); D.ghost.style.display = '';
  var body = document.querySelector(D.group ? '#sxe .sxe-glist' : '#sxe .sxe-body'); var r = body.getBoundingClientRect();
  if (p.y < r.top + 40) body.scrollTop -= 12; else if (p.y > r.bottom - 40) body.scrollTop += 12;
  if (D.group) {
    var rows = Array.prototype.slice.call(body.querySelectorAll('.sxe-grow'));
    var target = rows.length;
    rows.some(function (row, index) { var rr = row.getBoundingClientRect(); if (p.y < rr.top + rr.height / 2) { target = index; return true; } return false; });
    D.tg = target;
    if (rows[target]) body.insertBefore(D.mark, rows[target]); else body.appendChild(D.mark);
    return;
  }
  if (!under) return;
  var row = under.closest('.sxe-c'), gh = under.closest('.sxe-gh');
  if (row && row !== D.c) {
    var rr = row.getBoundingClientRect(); var after = p.y > rr.top + rr.height / 2;
    D.tg = +row.dataset.g; D.ti = +row.dataset.i + (after ? 1 : 0);
    row.parentNode.insertBefore(D.mark, after ? row.nextSibling : row);
  } else if (gh) {
    D.tg = +gh.dataset.g; D.ti = 0; gh.parentNode.insertBefore(D.mark, gh.nextSibling);
  }
}
function onMove(e) {
  if (!D) return; var p = pt(e);
  if (!D.on) { if (Math.abs(p.x - D.x) > 8 || Math.abs(p.y - D.y) > 8) { clearTimeout(D.timer); D = null; } return; }
  e.preventDefault(); moveDrag(p);
}
function onUp(e) {
  if (!D) return; clearTimeout(D.timer);
  if (D.raf) cancelAnimationFrame(D.raf);
  if (e && e.type === 'touchcancel') { if (D.ghost) D.ghost.remove(); if (D.mark) D.mark.remove(); D.c.classList.remove('sxe-drag'); D = null; return; }
  if (D.on) {
    var m = model(S.cur), sg = +D.c.dataset.g, si = +D.c.dataset.i;
    if (D.group && D.tg != null) {
      var dest = D.tg > sg ? D.tg - 1 : D.tg;
      if (moveGroup(m, sg, dest)) { S.open = {}; S.selected = {}; S.renameIndex = null; touch(); }
    } else if (D.tg != null) {
      var it = m[sg].items.splice(si, 1)[0], ti = D.ti;
      if (D.tg === sg && ti > si) ti--;
      m[D.tg].items.splice(ti, 0, it); S.open[S.cur + '|' + D.tg] = true; touch();
    }
    S.justDragged = true; setTimeout(function () { if (S) S.justDragged = false; }, 300);
    render();
  }
  D = null;
}
window.addEventListener('touchstart', onDown, { passive: true, capture: true });
window.addEventListener('touchmove', onMove, { passive: false, capture: true });
window.addEventListener('touchend', onUp, true); window.addEventListener('touchcancel', onUp, true);
window.addEventListener('mousedown', onDown, true); window.addEventListener('mousemove', function (e) { if (D) onMove(e); }, true); window.addEventListener('mouseup', onUp, true);
document.addEventListener('contextmenu', function (e) { if (e.target.closest && e.target.closest('#sxe .sxe-c,#sxe .sxe-grow')) e.preventDefault(); });

/* 在各系统预设入口上放「编辑」按钮 */
function inject() {
  Object.keys(SETS).forEach(function (li) {
    var el = document.getElementById(li);
    if (!el || el.querySelector('.sxe-btn')) return;
    var b = document.createElement('button'); b.className = 'sxe-btn'; b.dataset.li = li; b.textContent = '编辑';
    el.appendChild(b);
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', inject); else inject();
setTimeout(inject, 1500);

/* —— 直接进入的系统预设字卡页面：停用字卡旁的蓝色保留开关 + 分组「编辑」改名 —— */
(function () {
  var st = document.createElement('style');
  st.textContent = '.sxk{flex:none;display:inline-block;vertical-align:middle;margin:0 6px;width:36px;height:20px;padding:0;border-radius:10px;border:1px solid #9bb8e6;background:#dfe6f0;position:relative;cursor:pointer}.sxk i{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.3);transition:left .15s}.sxk.on{background:#1e88e5;border-color:#1e88e5}.sxk.on i{left:18px}.sxk-tag{flex:none;font-style:normal;font-size:11px;line-height:1;color:#d32f2f;background:#fdecea;border:1px solid #e57373;border-radius:4px;padding:3px 5px;margin-left:6px;vertical-align:middle}.sxg-edit{flex:none;margin-left:8px;padding:2px 10px;border-radius:999px;border:1px solid var(--line,#ddd);background:var(--card,#fff);color:var(--ink,#111);font-size:12px;font-weight:normal;vertical-align:middle}';
  document.head.appendChild(st);
  function rowInfo(el) {
    var d = el.dataset, it = { t: d.sxt || '', o: d.sxq ? { id: d.sxq } : null };
    return { id: d.sxid, g: { k: d.sxg || '', n: d.sxg || '' }, it: it };
  }
  function findGroup(m, key) { for (var i = 0; i < m.length; i++) if (m[i].k === key || m[i].n === key) return i; return -1; }
  function nextRow(h) { for (var n = h.nextElementSibling; n; n = n.nextElementSibling) { if (n.matches && n.matches('[data-sxid]')) return n; if (n.matches && n.matches('.cc-group-header,.preset-cat-bar')) return null; } return null; }
  function scan(root) {
    root = root || document;
    var rows = root.querySelectorAll ? Array.from(root.querySelectorAll('[data-sxid]')) : [];
    if (root.matches && root.matches('[data-sxid]')) rows.push(root);
    rows.forEach(function (el) {
      if (el.closest('#sxe')) return;
      var r = rowInfo(el); if (!DEFS[r.id]) return;
      var off = false; try { off = itemOff(r.id, r.g, r.it); } catch (e) {}
      var sw = el.querySelector(':scope > .sxk'), tag = el.querySelector(':scope > .sxk-tag');
      if (!off) { if (sw) sw.remove(); if (tag) tag.remove(); return; }
      var kept = isKept(r.id, r.it);
      if (!sw) {
        tag = document.createElement('em'); tag.className = 'sxk-tag'; tag.textContent = '已停用';
        sw = document.createElement('button'); sw.type = 'button'; sw.className = 'sxk'; sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-label', '保留，不被一键删除'); sw.innerHTML = '<i></i>';
        var last = el.lastElementChild;
        el.insertBefore(tag, last); el.insertBefore(sw, last);
      }
      sw.classList.toggle('on', kept); sw.setAttribute('aria-checked', String(kept));
    });
    if (root !== document) return;
    document.querySelectorAll('.cc-group-header,.preset-cat-bar').forEach(function (h) {
      if (h.closest('#sxe') || h.querySelector('.sxg-edit')) return;
      var row = nextRow(h); if (!row || !DEFS[row.dataset.sxid] || !row.dataset.sxg || row.dataset.sxg === 'all') return;
      var b = document.createElement('button'); b.type = 'button'; b.className = 'sxg-edit'; b.textContent = '编辑';
      b.__g = [row.dataset.sxid, row.dataset.sxg];
      var tgt = h.matches('.preset-cat-bar') ? (h.firstElementChild || h) : h;
      tgt.appendChild(b);
    });
  }
  function patchText(root, o, n) {
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), t;
    while ((t = w.nextNode())) {
      if (t.parentNode && t.parentNode.closest && t.parentNode.closest('button')) continue;
      var v = t.nodeValue;
      if (v.trim() === o) t.nodeValue = v.replace(o, n);
      else if (v.indexOf('「' + o + '」') >= 0) t.nodeValue = v.split('「' + o + '」').join('「' + n + '」');
    }
  }
  window.__sysDecorateRow = function (el) { try { scan(el); } catch (e) {} };
  var t = 0; function later() { clearTimeout(t); t = setTimeout(function () { scan(); }, 60); }
  // 同步装饰新插入的行（在绘制前完成），避免虚拟列表滑动时开关/标签闪现、行高跳动
  new MutationObserver(function (ms) {
    ms.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.nodeType === 1 && !(n.classList && (n.classList.contains('sxk') || n.classList.contains('sxk-tag') || n.classList.contains('sxg-edit')))) scan(n); }); });
    later();
  }).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('change', later, true);
  document.addEventListener('click', function (e) {
    var sw = e.target.closest && e.target.closest('.sxk');
    if (sw) {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      var r = rowInfo(sw.parentNode), on = !isKept(r.id, r.it);
      setKept(r.id, r.it, on); sw.classList.toggle('on', on); sw.setAttribute('aria-checked', String(on));
      notify(on ? '已保留：一键删除停用字卡时不会删掉它' : '已取消保留');
      return;
    }
    var b = e.target.closest && e.target.closest('.sxg-edit');
    if (b) {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      var id = b.__g[0], m = curModel(id), gi = findGroup(m, b.__g[1]), hd = b.parentNode && b.closest('.cc-group-header,.preset-cat-bar');
      if (gi < 0) { notify('没找到这个分组'); return; }
      var oldN = m[gi].n, gk = m[gi].k;
      ask('编辑分组名字', oldN, function (v) {
        if (v === oldN) return;
        if (!renameGroup(m, gi, v)) { notify('名字不能重复'); return; }
        if (!save(id, m)) return;
        dropDcEdits(id); syncBlob(id, m);
        renameState(id, oldN, m[gi].n);
        liveRename(id, gk, oldN, m[gi].n);
        if (b.__g[1] === oldN) b.__g[1] = m[gi].n;
        try { document.dispatchEvent(new CustomEvent('sys-card-removed', { detail: { id: id, renamed: true, from: oldN, to: m[gi].n } })); } catch (x) {}
        if (hd && hd.isConnected) patchText(hd, oldN, m[gi].n);
        later();
        notify('已改名');
      });
      return;
    }
    later();
  }, true);
  later();
})();
})();

// 自愈：localStorage 里缺了系统预设覆盖层 → 先从主库里的旧副本补，再从独立镜像补；补到了就刷新一次
(function(){
  function healOld(){
    if (!window.idbListKeys || !window.idbGet) return Promise.resolve(0);
    return Promise.resolve(window.idbListKeys()).then(function(keys){
      var re=/^xy-home-v2:(sys-ovr:|sys-keep:|dc-edits$)/, miss=(Array.isArray(keys)?keys:[]).filter(function(k){return re.test(k)&&localStorage.getItem(k)==null;});
      return Promise.all(miss.map(function(k){return Promise.resolve(window.idbGet(k)).then(function(v){
        if(v==null) return 0; try{localStorage.setItem(k, typeof v==='string'?v:JSON.stringify(v));}catch(e){return 0;} try{window.idbDelete&&window.idbDelete(k);}catch(e2){} return 1;
      });})).then(function(r){ return r.filter(Boolean).length; });
    }).catch(function(){ return 0; });
  }
  function heal(){
    var M = window.__sysMirror; if (!M) return;
    M.persist();
    healOld().then(function(a){
      return M.boot().then(function(b){ return a + b; }, function(){ return a; });
    }).then(function(n){
      if (!n) return;
      M.flush();
      if (!sessionStorage.getItem('sys-heal')) { sessionStorage.setItem('sys-heal','1'); setTimeout(function(){ location.reload(); }, 300); }
    }).catch(function(){});
  }
  setTimeout(heal, 1200);
})();
