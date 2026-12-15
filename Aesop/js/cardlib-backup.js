/* 仅字卡库（全部字卡）导出 / 增量合并导入
   文件形状：{ app:'aesop-cardlib', v:1, time, keys:{ 完整键: 字符串值 }, media:{ 图片哈希: dataURL } }
   导入只做增量合并：本机已有的字卡、分组、开关一律保留，只补进本机没有的。 */
(function () {
var G = 'xy-home-v2', MARK = 'aesop-cardlib';
var SYS_RE = /^(sys-ovr:|sys-keep:|dc-edits$)/;
var TA_RE = /^ta-(ask|choose|curious|roast|checkin|invite)$/;
/* —— 键分类 —— */
function split(full) {
  var m = String(full || '').match(/^xy-home-v2(?::(default|c[0-9a-z]{5,}))?:([\s\S]+)$/);
  return m ? { cid: m[1] || '', rest: m[2] } : null;
}
function kind(rest) {
  if (SYS_RE.test(rest)) return 'sys';
  if (rest === 'cc-groups' || rest === 'cc-groups-public') return 'cc';
  if (rest === 'cc-groups-off' || rest === 'cc-groups-public-off' || rest === 'dc-groups-off' || rest === 'pg-groups-off') return 'lists';
  if (/^checkin-cards-(place|action|msg)$/.test(rest) || rest === 'quote-cards') return 'items';
  if (/^checkin-cards-groups-(place|action|msg)$/.test(rest) || rest === 'quote-cards-groups') return 'grps';
  if (TA_RE.test(rest)) return 'ta';
  if (/^(dc|mc|rc|tm|ck|loc)-off-/.test(rest) || /^quote-off:/.test(rest)) return 'flag';
  return '';
}
function isCardKey(full) { var s = split(full); return !!(s && kind(s.rest)); }
function isPublic(rest) { return rest === 'cc-groups-public' || rest === 'cc-groups-public-off' || SYS_RE.test(rest); }
function parse(v, dft) { try { var x = typeof v === 'string' ? JSON.parse(v) : v; return x == null ? dft : x; } catch (e) { return dft; } }
function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
/* —— 各类数据的增量合并（纯函数：cur 本机，inc 文件；本机优先） —— */
function mergeCc(cur, inc) {
  var out = isObj(cur) ? cur : {}, added = 0;
  Object.keys(isObj(inc) ? inc : {}).forEach(function (t) {
    if (!Array.isArray(inc[t])) return;
    if (!Array.isArray(out[t])) out[t] = [];
    inc[t].forEach(function (pair) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !pair[0]) return;
      var g = null;
      out[t].forEach(function (x) { if (!g && Array.isArray(x) && x[0] === pair[0]) g = x; });
      if (!g) { g = [pair[0], []]; out[t].push(g); }
      if (!Array.isArray(g[1])) g[1] = [];
      var have = {}; g[1].forEach(function (c) { have[c] = 1; });
      (Array.isArray(pair[1]) ? pair[1] : []).forEach(function (c) { if (typeof c === 'string' && c && !have[c]) { g[1].push(c); have[c] = 1; added++; } });
    });
  });
  return { v: out, added: added };
}
function mergeLists(cur, inc) {
  var out = isObj(cur) ? cur : {};
  Object.keys(isObj(inc) ? inc : {}).forEach(function (t) {
    if (!Array.isArray(inc[t])) return;
    if (!Array.isArray(out[t])) out[t] = [];
    inc[t].forEach(function (n) { if (typeof n === 'string' && out[t].indexOf(n) < 0) out[t].push(n); });
  });
  return { v: out, added: 0 };
}
function itemText(x) { return typeof x === 'string' ? x.trim() : (x && typeof x === 'object' && x.t != null ? String(x.t).trim() : ''); }
function mergeItems(cur, inc) {
  var out = Array.isArray(cur) ? cur : [], have = {}, added = 0;
  out.forEach(function (x) { var t = itemText(x); if (t) have[t] = 1; });
  (Array.isArray(inc) ? inc : []).forEach(function (x) { var t = itemText(x); if (t && !have[t]) { out.push(x); have[t] = 1; added++; } });
  return { v: out, added: added };
}
function mergeGrps(cur, inc) {
  var out = Array.isArray(cur) ? cur : [], ids = {}, names = {};
  out.forEach(function (g) { if (g && typeof g === 'object') { ids[g.id] = 1; names[g.name] = 1; } else if (typeof g === 'string') names[g] = 1; });
  (Array.isArray(inc) ? inc : []).forEach(function (g) {
    if (typeof g === 'string') { if (g && !names[g]) { out.push(g); names[g] = 1; } return; }
    if (!g || !g.id || !g.name || ids[g.id] || names[g.name]) return;
    out.push(g); ids[g.id] = 1; names[g.name] = 1;
  });
  return { v: out, added: 0 };
}
function mergeTa(cur, inc) {
  if (!isObj(inc)) return { v: cur, added: 0 };
  if (!isObj(cur)) return { v: inc, added: Array.isArray(inc.questions) ? inc.questions.length : 0 };
  if (!Array.isArray(cur.questions)) cur.questions = [];
  var ids = {}, texts = {}, added = 0;
  cur.questions.forEach(function (q) { if (q && typeof q === 'object') { if (q.id) ids[q.id] = 1; if (q.text != null) texts[String(q.text)] = 1; } });
  (Array.isArray(inc.questions) ? inc.questions : []).forEach(function (q) {
    if (!q || typeof q !== 'object') return;
    var t = q.text != null ? String(q.text) : '';
    if (!t.trim() || (q.id && ids[q.id]) || texts[t]) return;
    cur.questions.push(q); if (q.id) ids[q.id] = 1; texts[t] = 1; added++;
  });
  cur.groups = mergeGrps(cur.groups, inc.groups).v;
  return { v: cur, added: added };
}
/* 一个键的合并结果：返回 { v: 新字符串 | null(不用写), added } */
function mergeValue(rest, curStr, incStr) {
  var k = kind(rest);
  if (k === 'flag') return { v: incStr === '1' && curStr !== '1' ? '1' : null, added: 0 };
  var inc = parse(incStr, null); if (inc == null) return { v: null, added: 0 };
  var cur = curStr == null ? null : parse(curStr, null), r;
  if (k === 'cc') r = mergeCc(cur, inc);
  else if (k === 'lists') r = mergeLists(cur, inc);
  else if (k === 'items') r = mergeItems(cur, inc);
  else if (k === 'grps') r = mergeGrps(cur, inc);
  else if (k === 'ta') r = mergeTa(cur, inc);
  else return { v: null, added: 0 };
  var s = JSON.stringify(r.v);
  return { v: s === curStr ? null : s, added: r.added };
}
/* 从文件里取出字卡库的键（认「仅字卡库」文件，也认完整备份文件） */
function pickKeys(data) {
  var keys = {}, media = {};
  if (!isObj(data)) return null;
  var put = function (k, v) { if (v == null || !isCardKey(k)) return; keys[k] = typeof v === 'string' ? v : JSON.stringify(v); };
  if (data.app === MARK && isObj(data.keys)) {
    Object.keys(data.keys).forEach(function (k) { put(k, data.keys[k]); });
    if (isObj(data.media)) Object.keys(data.media).forEach(function (h) { if (/^[0-9a-f]{32}$/.test(h) && typeof data.media[h] === 'string' && data.media[h].indexOf('data:') === 0) media[h] = data.media[h]; });
  } else if (isObj(data.ls) || isObj(data.idb)) {
    [data.idb, data.ls].forEach(function (seg) {
      if (!isObj(seg)) return;
      Object.keys(seg).forEach(function (k) {
        var m = /^xy-home-v2:media:([0-9a-f]{32})$/.exec(k);
        if (m) { if (typeof seg[k] === 'string' && seg[k].indexOf('data:') === 0) media[m[1]] = seg[k]; return; }
        put(k, seg[k]);
      });
    });
  } else return null;
  return { keys: keys, media: media };
}
function tokensIn(str, into) { var re = /@@m:([0-9a-f]{32})/g, m; while ((m = re.exec(String(str || '')))) into[m[1]] = 1; return into; }
window.__cardLib = { isCardKey: isCardKey, kind: kind, split: split, mergeValue: mergeValue, pickKeys: pickKeys, tokensIn: tokensIn };
if (typeof document === 'undefined') return;

/* —— 浏览器部分 —— */
function toast(s) { try { if (window.toast) window.toast(s); } catch (e) {} }
function rawGet(full) {
  var v = null; try { v = localStorage.getItem(full); } catch (e) {}
  if (v != null || !window.idbGet) return Promise.resolve(v);
  return Promise.resolve(window.idbGet(full)).then(function (x) { return x == null ? null : (typeof x === 'string' ? x : JSON.stringify(x)); }, function () { return null; });
}
function allKeys() {
  var set = {};
  try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && isCardKey(k)) set[k] = 1; } } catch (e) {}
  var p = window.idbListKeys ? Promise.resolve(window.idbListKeys()).catch(function () { return []; }) : Promise.resolve([]);
  return p.then(function (list) { (Array.isArray(list) ? list : []).forEach(function (k) { if (typeof k === 'string' && isCardKey(k)) set[k] = 1; }); return Object.keys(set); });
}
function seq(list, fn) { return list.reduce(function (p, x) { return p.then(function () { return fn(x); }); }, Promise.resolve()); }
function count(keys) {
  var n = { cards: 0, sys: 0, flags: 0 };
  Object.keys(keys).forEach(function (k) {
    var s = split(k), kd = kind(s.rest), v = parse(keys[k], null);
    if (kd === 'sys') { if (/^sys-ovr:/.test(s.rest)) n.sys++; }
    else if (kd === 'flag') n.flags++;
    else if (kd === 'cc' && isObj(v)) Object.keys(v).forEach(function (t) { (Array.isArray(v[t]) ? v[t] : []).forEach(function (p) { if (Array.isArray(p) && Array.isArray(p[1])) n.cards += p[1].length; }); });
    else if (kd === 'items' && Array.isArray(v)) n.cards += v.length;
    else if (kd === 'ta' && isObj(v) && Array.isArray(v.questions)) n.cards += v.questions.length;
  });
  return n;
}
function day() { var d = new Date(), p = function (x) { return (x < 10 ? '0' : '') + x; }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }

window.cardLibExport = function () {
  toast('正在导出字卡库，请稍候…');
  try { if (window.ccFlushSave) window.ccFlushSave(); } catch (e) {}
  var keys = {}, media = {}, miss = 0;
  return allKeys().then(function (list) {
    return seq(list, function (k) { return rawGet(k).then(function (v) { if (v != null) keys[k] = v; }); });
  }).then(function () {
    var tok = {}; Object.keys(keys).forEach(function (k) { tokensIn(keys[k], tok); });
    if (!window.mochiMediaResolve) return;
    return seq(Object.keys(tok), function (h) { return Promise.resolve(window.mochiMediaResolve('@@m:' + h)).then(function (v) { if (typeof v === 'string' && v) media[h] = v; else miss++; }, function () { miss++; }); });
  }).then(function () {
    var n = count(keys), json = JSON.stringify({ app: MARK, v: 1, time: Date.now(), keys: keys, media: media });
    var tip = '已导出字卡库：自定义字卡 ' + n.cards + ' 张 · 系统预设修改 ' + n.sys + ' 类 · 停用开关 ' + n.flags + ' 个' +
      (Object.keys(media).length ? ' · 图片 ' + Object.keys(media).length + ' 张' : '') + (miss ? '（' + miss + ' 张图片数据缺失）' : '');
    var fname = 'Aesop字卡库_' + day() + '.json';
    if (window.mochiExportFile) return Promise.resolve(window.mochiExportFile(json, fname, 'Aesop 字卡库')).then(function (r) { if (r !== 'cancel') toast(tip); });
    var a = document.createElement('a'), url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.href = url; a.download = fname; document.body.appendChild(a); a.click();
    setTimeout(function () { try { a.remove(); URL.revokeObjectURL(url); } catch (e) {} }, 60000);
    toast(tip);
  }).catch(function (e) { toast('导出失败：' + ((e && e.message) || '内部错误')); });
};

function contactIds() {
  var ids = { 'default': 1 };
  try { (window.getContacts ? window.getContacts() : []).forEach(function (c) { if (c && c.id) ids[c.id] = 1; }); } catch (e) {}
  return ids;
}
/* 把文件里的数据合并进本机；返回统计 */
function applyKeys(picked) {
  var st = { added: 0, changed: 0, flags: 0, skipCids: {}, sys: null, media: 0 }, ids = contactIds(), sysKeys = {};
  var list = Object.keys(picked.keys).filter(function (k) {
    var s = split(k);
    if (kind(s.rest) === 'sys') { sysKeys[k] = picked.keys[k]; return false; }
    if (s.cid && !ids[s.cid]) { st.skipCids[s.cid] = 1; return false; }
    return true;
  });
  return seq(list, function (k) {
    var s = split(k), pub = isPublic(s.rest), cid = pub ? '' : (s.cid || 'default');
    var ns = cid ? G + ':' + cid : G, full = ns + ':' + s.rest;
    return rawGet(full).then(function (cur) {
      // 默认桌面的旧数据可能直接放在根命名空间
      if (cur == null && cid === 'default') return rawGet(G + ':' + s.rest);
      return cur;
    }).then(function (cur) {
      var r = mergeValue(s.rest, cur, picked.keys[k]);
      st.added += r.added;
      if (r.v == null) return;
      window.xyStore(ns).set(s.rest, r.v);
      if (cid === 'default') { try { window.xyStore(G).remove(s.rest); } catch (e) {} }
      if (kind(s.rest) === 'flag') st.flags++; else st.changed++;
    });
  }).then(function () {
    var hs = Object.keys(picked.media || {});
    if (!hs.length || !window.mochiMediaResolve || !window.mochiMediaReplace) return;
    return seq(hs, function (h) {
      return Promise.resolve(window.mochiMediaResolve('@@m:' + h)).then(function (v) {
        if (v) return;
        return Promise.resolve(window.mochiMediaReplace(h, picked.media[h])).then(function (ok) { if (ok) st.media++; });
      }).catch(function () {});
    });
  }).then(function () {
    try { if (Object.keys(sysKeys).length && window.__sysMergePack) st.sys = window.__sysMergePack({ v: 1, keys: sysKeys }); } catch (e) {}
    try { if (window.ccReloadGroupsAfterExternalWrite) window.ccReloadGroupsAfterExternalWrite(); } catch (e) {}
    return st;
  });
}
function readText(file) {
  if (file && typeof file.text === 'function') return file.text();
  return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(String(r.result || '')); }; r.onerror = function () { rej(new Error('文件读取失败')); }; r.readAsText(file); });
}
function finish(st) {
  var skip = Object.keys(st.skipCids).length, sys = st.sys || {};
  var lines = ['本机原有的字卡、分组和开关都保留，只补进了本机没有的内容：',
    '· 自定义字卡新增 ' + st.added + ' 张',
    '· 系统预设字卡：直接恢复 ' + (sys.ovr || 0) + ' 类，合并 ' + (sys.merged || 0) + ' 类（新增 ' + (sys.added || 0) + ' 张）',
    '· 停用开关新增 ' + st.flags + ' 个，蓝色保留开关 ' + (sys.keep || 0) + ' 类'];
  if (st.media) lines.push('· 字卡图片补回 ' + st.media + ' 张');
  if (skip) lines.push('· 文件里有 ' + skip + ' 个联系人桌面在本机不存在，它们的专属字卡已跳过');
  lines.push('点「确定」后页面会刷新一次，让新字卡生效。');
  var go = function () {
    var p = window.__sysMirror && window.__sysMirror.flush ? window.__sysMirror.flush() : Promise.resolve();
    var done = false, re = function () { if (done) return; done = true; location.reload(); };
    setTimeout(function () { Promise.resolve(p).then(re, re); }, 500); setTimeout(re, 3000);
  };
  if (window.openModal) window.openModal('字卡库已合并导入', '', go, { noInput: true, lock: true, big: true, staticText: lines.join('\n') });
  else { toast('字卡库已合并导入'); go(); }
}
window.cardLibImportData = function (data) {
  var picked = pickKeys(data);
  if (!picked || !Object.keys(picked.keys).length) { toast('这个文件里没有找到字卡库内容'); return Promise.resolve(null); }
  toast('正在合并字卡库…');
  try { if (window.ccFlushSave) window.ccFlushSave(); } catch (e) {}
  return applyKeys(picked).then(function (st) { finish(st); return st; }).catch(function (e) { toast('导入失败：' + ((e && e.message) || '内部错误')); return null; });
};
window.cardLibImport = function (file) {
  if (!file) {
    if (window.mochiFilePick) window.mochiFilePick({ id: 'aesop-cardlib-import-pick', accept: window.mochiDataPickAccept, onFiles: function (fs) { var f = fs && fs[0]; if (!f) { toast('没有取到文件，请再选一次'); return; } window.cardLibImport(f); } });
    return;
  }
  toast('正在读取文件…');
  return readText(file).then(function (txt) {
    var data = null;
    try { data = JSON.parse(String(txt || '').replace(/^[\uFEFF\u200B]+/, '') || 'null'); } catch (e) { toast('导入失败：文件不是有效的备份文件'); return null; }
    return window.cardLibImportData(data);
  }, function () { toast('导入失败：文件读取失败'); return null; });
};
})();
