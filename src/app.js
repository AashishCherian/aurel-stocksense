(function () {
  'use strict';

  // ================================================================================================
  // Aurel StockSense — intelligent inventory redistribution, as a Tableau viz-extension data app.
  // All data is queried live from the workbook's embedded datasources via queryAsync(); the
  // recommendation engine below runs on those rows (nothing is hardcoded). Safe DOM only.
  // ================================================================================================

  var root = document.getElementById('app');
  var SNAPSHOT = new Date('2026-11-18T06:00:00+05:30');
  var CAPTION = { inv: 'Inventory Snapshot', stores: 'Stores', lanes: 'Lanes', tr: 'Transfer History', wk: 'Weekly Sales' };
  var DEFAULT_STORE_NAME = 'Indiranagar';

  // Engine parameters (documented in Resources/.agents/design.md)
  var P = {
    riskMinVelocity: 0.3,     // units/day: only protect articles that genuinely sell
    riskCoverDays: 7,         // stockout expected within 7 days
    coverTargetDays: 14,      // destination is topped up to 14 days of demand
    safetyDays: 4,            // safety stock = 4 days of demand (min 1 unit)
    idleCoverDays: 90,        // 90+ days of cover ...
    idleAgeDays: 60,          // ... and 60+ days on the floor
    idleMinUnits: 5,
    destMinVelocity: 0.2,     // a destination must have demonstrated demand
    deadNetworkVelocity: 0.12,// if no store sells faster than this, the SKU is dead everywhere
    markdownRate: 0.30,       // markdown avoided when idle stock sells at full price elsewhere
    holdingRatePerMonth: 0.015
  };

  // ------------------------------------------------------------------ utilities
  function extractData(result) { return result && Array.isArray(result.data) ? result.data : []; }
  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    applyAttrs(e, attrs);
    appendKids(e, kids);
    return e;
  }
  var SVGNS = 'http://www.w3.org/2000/svg';
  function s(tag, attrs, kids) {
    var e = document.createElementNS(SVGNS, tag);
    applyAttrs(e, attrs);
    appendKids(e, kids);
    return e;
  }
  function applyAttrs(e, attrs) {
    if (!attrs) return;
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') e.textContent = String(v);
      else if (k === 'style') e.setAttribute('style', v);
      else if (k.indexOf('on') === 0 && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value') e.value = v;
      else if (k === 'checked' || k === 'selected' || k === 'disabled') { e[k] = !!v; if (v) e.setAttribute(k, ''); }
      else e.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : String(v));
    });
  }
  function appendKids(e, kids) {
    if (kids === null || kids === undefined) return;
    if (!Array.isArray(kids)) kids = [kids];
    kids.forEach(function (k) {
      if (k === null || k === undefined || k === false) return;
      if (Array.isArray(k)) { appendKids(e, k); return; }
      e.appendChild(typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k);
    });
  }
  function inr(n) { return '₹' + Math.round(n).toLocaleString('en-IN'); }
  function inrShort(n) {
    var a = Math.abs(n);
    if (a >= 1e7) return '₹' + (n / 1e7).toFixed(a >= 1e8 ? 0 : 1) + ' Cr';
    if (a >= 1e5) return '₹' + (n / 1e5).toFixed(1) + ' L';
    return inr(n);
  }
  function num(n) { return Math.round(n).toLocaleString('en-IN'); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function parseDate(v) {
    if (v === null || v === undefined || v === '') return null;
    if (v instanceof Date) return v;
    var str = String(v).slice(0, 10);
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    var d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  function addDays(d, n) { var x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
  function fmtDate(d) { return d ? DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()] : '—'; }
  function iso(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function plural(n, a, b) { return n === 1 ? a : (b || a + 's'); }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function median(arr) { if (!arr.length) return 0; var a = arr.slice().sort(function (x, y) { return x - y; }); var m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }

  // Read a value from a VDS row by field caption, tolerating aggregate-prefixed keys and {value} cells.
  function val(row, name) {
    var v = row[name];
    if (v === undefined) v = row['SUM(' + name + ')'];
    if (v === undefined) {
      var keys = Object.keys(row);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf(name) !== -1) { v = row[keys[i]]; break; }
      }
    }
    if (v && typeof v === 'object' && 'value' in v) v = v.value;
    return v;
  }
  function n0(row, name) { var v = Number(val(row, name)); return isFinite(v) ? v : 0; }
  function str(row, name) { var v = val(row, name); return v === null || v === undefined ? '' : String(v); }

  // ------------------------------------------------------------------ icons + brand mark
  var ICONS = {
    coins: ['<e', 'M5 6v4c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 10v4c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-4M5 14v4c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-4'],
    truck: ['M3 7h11v9H3zM14 10h4l3 3v3h-7', '<c7', '<c17'],
    clock: ['<cc', 'M12 8v4l3 2'],
    gem: ['M6 4h12l3 5-9 11L3 9z', 'M3 9h18M9 4l3 16M15 4l-3 16'],
    tag: ['M3 12V4h8l10 10-8 8z', '<ct'],
    box: ['M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8'],
    trend: ['M3 17l6-6 4 4 8-8M15 7h6v6'],
    search: ['<cs', 'M20 20l-3.5-3.5'],
    arrow: ['M5 12h14M13 6l6 6-6 6'],
    back: ['M15 18l-6-6 6-6'],
    check: ['M5 12l4 4 10-10'],
    info: ['<ci', 'M12 8v5M12 16h.01'],
    pin: ['M12 21s-7-6.2-7-11a7 7 0 0114 0c0 4.8-7 11-7 11z', '<cp']
  };
  function icon(name, size, color, sw) {
    var g = s('svg', { width: size || 16, height: size || 16, viewBox: '0 0 24 24', fill: 'none', stroke: color || '#D8BC86', 'stroke-width': sw || 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    (ICONS[name] || []).forEach(function (d) {
      if (d === '<e') g.appendChild(s('ellipse', { cx: 12, cy: 6, rx: 7, ry: 2.5 }));
      else if (d === '<c7') g.appendChild(s('circle', { cx: 7, cy: 17.5, r: 1.8 }));
      else if (d === '<c17') g.appendChild(s('circle', { cx: 17, cy: 17.5, r: 1.8 }));
      else if (d === '<cc') g.appendChild(s('circle', { cx: 12, cy: 12, r: 8 }));
      else if (d === '<ct') g.appendChild(s('circle', { cx: 7.5, cy: 8.5, r: 1.5 }));
      else if (d === '<cs') g.appendChild(s('circle', { cx: 11, cy: 11, r: 7 }));
      else if (d === '<ci') g.appendChild(s('circle', { cx: 12, cy: 12, r: 9 }));
      else if (d === '<cp') g.appendChild(s('circle', { cx: 12, cy: 10, r: 2.5 }));
      else g.appendChild(s('path', { d: d }));
    });
    return g;
  }
  function brandMark(w) {
    var g = s('svg', { width: w || 40, height: Math.round((w || 40) * 0.85), viewBox: '0 0 120 100', fill: 'none', stroke: '#D8BC86', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    ['M60 60C46 46 47 24 61 8C75 25 75 46 60 60Z', 'M64 62C72 44 88 36 108 36C103 54 86 64 64 62Z', 'M56 60C49 44 36 37 20 38C25 52 38 61 56 60Z', 'M24 96L56 34', 'M60 46V90L104 96']
      .forEach(function (d) { g.appendChild(s('path', { d: d })); });
    return g;
  }

  // ------------------------------------------------------------------ product illustrations
  // Original garment drawings, tinted with the SKU colour. In production, swap for catalogue photos.
  var ART = {
    shirt: [['path', { d: 'M60 40L84 28Q100 38 116 28L140 40L168 70L154 88L140 78L140 196Q100 204 60 196L60 78L46 88L32 70Z', fill: 'T' }], ['path', { d: 'M100 52L116 28L140 40L168 70L154 88L140 78L140 196Q120 201 100 201Z', fill: '#000', opacity: '0.16' }], ['path', { d: 'M84 28L100 54L116 28L109 25L100 41L91 25Z', fill: '#FFF', opacity: '0.28' }], ['path', { d: 'M100 54V198', stroke: '#000', 'stroke-opacity': '0.28', 'stroke-width': '1.5' }], ['circle', { cx: 100, cy: 74, r: 2.2, fill: '#F3EDE2' }], ['circle', { cx: 100, cy: 100, r: 2.2, fill: '#F3EDE2' }], ['circle', { cx: 100, cy: 126, r: 2.2, fill: '#F3EDE2' }], ['circle', { cx: 100, cy: 152, r: 2.2, fill: '#F3EDE2' }], ['circle', { cx: 100, cy: 178, r: 2.2, fill: '#F3EDE2' }], ['rect', { x: 68, y: 82, width: 20, height: 22, rx: 2, fill: 'none', stroke: '#FFF', 'stroke-opacity': '0.3' }]],
    trousers: [['rect', { x: 62, y: 22, width: 76, height: 16, rx: 2, fill: 'T' }], ['rect', { x: 62, y: 22, width: 76, height: 16, rx: 2, fill: '#000', opacity: '0.2' }], ['path', { d: 'M62 38L138 38L148 204L108 204L100 94L92 204L52 204Z', fill: 'T' }], ['path', { d: 'M100 94L108 204L148 204L138 38L100 38Z', fill: '#000', opacity: '0.15' }], ['path', { d: 'M72 50V200M128 50V200', stroke: '#FFF', 'stroke-opacity': '0.18' }], ['path', { d: 'M70 38Q74 56 90 58M130 38Q126 56 110 58', fill: 'none', stroke: '#000', 'stroke-opacity': '0.3' }], ['rect', { x: 96, y: 25, width: 8, height: 10, rx: 1, fill: '#D8BC86' }]],
    kurta: [['path', { d: 'M72 30Q100 44 128 30L150 40L174 102L158 108L142 74L148 206L52 206L58 74L42 108L26 102L50 40Z', fill: 'T' }], ['path', { d: 'M100 40Q114 38 128 30L150 40L174 102L158 108L142 74L148 206L100 206Z', fill: '#000', opacity: '0.15' }], ['path', { d: 'M100 40V86', stroke: '#D8BC86', 'stroke-width': '2' }], ['path', { d: 'M80 34Q100 52 120 34', fill: 'none', stroke: '#D8BC86', 'stroke-width': '2.5' }], ['path', { d: 'M54 188H146M53 196H147', stroke: '#D8BC86', 'stroke-width': '2' }], ['circle', { cx: 92, cy: 54, r: 1.8, fill: '#D8BC86' }], ['circle', { cx: 108, cy: 54, r: 1.8, fill: '#D8BC86' }], ['circle', { cx: 92, cy: 68, r: 1.8, fill: '#D8BC86' }], ['circle', { cx: 108, cy: 68, r: 1.8, fill: '#D8BC86' }], ['path', { d: 'M60 176Q100 168 140 176', fill: 'none', stroke: '#D8BC86', 'stroke-opacity': '0.6', 'stroke-dasharray': '2 4' }]],
    jacket: [['path', { d: 'M62 44L86 30L114 30L138 44L170 64L178 172L156 175L148 98L146 188L54 188L52 98L44 175L22 172L30 64Z', fill: 'T' }], ['path', { d: 'M100 32L114 30L138 44L170 64L178 172L156 175L148 98L146 188L100 188Z', fill: '#000', opacity: '0.16' }], ['path', { d: 'M86 30Q100 42 114 30L116 38Q100 50 84 38Z', fill: '#000', opacity: '0.3' }], ['path', { d: 'M100 44V188', stroke: '#D8BC86', 'stroke-width': '2' }], ['rect', { x: 54, y: 176, width: 92, height: 12, fill: '#000', opacity: '0.25' }], ['path', { d: 'M56 70L96 110M56 110L96 150M104 70L144 110M104 110L144 150M56 110L96 70M56 150L96 110M104 110L144 70M104 150L144 110', stroke: '#FFF', 'stroke-opacity': '0.14' }]],
    sweater: [['path', { d: 'M64 40Q100 56 136 40L166 66L178 176L156 179L144 94L144 196L56 196L56 94L44 179L22 176L34 66Z', fill: 'T' }], ['path', { d: 'M100 48Q120 48 136 40L166 66L178 176L156 179L144 94L144 196L100 196Z', fill: '#000', opacity: '0.16' }], ['path', { d: 'M78 40Q100 60 122 40', fill: 'none', stroke: '#000', 'stroke-opacity': '0.35', 'stroke-width': '6' }], ['path', { d: 'M60 184H140M60 189H140M60 194H140', stroke: '#000', 'stroke-opacity': '0.25' }], ['path', { d: 'M24 168L44 170M156 170L176 168', stroke: '#000', 'stroke-opacity': '0.3', 'stroke-width': '5' }], ['path', { d: 'M70 80V176M84 80V176M98 80V176M112 80V176M126 80V176', stroke: '#FFF', 'stroke-opacity': '0.07', 'stroke-width': '3' }]],
    saree: [['path', { d: 'M36 128L164 128L172 186L28 186Z', fill: 'T' }], ['path', { d: 'M40 112L160 112L164 128L36 128Z', fill: 'T' }], ['path', { d: 'M40 112L160 112L164 128L36 128Z', fill: '#000', opacity: '0.22' }], ['path', { d: 'M28 176H172M30 168H170', stroke: '#D8BC86', 'stroke-width': '3' }], ['path', { d: 'M110 112Q126 70 150 46Q168 30 178 40Q168 72 150 112Z', fill: 'T' }], ['path', { d: 'M150 112Q164 78 178 40', fill: 'none', stroke: '#D8BC86', 'stroke-width': '3' }], ['path', { d: 'M120 112Q134 76 156 52', fill: 'none', stroke: '#D8BC86', 'stroke-opacity': '0.6', 'stroke-width': '1.5', 'stroke-dasharray': '3 4' }], ['circle', { cx: 70, cy: 150, r: 3, fill: '#D8BC86', opacity: '0.8' }], ['circle', { cx: 100, cy: 150, r: 3, fill: '#D8BC86', opacity: '0.8' }], ['circle', { cx: 130, cy: 150, r: 3, fill: '#D8BC86', opacity: '0.8' }]],
    shoe: [['path', { d: 'M22 152Q28 112 70 106L102 96Q120 92 130 110L168 128Q188 136 186 156L186 162L22 162Z', fill: 'T' }], ['path', { d: 'M102 96Q120 92 130 110L168 128Q188 136 186 156L186 162L120 162Z', fill: '#000', opacity: '0.14' }], ['rect', { x: 20, y: 158, width: 168, height: 14, rx: 6, fill: '#EFE7D8' }], ['path', { d: 'M88 106L98 122M98 102L108 118M108 100L118 114', stroke: '#F3EDE2', 'stroke-width': '2.5', 'stroke-linecap': 'round' }], ['path', { d: 'M52 140Q100 120 150 140', fill: 'none', stroke: '#D8BC86', 'stroke-width': '3', 'stroke-linecap': 'round' }]],
    dress: [['path', { d: 'M84 26L116 26L122 70Q110 80 120 96L160 206L40 206L80 96Q90 80 78 70Z', fill: 'T' }], ['path', { d: 'M100 26L116 26L122 70Q110 80 120 96L160 206L100 206Z', fill: '#000', opacity: '0.15' }], ['path', { d: 'M84 26L82 12M116 26L118 12', stroke: 'T', 'stroke-width': '3' }], ['path', { d: 'M80 92Q100 100 120 92', fill: 'none', stroke: '#D8BC86', 'stroke-width': '3' }], ['path', { d: 'M70 130Q76 170 64 204M100 120V204M130 130Q124 170 136 204', fill: 'none', stroke: '#000', 'stroke-opacity': '0.2' }]]
  };
  function productArt(kind, tint, alt, tiny) {
    var wrap = h('div', { cls: 'pa' + (tiny ? ' tiny' : '') });
    wrap.appendChild(h('div', { cls: 'shadow' }));
    var g = s('svg', { viewBox: '0 0 200 220', role: 'img', 'aria-label': alt || 'Product image' });
    (ART[kind] || ART.shirt).forEach(function (part) {
      var a = {};
      Object.keys(part[1]).forEach(function (k) { a[k] = part[1][k] === 'T' ? (tint || '#8E959C') : part[1][k]; });
      g.appendChild(s(part[0], a));
    });
    wrap.appendChild(g);
    wrap.appendChild(h('span', { cls: 'c1' }));
    wrap.appendChild(h('span', { cls: 'c2' }));
    return wrap;
  }

  // ------------------------------------------------------------------ data access
  function getDataSources() {
    var wb = tableau.extensions.workbook;
    if (wb && typeof wb.getAllDataSourcesAsync === 'function') return wb.getAllDataSourcesAsync();
    var wc = tableau.extensions.worksheetContent;
    if (wc && wc.worksheet && typeof wc.worksheet.getDataSourcesAsync === 'function') return wc.worksheet.getDataSourcesAsync();
    var dc = tableau.extensions.dashboardContent;
    if (dc && dc.dashboard && dc.dashboard.worksheets) {
      return Promise.all(dc.dashboard.worksheets.map(function (w) { return w.getDataSourcesAsync(); })).then(function (lists) {
        var seen = {}, out = [];
        lists.forEach(function (l) { (l || []).forEach(function (d) { if (d && !seen[d.id]) { seen[d.id] = 1; out.push(d); } }); });
        return out;
      });
    }
    return Promise.resolve([]);
  }
  function byCaption(list, caption) {
    var found = null;
    (list || []).forEach(function (ds) { if (ds && ds.name === caption) found = ds; });
    if (!found) {
      var names = (list || []).map(function (d) { return d && d.name; }).filter(Boolean);
      throw new Error('Datasource "' + caption + '" is not in this workbook. Available: ' + (names.length ? names.join(', ') : '(none)'));
    }
    return found;
  }
  // Dimensions are grouping keys; measures are SUMmed. Each query groups by the table's unique key,
  // so SUM returns the row value.
  function query(ds, dims, measures) {
    var fields = dims.map(function (d) { return { fieldCaption: d }; })
      .concat(measures.map(function (m) { return { fieldCaption: m, function: 'SUM' }; }));
    return ds.queryAsync({ fields: fields }).then(extractData);
  }

  // ------------------------------------------------------------------ model + engine
  var M = null; // built model

  function buildModel(raw) {
    var stores = {}, storeList = [];
    raw.stores.forEach(function (r) {
      var st = { id: str(r, 'Store ID'), name: str(r, 'Store Name'), city: str(r, 'City'), state: str(r, 'State'), region: str(r, 'Region'), mx: n0(r, 'Map X'), my: n0(r, 'Map Y'), fmt: str(r, 'Store Format') };
      stores[st.id] = st; storeList.push(st);
    });
    storeList.sort(function (a, b) { return (a.city + a.name).localeCompare(b.city + b.name); });
    var lanes = {};
    raw.lanes.forEach(function (r) {
      lanes[str(r, 'From City') + '|' + str(r, 'To City')] = { km: n0(r, 'Distance Km'), days: n0(r, 'Transit Days'), base: n0(r, 'Base Cost'), per: n0(r, 'Cost Per Unit'), mode: str(r, 'Mode') };
    });
    var rows = [], bySku = {}, byStore = {};
    raw.inv.forEach(function (r) {
      var x = {
        sid: str(r, 'Store ID'), sku: str(r, 'SKU'), aid: str(r, 'Article ID'), name: str(r, 'Article Name'), cat: str(r, 'Category'),
        col: str(r, 'Colour'), size: str(r, 'Size'), kind: str(r, 'Image Kind'), tint: str(r, 'Colour Hex'),
        mrp: n0(r, 'MRP'), margin: n0(r, 'Unit Margin'), oh: n0(r, 'On Hand'), res: n0(r, 'Reserved'), s7: n0(r, 'Units Sold 7D'), s28: n0(r, 'Units Sold 28D'), age: n0(r, 'Stock Age Days')
      };
      if (!stores[x.sid]) return;
      x.store = stores[x.sid];
      x.v = 0.6 * x.s7 / 7 + 0.4 * x.s28 / 28;               // blended velocity, recent-weighted
      x.av = Math.max(0, x.oh - x.res);                       // available after reservations
      x.ss = Math.max(1, Math.ceil(x.v * P.safetyDays));      // safety stock
      x.cover = x.v > 0 ? x.av / x.v : Infinity;              // days of inventory cover
      x.d7 = x.v * 7; x.d14 = x.v * 14; x.d30 = x.v * 30;
      x.key = x.sid + '|' + x.sku;
      rows.push(x);
      (bySku[x.sku] = bySku[x.sku] || []).push(x);
      (byStore[x.sid] = byStore[x.sid] || []).push(x);
    });
    // network max velocity per SKU (dead-stock rule)
    var maxV = {};
    Object.keys(bySku).forEach(function (k) { maxV[k] = bySku[k].reduce(function (m, x) { return Math.max(m, x.v); }, 0); });

    var transfers = raw.tr.map(function (r) {
      return {
        id: str(r, 'Order ID'), type: str(r, 'Order Type'), sku: str(r, 'SKU'), name: str(r, 'Article Name'), col: str(r, 'Colour'), size: str(r, 'Size'),
        kind: str(r, 'Image Kind'), tint: str(r, 'Colour Hex'), from: str(r, 'From Store ID'), to: str(r, 'To Store ID'), qty: n0(r, 'Quantity'),
        cost: n0(r, 'Freight Cost'), net: n0(r, 'Net Value'), created: parseDate(val(r, 'Created Date')), expected: parseDate(val(r, 'Expected Date')),
        completed: parseDate(val(r, 'Completed Date')), status: str(r, 'Status'), session: false
      };
    });
    var weekly = {};
    raw.wk.forEach(function (r) {
      var sid = str(r, 'Store ID'), d = parseDate(val(r, 'Week Start'));
      if (!d) return;
      var k = iso(d);
      weekly[sid] = weekly[sid] || {};
      weekly[sid][k] = (weekly[sid][k] || 0) + n0(r, 'Units');
    });
    M = { stores: stores, storeList: storeList, lanes: lanes, rows: rows, bySku: bySku, byStore: byStore, maxV: maxV, transfers: transfers, weekly: weekly };
    runEngine();
  }

  function lane(fromCity, toCity) {
    return M.lanes[fromCity + '|' + toCity] || { km: 0, days: 2, base: 600, per: 25, mode: 'Surface' };
  }
  function freight(ln, q) { return q > 0 ? ln.base + ln.per * q : 0; }
  function transitText(days) { return days === 0 ? 'Same day' : days === 1 ? 'Next day' : days + ' days'; }

  // Save a Sale: candidate donors for an at-risk row.
  function donorsFor(x) {
    var list = [];
    (M.bySku[x.sku] || []).forEach(function (d) {
      if (d === x) return;
      var tr = Math.floor(d.av - d.d14 - d.ss);
      if (tr < 1) return;
      var ln = lane(d.store.city, x.store.city);
      var onTime = ln.days < x.cover;
      list.push({ row: d, tr: tr, ln: ln, onTime: onTime });
    });
    list.forEach(function (c) {
      var q = Math.min(c.tr, x.need);
      c.score = (c.onTime ? 1e7 : 0) + (q * x.margin - freight(c.ln, q)) - c.ln.days * 50;
    });
    list.sort(function (a, b) { return b.score - a.score; });
    return list.slice(0, 5);
  }
  function defaultSaveAlloc(x, cands) {
    var rem = x.need, alloc = {};
    cands.forEach(function (c) {
      var q = 0;
      if (c.onTime && rem > 0) { q = Math.min(c.tr, rem); rem -= q; }
      alloc[c.row.sid] = { on: q > 0, q: q > 0 ? q : Math.min(c.tr, Math.max(1, x.need)) };
    });
    return alloc;
  }
  // Unlock Idle: destinations with demonstrated demand and a projected shortfall.
  function destsFor(x) {
    var list = [], others = 0;
    (M.bySku[x.sku] || []).forEach(function (d) {
      if (d === x) return;
      if (d.v < P.destMinVelocity) { if (d.s28 > 0) others++; return; }
      var gap = Math.ceil(d.d14 + d.ss - d.av);
      if (gap < 1) { others++; return; }
      var ln = lane(x.store.city, d.store.city);
      list.push({ row: d, gap: gap, ln: ln });
    });
    list.forEach(function (c) { var q = Math.min(c.gap, x.tr); c.score = q * x.margin - freight(c.ln, q) - c.ln.days * 30; });
    list.sort(function (a, b) { return b.score - a.score; });
    return { list: list.slice(0, 5), notNeeded: others + Math.max(0, list.length - 5) };
  }
  function defaultIdleAlloc(x, cands) {
    var rem = x.tr, alloc = {};
    cands.forEach(function (c) {
      var q = Math.min(c.gap, rem);
      if (q * x.margin - freight(c.ln, q) <= 0) q = 0;
      rem -= q;
      alloc[c.row.sid] = { on: q > 0, q: q > 0 ? q : Math.min(c.gap, Math.max(1, x.tr)) };
    });
    return alloc;
  }
  function planSave(x, alloc) {
    var units = 0, cost = 0, eta = 0, ships = 0, lines = [];
    x.cands.forEach(function (c) {
      var a = alloc[c.row.sid];
      if (!a || !a.on || a.q <= 0) return;
      var q = Math.min(a.q, c.tr), f = freight(c.ln, q);
      units += q; cost += f; eta = Math.max(eta, c.ln.days); ships++;
      lines.push({ from: c.row.store, to: x.store, q: q, cost: f, days: c.ln.days, km: c.ln.km, mode: c.ln.mode });
    });
    var sell = Math.min(units, Math.ceil(x.d14 + x.ss)); // units the destination can sell within the horizon
    var margin = sell * x.margin;
    return { units: units, cost: cost, eta: eta, ships: ships, margin: margin, net: margin - cost, lines: lines, sell: sell };
  }
  function planIdle(x, alloc) {
    var units = 0, cost = 0, eta = 0, ships = 0, lines = [], sell = 0;
    x.cands.forEach(function (c) {
      var a = alloc[c.row.sid];
      if (!a || !a.on || a.q <= 0) return;
      var q = Math.min(a.q, c.gap), f = freight(c.ln, q);
      units += q; cost += f; eta = Math.max(eta, c.ln.days); ships++; sell += q;
      lines.push({ from: x.store, to: c.row.store, q: q, cost: f, days: c.ln.days, km: c.ln.km, mode: c.ln.mode });
    });
    var margin = sell * x.margin;
    var markdown = units * x.mrp * P.markdownRate;
    var holding = units * x.mrp * P.holdingRatePerMonth * clamp((x.cover === Infinity ? 180 : x.cover) / 30, 0, 6);
    return { units: units, cost: cost, eta: eta, ships: ships, margin: margin, net: margin - cost, lines: lines, markdown: markdown, holding: holding, value: units * x.mrp };
  }

  function runEngine() {
    var risks = [], idles = [], dead = [], noDonor = 0;
    M.rows.forEach(function (x) {
      if (x.v >= P.riskMinVelocity && x.cover <= P.riskCoverDays) {
        x.need = Math.max(1, Math.ceil(x.d14 - x.av));
        x.cands = donorsFor(x);
        if (!x.cands.length) { noDonor++; return; }
        x.alloc = defaultSaveAlloc(x, x.cands);
        x.plan = planSave(x, x.alloc);
        if (x.plan.units === 0) { x.plan = planSave(x, forceFirst(x)); }
        x.kindOf = 'save';
        risks.push(x);
      } else if (x.av >= P.idleMinUnits && x.cover >= P.idleCoverDays && x.age >= P.idleAgeDays) {
        if (M.maxV[x.sku] < P.deadNetworkVelocity) { dead.push(x); return; }
        x.tr = Math.floor(x.av - x.d30 - x.ss);
        if (x.tr < 3) return;
        var r = destsFor(x);
        if (!r.list.length) return;
        x.cands = r.list; x.notNeeded = r.notNeeded;
        x.alloc = defaultIdleAlloc(x, x.cands);
        x.plan = planIdle(x, x.alloc);
        if (x.plan.net <= 0) return;
        x.kindOf = 'idle';
        idles.push(x);
      }
    });
    risks.sort(function (a, b) { return b.plan.net - a.plan.net; });
    idles.sort(function (a, b) { return b.plan.net - a.plan.net; });
    M.risks = risks; M.idles = idles; M.dead = dead; M.noDonor = noDonor;
    M.riskByKey = {}; risks.forEach(function (x) { M.riskByKey[x.key] = x; });
    M.idleByKey = {}; idles.forEach(function (x) { M.idleByKey[x.key] = x; });
    // store health
    M.health = {};
    M.storeList.forEach(function (st) { M.health[st.id] = storeHealth(st.id); });
    var scores = M.storeList.map(function (st) { return M.health[st.id].score; });
    M.networkHealth = Math.round(scores.reduce(function (a, b) { return a + b; }, 0) / scores.length);
    M.rank = {};
    M.storeList.slice().sort(function (a, b) { return M.health[b.id].score - M.health[a.id].score; })
      .forEach(function (st, i) { M.rank[st.id] = i + 1; });
  }
  function forceFirst(x) {
    var a = {}; x.cands.forEach(function (c, i) { a[c.row.sid] = { on: i === 0, q: Math.min(c.tr, x.need) }; }); x.alloc = a; return a;
  }

  function storeHealth(sid) {
    var rows = M.byStore[sid] || [];
    var active = rows.filter(function (x) { return x.v >= 0.1; });
    var inStock = active.filter(function (x) { return x.av > 0 && x.cover >= 3; }).length;
    var availability = active.length ? inStock / active.length : 1;
    var withStock = rows.filter(function (x) { return x.av > 0; });
    var balanced = withStock.filter(function (x) { return x.cover >= 10 && x.cover <= 75; }).length;
    var balance = withStock.length ? balanced / withStock.length : 1;
    var stockVal = 0, idleVal = 0, idleUnits = 0, sold28 = 0, avTot = 0, vTot = 0;
    rows.forEach(function (x) {
      stockVal += x.av * x.mrp; sold28 += x.s28; avTot += x.av; vTot += x.v;
      if (x.av >= P.idleMinUnits && x.cover >= P.idleCoverDays && x.age >= P.idleAgeDays) { idleVal += x.av * x.mrp; idleUnits += x.av; }
    });
    var idleShare = stockVal ? idleVal / stockVal : 0;
    var sellThrough = (sold28 + avTot) ? sold28 / (sold28 + avTot) : 0;
    var score = 100 * (0.35 * availability + 0.25 * balance + 0.2 * (1 - clamp(idleShare * 1.6, 0, 1)) + 0.2 * clamp(sellThrough / 0.45, 0, 1));
    return {
      score: Math.round(clamp(score, 0, 100)), availability: availability, balance: balance, idleVal: idleVal, idleUnits: idleUnits,
      stockVal: stockVal, sellThrough: sellThrough, cover: vTot > 0 ? avTot / vTot : 0,
      risk: M.risks ? M.risks.filter(function (x) { return x.sid === sid; }).length : 0
    };
  }

  // ------------------------------------------------------------------ app state
  var LS_KEY = 'aurel-stocksense-session-v1';
  var state = {
    view: 'home', store: null, saveKey: null, idleKey: null, search: '',
    fSave: { region: '', state: '', city: '', store: '', cat: '', article: '', col: '', size: '' },
    fIdle: { store: '', region: '', cat: '', age: '' },
    allocs: {}, orders: [], overrides: {}, orderTab: 'All', orderSel: null, city: null, review: null, submitted: null, showDead: false
  };
  function loadSession() {
    try {
      var raw = window.localStorage && window.localStorage.getItem(LS_KEY);
      if (!raw) return;
      var d = JSON.parse(raw);
      (d.orders || []).forEach(function (o) {
        o.created = parseDate(o.created); o.expected = parseDate(o.expected); o.completed = parseDate(o.completed); o.session = true;
        state.orders.push(o);
      });
      state.overrides = d.overrides || {};
    } catch (e) { /* storage unavailable in this host: session-only */ }
  }
  function saveSession() {
    try {
      if (!window.localStorage) return;
      window.localStorage.setItem(LS_KEY, JSON.stringify({
        orders: state.orders.map(function (o) { var c = {}; Object.keys(o).forEach(function (k) { c[k] = o[k] instanceof Date ? iso(o[k]) : o[k]; }); return c; }),
        overrides: state.overrides
      }));
    } catch (e) { /* ignore */ }
  }
  function allocFor(x) {
    if (!state.allocs[x.key]) {
      var a = {}; Object.keys(x.alloc).forEach(function (k) { a[k] = { on: x.alloc[k].on, q: x.alloc[k].q }; });
      state.allocs[x.key] = a;
    }
    return state.allocs[x.key];
  }
  function planFor(x) { return x.kindOf === 'save' ? planSave(x, allocFor(x)) : planIdle(x, allocFor(x)); }

  function go(view, opts) {
    opts = opts || {};
    Object.keys(opts).forEach(function (k) { state[k] = opts[k]; });
    state.view = view;
    if (view !== 'review') state.submitted = null;
    render(true);
  }

  // ------------------------------------------------------------------ chrome
  function topbar() {
    var bar = h('header', { cls: 'topbar' });
    bar.appendChild(h('button', { cls: 'brand', 'aria-label': 'Aurel StockSense home', onclick: function () { go('home'); } }, [
      brandMark(40), h('span', { cls: 'brand-word' }, [h('b', { text: 'AUREL' }), h('small', { text: 'STOCKSENSE' })])
    ]));
    var nav = h('nav', { cls: 'nav', 'aria-label': 'Primary' });
    [['home', 'Store', ''], ['save', 'Save a Sale', 'n-save', M.risks.length], ['idle', 'Unlock Idle Stock', 'n-idle', M.idles.length], ['orders', 'Transfers', ''], ['network', 'Network', '']]
      .forEach(function (n) {
        var current = state.view === n[0] || (state.view === 'review' && n[0] === 'orders');
        nav.appendChild(h('button', { cls: n[2], 'aria-current': current ? 'page' : null, onclick: function () { go(n[0]); } }, [n[1], n[3] !== undefined ? h('span', { cls: 'count', text: num(n[3]) }) : null]));
      });
    bar.appendChild(nav);
    var sel = h('select', { cls: 'select', 'aria-label': 'Your store', onchange: function (e) { state.store = e.target.value; render(true); } });
    var cities = {};
    M.storeList.forEach(function (st) { (cities[st.city] = cities[st.city] || []).push(st); });
    Object.keys(cities).sort().forEach(function (c) {
      var og = h('optgroup', { label: c });
      cities[c].forEach(function (st) { og.appendChild(h('option', { value: st.id, selected: st.id === state.store, text: st.name + ' · ' + st.city })); });
      sel.appendChild(og);
    });
    bar.appendChild(h('div', { cls: 'top-right' }, [h('span', { cls: 'live' }, [h('span', { cls: 'dot' }), 'SNAPSHOT · 18 NOV 06:00 IST']), sel]));
    return bar;
  }
  function footer() {
    return h('div', { cls: 'foot-note' }, h('div', { cls: 'wrap' },
      (dataMode === 'tableau' ? 'Live query of the workbook’s datasources (Inventory Snapshot, Stores, Lanes, Transfer History, Weekly Sales)' : 'Hosted snapshot (data/*.csv)') + ' · synthetic Aurel network of ' + M.storeList.length + ' stores, ' +
      num(Object.keys(M.bySku).length) + ' SKU variants, ' + num(M.rows.length) + ' store-SKU positions · loaded ' + loadedAt + '. Transfer orders are simulated in this prototype.'));
  }

  // ------------------------------------------------------------------ shared pieces
  function sparkline(values, w, hgt) {
    var mx = Math.max.apply(null, values), mn = Math.min.apply(null, values);
    var pts = values.map(function (v, i) { return (i * w / (values.length - 1)).toFixed(1) + ',' + (hgt - 3 - (v - mn) / ((mx - mn) || 1) * (hgt - 6)).toFixed(1); }).join(' ');
    return s('svg', { viewBox: '0 0 ' + w + ' ' + hgt, width: w, height: hgt, 'aria-hidden': 'true' }, s('polyline', { points: pts, fill: 'none', stroke: '#D8BC86', 'stroke-width': 1.6, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  }
  function particles(n) {
    var box = h('div', { cls: 'particles', 'aria-hidden': 'true' });
    var seed = 7;
    function rnd() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; }
    for (var i = 0; i < n; i++) {
      var sz = (1 + rnd() * 2.5).toFixed(1);
      box.appendChild(h('span', { style: 'left:' + (rnd() * 100).toFixed(1) + '%;top:' + (30 + rnd() * 70).toFixed(1) + '%;width:' + sz + 'px;height:' + sz + 'px;animation-duration:' + (6 + rnd() * 8).toFixed(1) + 's;animation-delay:' + (rnd() * 8).toFixed(1) + 's' }));
    }
    return box;
  }
  function valueFlow(opts) {
    var vf = h('div', { cls: 'vf' });
    vf.appendChild(h('div', { cls: 'row between center' }, [
      h('span', { cls: 'eyebrow', style: 'color:' + opts.accent, text: opts.title }),
      h('span', { cls: 'mono', text: 'NET = MARGIN − FREIGHT' })
    ]));
    var row = h('div', { cls: 'vf-row' });
    row.appendChild(s('svg', { cls: 'vf-line', viewBox: '0 0 100 2', preserveAspectRatio: 'none', 'aria-hidden': 'true', style: 'position:absolute;left:10%;width:80%;top:35px;height:2px;overflow:visible' },
      s('line', { x1: 0, y1: 1, x2: 100, y2: 1, stroke: '#6B5A3E', 'stroke-width': 1, 'stroke-dasharray': '2 3', 'vector-effect': 'non-scaling-stroke' })));
    function med(iconName, label, value, note, hero) {
      return h('div', { cls: 'med' }, [
        h('div', { cls: 'disc' + (hero ? ' hero' : '') }, icon(iconName, hero ? 34 : 30, hero ? '#1A150F' : '#D8BC86', hero ? 1.6 : 1.5)),
        h('span', { cls: 'mono', style: hero ? 'color:#E2C890' : '', text: label }),
        h('span', { cls: 'val' + (hero ? ' hero' : ''), text: value }),
        h('span', { cls: 'xs muted', text: note })
      ]);
    }
    row.appendChild(med('coins', opts.gainLabel, inr(opts.margin), opts.gainNote));
    row.appendChild(h('div', { cls: 'op', text: '−' }));
    row.appendChild(med('truck', 'Freight', inr(opts.cost), opts.ships + ' ' + plural(opts.ships, 'shipment')));
    row.appendChild(h('div', { cls: 'op', text: '=' }));
    var roi = opts.cost > 0 ? '₹' + (opts.margin / opts.cost >= 10 ? Math.round(opts.margin / opts.cost) : (opts.margin / opts.cost).toFixed(1)) + ' back for every ₹1 of freight' : 'Choose where stock moves';
    row.appendChild(med('gem', 'Net business value', inr(opts.net), roi, true));
    vf.appendChild(row);
    var share = opts.margin > 0 ? clamp(Math.round(opts.cost / opts.margin * 100), 0, 100) : 0;
    vf.appendChild(h('div', { cls: 'vf-foot' }, [
      h('span', { cls: 'chip' }, [icon('clock', 16), 'Arrives ' + opts.eta]),
      opts.extra ? opts.extra.map(function (e) { return h('span', { cls: 'chip' }, [icon(e[0], 16), e[1]]); }) : null,
      h('div', { style: 'flex:1 1 220px;display:flex;align-items:center;gap:10px' }, [
        h('span', { cls: 'xs muted', style: 'white-space:nowrap', text: 'Freight share' }),
        h('div', { cls: 'track', style: 'flex:1' }, h('i', { style: 'width:' + Math.max(1, share) + '%;background:#D8BC86' })),
        h('span', { cls: 'xs', text: share + '% of margin' })
      ])
    ]));
    return vf;
  }
  function etaText(days) { return days === 0 ? 'today' : days === 1 ? 'in 1 day' : 'in ' + days + ' days'; }
  function coverText(c) { return c === Infinity ? 'no recent sales' : c >= 365 ? '365+ days' : Math.round(c) + ' days'; }

  // ------------------------------------------------------------------ HOME
  function viewHome() {
    var st = M.stores[state.store], hl = M.health[st.id];
    var risks = M.risks.filter(function (x) { return x.sid === st.id; });
    var idles = M.idles.filter(function (x) { return x.sid === st.id; });
    var catIdle = {};
    idles.forEach(function (x) { catIdle[x.cat] = (catIdle[x.cat] || 0) + x.av * x.mrp; });
    var topIdleCat = Object.keys(catIdle).sort(function (a, b) { return catIdle[b] - catIdle[a]; })[0];
    var mood = risks.length >= 8 ? ['is running', 'warm.'] : hl.idleVal / Math.max(1, hl.stockVal) > 0.3 ? ['has stock', 'resting.'] : ['is in', 'balance.'];
    var page = h('main', { 'aria-label': 'Store pulse' });

    // hero
    var hero = h('section', { cls: 'hero', 'aria-labelledby': 'hero-h' }, [particles(34), h('div', { cls: 'grid-bg', 'aria-hidden': 'true' })]);
    var inner = h('div', { cls: 'wrap hero-inner' });
    var lede = 'Store health is ' + hl.score + '. ' + (risks.length ? risks.length + ' ' + plural(risks.length, 'best-seller') + ' will run dry within a week' : 'No best-sellers are about to run out') +
      (hl.idleVal > 0 ? ' and ' + inrShort(hl.idleVal) + (topIdleCat ? ' of ' + topIdleCat.toLowerCase() : ' of stock') + ' is resting.' : '.') + ' Here’s where to look first.';
    inner.appendChild(h('div', { cls: 'hero-copy fadein' }, [
      h('span', { cls: 'eyebrow', text: '01 — Store pulse · ' + st.name + ', ' + st.city }),
      h('h1', { id: 'hero-h', cls: 'h1' }, [st.name + ' ' + mood[0], h('br'), h('em', { text: mood[1] })]),
      h('p', { cls: 'lede', text: lede }),
      h('div', { cls: 'row' }, [
        h('button', { cls: 'btn primary', onclick: function () { var el = document.getElementById('attention'); if (el) el.scrollIntoView({ behavior: 'smooth' }); } }, ['See articles that need you', icon('arrow', 16, 'currentColor', 2.2)]),
        h('button', { cls: 'btn', onclick: function () { go('network', { city: st.city }); }, text: 'Open the network map' })
      ])
    ]));
    // health ring
    var C = 2 * Math.PI * 130, dash = (hl.score / 100) * C;
    var ring = h('div', { cls: 'ring-wrap' }, [
      s('svg', { cls: 'ring-spin', viewBox: '0 0 340 340', 'aria-hidden': 'true' }, s('circle', { cx: 170, cy: 170, r: 164, fill: 'none', stroke: '#4A3E2C', 'stroke-dasharray': '2 8' })),
      s('svg', { viewBox: '0 0 340 340', role: 'img', 'aria-label': 'Store health ' + hl.score + ' out of 100' }, [
        s('defs', null, s('linearGradient', { id: 'auGold', x1: 0, y1: 0, x2: 1, y2: 1 }, [s('stop', { offset: 0, 'stop-color': '#F1DDAE' }), s('stop', { offset: 1, 'stop-color': '#9C7A45' })])),
        s('circle', { cx: 170, cy: 170, r: 130, fill: 'none', stroke: '#231D15', 'stroke-width': 12 }),
        s('circle', { cx: 170, cy: 170, r: 130, fill: 'none', stroke: 'url(#auGold)', 'stroke-width': 12, 'stroke-linecap': 'round', 'stroke-dasharray': dash.toFixed(1) + ' ' + C.toFixed(1), transform: 'rotate(-90 170 170)' }),
        s('circle', { cx: 170, cy: 170, r: 106, fill: 'none', stroke: '#2E271D' })
      ]),
      h('div', { cls: 'ring-center' }, [
        h('span', { cls: 'mono', text: 'Store health' }),
        h('span', { cls: 'big', text: hl.score }),
        h('span', { cls: 'small', style: 'color:#D6CDBE' }, ['Network average ' + M.networkHealth + ' · ', h('span', { style: 'color:#E2C890', text: 'rank ' + M.rank[st.id] + ' of ' + M.storeList.length })])
      ])
    ]);
    inner.appendChild(h('div', { style: 'flex:0 1 360px;display:flex;justify-content:center' }, ring));
    hero.appendChild(inner);

    // vitals
    var wk = M.weekly[st.id] || {};
    var weeks = Object.keys(wk).sort();
    var series = weeks.map(function (k) { return wk[k]; });
    var last = series[series.length - 1] || 0, prev = series[series.length - 2] || 0;
    var wow = prev ? (last - prev) / prev * 100 : 0;
    var vit = h('div', { cls: 'wrap vitals' });
    function vital(label, value, trend, trendCls, note, spark) {
      return h('div', { cls: 'vital' }, [
        h('div', { cls: 'row between center' }, [h('span', { cls: 'mono', text: label }), trend ? h('span', { cls: trendCls, text: trend }) : null]),
        h('div', { cls: 'row between end', style: 'gap:12px' }, [h('span', { cls: 'v', text: value }), spark || null]),
        h('span', { cls: 'small muted', text: note })
      ]);
    }
    vit.appendChild(vital('Availability', Math.round(hl.availability * 100) + '%', null, '', 'of active SKUs in stock with 3+ days cover'));
    vit.appendChild(vital('Units sold · last week', num(last), (wow >= 0 ? '+' : '') + wow.toFixed(1) + '% wk/wk', wow >= 0 ? 'up' : 'down', '12-week trend from Weekly Sales', series.length > 2 ? sparkline(series, 110, 32) : null));
    vit.appendChild(vital('Days of cover', Math.round(hl.cover), 'target 30–45', hl.cover < 30 ? 'down' : 'up', hl.cover < 30 ? 'leaner than target' : hl.cover > 45 ? 'heavier than target' : 'within target'));
    vit.appendChild(vital('Idle stock', inrShort(hl.idleVal), null, '', num(hl.idleUnits) + ' units with 90+ days cover, 60+ days old'));
    hero.appendChild(vit);
    page.appendChild(hero);

    // floor
    var cats = {};
    (M.byStore[st.id] || []).forEach(function (x) {
      var c = cats[x.cat] = cats[x.cat] || { covers: [], skus: 0, risk: 0, idle: 0 };
      c.skus++;
      if (x.av > 0 && x.v > 0) c.covers.push(Math.min(x.cover, 240));
      if (x.v >= P.riskMinVelocity && x.cover <= P.riskCoverDays) c.risk++;
      if (x.av >= P.idleMinUnits && x.cover >= P.idleCoverDays && x.age >= P.idleAgeDays) c.idle++;
    });
    var floor = h('section', { cls: 'section', 'aria-labelledby': 'floor-h' });
    var fw = h('div', { cls: 'wrap col', style: 'gap:22px' });
    fw.appendChild(h('div', { cls: 'row between end' }, [
      h('div', { cls: 'col' }, [h('span', { cls: 'eyebrow', text: '02 — The floor today' }), h('h2', { id: 'floor-h', cls: 'h2', text: 'How each category is breathing' })]),
      h('div', { cls: 'legend', style: 'justify-content:flex-end' }, [
        h('span', null, [h('i', { cls: 'sw', style: 'background:#E8925A' }), 'Running hot — stock short']),
        h('span', null, [h('i', { cls: 'sw', style: 'background:#A9C4F5' }), 'Resting — stock idle']),
        h('span', null, [h('i', { cls: 'sw', style: 'background:#4A3E2C;border-radius:3px;width:22px;height:8px' }), '10–75 days: healthy band'])
      ])
    ]));
    var tiles = h('div', { cls: 'row', style: 'gap:14px' });
    Object.keys(cats).sort(function (a, b) { return median(cats[a].covers) - median(cats[b].covers); }).forEach(function (k) {
      var c = cats[k], med = median(c.covers);
      var hot = c.risk / c.skus >= 0.06 || med < 14, cold = !hot && (c.idle / c.skus >= 0.2 || med > 75);
      var color = hot ? '#E8925A' : cold ? '#A9C4F5' : '#D8BC86';
      tiles.appendChild(h('div', { cls: 'card floor-tile' }, [
        h('div', { cls: 'row between', style: 'align-items:baseline;gap:8px' }, [h('span', { style: 'font-size:16px;font-weight:500', text: k }), h('span', { cls: 'mono', style: 'color:' + color, text: hot ? 'Running hot' : cold ? 'Resting' : 'Balanced' })]),
        h('div', { cls: 'temp', role: 'img', 'aria-label': k + ' median cover ' + Math.round(med) + ' days' }, [h('span', { cls: 'band', style: 'left:' + (10 / 120 * 100) + '%;width:' + (65 / 120 * 100) + '%' }), h('span', { cls: 'mk', style: 'left:' + clamp(med / 120 * 100, 2, 98) + '%;background:' + color })]),
        h('div', { cls: 'row between xs muted' }, [h('span', { text: Math.round(med) + ' days median cover' }), h('span', { text: c.risk + ' short · ' + c.idle + ' idle' })])
      ]));
    });
    fw.appendChild(tiles);
    floor.appendChild(fw);
    page.appendChild(floor);

    // attention
    var picks = [], ri = 0, ii = 0;
    while (picks.length < 6 && (ri < risks.length || ii < idles.length)) {
      if (ri < risks.length && (picks.length % 2 === 0 || ii >= idles.length)) picks.push(risks[ri++]);
      else if (ii < idles.length) picks.push(idles[ii++]);
    }
    var att = h('section', { id: 'attention', cls: 'section', style: 'padding-top:16px', 'aria-labelledby': 'att-h' });
    var aw = h('div', { cls: 'wrap col', style: 'gap:22px' });
    aw.appendChild(h('div', { cls: 'row between end' }, [
      h('div', { cls: 'col' }, [h('span', { cls: 'eyebrow', text: '03 — Articles that need your attention' }), h('h2', { id: 'att-h', cls: 'h2', text: picks.length ? picks.length + ' pieces, ranked by what they’re worth' : 'Nothing urgent on your floor' })]),
      h('span', { cls: 'small muted', text: risks.length + ' to save · ' + idles.length + ' to unlock at this store' })
    ]));
    if (!picks.length) aw.appendChild(h('div', { cls: 'empty', text: 'No stockout risks or idle stock with demand elsewhere. Explore the network for opportunities.' }));
    var grid = h('div', { cls: 'cards' });
    picks.forEach(function (x) { grid.appendChild(articleCard(x)); });
    aw.appendChild(grid);
    att.appendChild(aw);
    page.appendChild(att);

    // network teaser
    var donorsNear = {};
    risks.forEach(function (x) { x.cands.forEach(function (c) { if (c.ln.days <= 1) donorsNear[c.row.sid] = 1; }); });
    var asking = {};
    idles.forEach(function (x) { x.cands.forEach(function (c) { asking[c.row.sid] = 1; }); });
    var nd = Object.keys(donorsNear).length, na = Object.keys(asking).length;
    var teaser = h('section', { cls: 'section', style: 'padding-top:8px;padding-bottom:64px' }, h('div', { cls: 'wrap card', style: 'display:flex;flex-wrap:wrap;align-items:center;gap:32px;padding:28px 32px;border-radius:24px' }, [
      h('div', { style: 'position:relative;width:170px;flex:none;aspect-ratio:1000/1119' }, [
        h('img', { src: 'img/india-map.svg', alt: 'Map of India showing your store', style: 'position:absolute;inset:0;width:100%;height:100%' }),
        h('span', { cls: 'dot', style: 'position:absolute;left:' + st.mx + '%;top:' + st.my + '%;width:10px;height:10px;margin:-5px 0 0 -5px;background:#E8925A' })
      ]),
      h('div', { style: 'flex:1 1 360px', cls: 'col' }, [
        h('span', { cls: 'eyebrow', text: '04 — Your store in the network' }),
        h('h2', { cls: 'h2', style: 'font-size:28px', text: nd + ' ' + plural(nd, 'donor store') + ' within a day. ' + na + ' ' + plural(na, 'store') + ' asking for your idle stock.' }),
        h('p', { cls: 'muted', style: 'margin:0;font-size:15px', text: 'Aurel runs ' + M.storeList.length + ' stores across India. What you’re short of is usually resting somewhere close.' })
      ]),
      h('button', { cls: 'btn outline-gold', onclick: function () { go('network', { city: st.city }); }, text: 'Explore the map' })
    ]));
    page.appendChild(teaser);
    return page;
  }
  function articleCard(x) {
    var save = x.kindOf === 'save', pl = planFor(x);
    var days = Math.max(1, Math.round(x.cover));
    var fact = save ? (x.av === 0 ? 'Already out of stock here, and it sells ' + x.v.toFixed(1) + ' a day. Every day empty is a lost sale.' : x.av + ' left, selling ' + x.v.toFixed(1) + ' a day. Out of stock in about ' + days + ' ' + plural(days, 'day') + '.')
      : (x.av + ' on hand, ' + x.s28 + ' sold in 28 days. ' + x.cands.length + ' ' + plural(x.cands.length, 'store') + ' can sell it, led by ' + x.cands[0].row.store.city + '.');
    return h('button', { cls: 'acard', onclick: function () { go(save ? 'save' : 'idle', save ? { saveKey: x.key } : { idleKey: x.key }); } }, [
      h('div', { cls: 'img' }, [productArt(x.kind, x.tint, x.name + ' in ' + x.col), h('span', { cls: 'tag ' + (save ? 'save' : 'idle'), text: save ? 'Save a Sale' : 'Unlock idle' }), h('span', { cls: 'mono sku', text: x.sku })]),
      h('div', { cls: 'body' }, [
        h('div', { cls: 'col', style: 'gap:4px' }, [h('span', { cls: 'serif', style: 'font-size:21px', text: x.name }), h('span', { cls: 'small muted', text: x.col + ' / ' + x.size + ' · ' + inr(x.mrp) + ' · ' + x.store.name })]),
        h('span', { style: 'font-size:14px;line-height:1.45;color:#D6CDBE', text: fact }),
        h('div', { cls: 'foot' }, [
          h('span', { style: 'display:inline-flex;align-items:center;gap:8px;font-size:14px;color:#E9CF95' }, [icon('gem', 16), inr(pl.net) + (save ? ' to protect' : ' to unlock')]),
          h('span', { style: 'font-size:13px;font-weight:500', text: (save ? 'Save the sale' : 'Unlock it') + ' →' })
        ])
      ])
    ]);
  }

  // ------------------------------------------------------------------ filters
  function uniq(list, fn) { var o = {}; list.forEach(function (x) { var v = fn(x); if (v) o[v] = 1; }); return Object.keys(o).sort(); }
  function filterSelect(label, key, f, options, labels) {
    var sel = h('select', { cls: 'select sm', 'aria-label': label, onchange: function (e) { f[key] = e.target.value; render(true); } });
    sel.appendChild(h('option', { value: '', text: label + ' · All' }));
    options.forEach(function (o, i) { sel.appendChild(h('option', { value: o, selected: f[key] === o, text: labels ? labels[i] : o })); });
    return sel;
  }
  function searchBox(placeholder) {
    var inp = h('input', { type: 'search', placeholder: placeholder, value: state.search, 'aria-label': placeholder });
    var timer;
    inp.addEventListener('input', function () { clearTimeout(timer); var v = inp.value; timer = setTimeout(function () { state.search = v; render(false, true); }, 220); });
    return h('label', { cls: 'search' }, [icon('search', 16, '#B3A895', 2), inp]);
  }
  function matchesSearch(x) {
    if (!state.search) return true;
    var q = state.search.toLowerCase();
    return (x.name + ' ' + x.sku + ' ' + x.store.name + ' ' + x.store.city + ' ' + x.col + ' ' + x.cat).toLowerCase().indexOf(q) !== -1;
  }
  function storeOptions(base) {
    return uniq(base, function (r) { return r.sid; }).sort(function (a, b) { return (M.stores[a].city + M.stores[a].name).localeCompare(M.stores[b].city + M.stores[b].name); });
  }

  // ------------------------------------------------------------------ SAVE A SALE
  function viewSave() {
    var f = state.fSave;
    var base = M.risks;
    var list = base.filter(function (x) {
      return (!f.region || x.store.region === f.region) && (!f.state || x.store.state === f.state) && (!f.city || x.store.city === f.city) && (!f.store || x.sid === f.store) &&
        (!f.cat || x.cat === f.cat) && (!f.article || x.name === f.article) && (!f.col || x.col === f.col) && (!f.size || x.size === f.size) && matchesSearch(x);
    });
    var x = M.riskByKey[state.saveKey];
    if (!x || list.indexOf(x) === -1) x = list[0] || null;
    if (x) state.saveKey = x.key;
    var page = h('main', { 'aria-label': 'Save a Sale' });
    var head = h('section', { cls: 'section', style: 'padding-bottom:0' });
    var hw = h('div', { cls: 'wrap col', style: 'gap:14px' });
    var stOpts = storeOptions(base);
    hw.appendChild(h('div', { cls: 'row between center' }, [
      h('span', { cls: 'eyebrow ember', text: 'Save a Sale · ' + num(list.length) + ' of ' + num(base.length) + ' articles at risk this week' }),
      searchBox('Search article, SKU or store')
    ]));
    var anyF = f.region || f.state || f.city || f.store || f.cat || f.article || f.col || f.size || state.search;
    hw.appendChild(h('div', { cls: 'toolbar', role: 'toolbar', 'aria-label': 'Filters' }, [
      filterSelect('Region', 'region', f, uniq(base, function (r) { return r.store.region; })),
      filterSelect('State', 'state', f, uniq(base, function (r) { return r.store.state; })),
      filterSelect('City', 'city', f, uniq(base, function (r) { return r.store.city; })),
      filterSelect('Store', 'store', f, stOpts, stOpts.map(function (id) { return M.stores[id].name + ' · ' + M.stores[id].city; })),
      filterSelect('Category', 'cat', f, uniq(base, function (r) { return r.cat; })),
      filterSelect('Article', 'article', f, uniq(base, function (r) { return r.name; })),
      filterSelect('Colour', 'col', f, uniq(base, function (r) { return r.col; })),
      filterSelect('Size', 'size', f, uniq(base, function (r) { return r.size; })),
      anyF ? h('button', { cls: 'toggle', onclick: function () { state.fSave = { region: '', state: '', city: '', store: '', cat: '', article: '', col: '', size: '' }; state.search = ''; render(true); }, text: 'Clear' }) : null
    ]));
    hw.appendChild(rail(list, x, 'save'));
    if (M.noDonor) hw.appendChild(h('p', { cls: 'xs muted', style: 'margin:0', text: num(M.noDonor) + ' more at-risk positions have no transferable surplus anywhere in the network; they need replenishment from the warehouse instead.' }));
    head.appendChild(hw);
    page.appendChild(head);
    if (!x) { page.appendChild(h('section', { cls: 'section' }, h('div', { cls: 'wrap empty', text: 'No at-risk articles match these filters.' }))); return page; }

    var pl = planFor(x), alloc = allocFor(x);
    var stockout = addDays(SNAPSHOT, Math.max(0, Math.floor(x.cover)));
    var hours = Math.max(1, Math.round(x.cover * 24));
    var stage = h('section', { cls: 'section', style: 'padding-top:24px;padding-bottom:0', 'aria-labelledby': 'art-h' }, h('div', { cls: 'wrap stage' }, [
      h('div', { cls: 'stage-img' }, [
        productArt(x.kind, x.tint, x.name + ' in ' + x.col),
        h('div', { cls: 'tl' }, [h('span', { cls: 'mono', text: 'On hand' }), h('span', { cls: 'num', text: pad2(x.av) })]),
        h('div', { cls: 'tr' }, [h('span', { cls: 'mono', text: 'Velocity · blended' }), h('span', { cls: 'num' }, [x.v.toFixed(1), h('span', { style: 'font-size:18px;color:#B3A895', text: '/day' })])]),
        h('div', { cls: 'banner', style: 'border:1px solid #6E3F22' }, [
          h('span', { style: 'display:flex;align-items:center;gap:12px' }, [h('span', { cls: 'dot', style: 'width:12px;height:12px;background:#E8925A' }), h('span', { cls: 'mono', style: 'color:#F2B48A;font-size:11px', text: 'Projected stockout' })]),
          x.av === 0 ? h('span', { cls: 'serif', style: 'font-size:30px', text: 'Out of stock now' }) : h('span', { cls: 'serif', style: 'font-size:30px' }, [Math.floor(hours / 24) + 'd ' + (hours % 24) + 'h ', h('span', { style: 'font-size:15px;color:#B3A895', text: '· ' + fmtDate(stockout) })])
        ])
      ]),
      h('div', { cls: 'stage-copy fadein' }, [
        h('div', { cls: 'col', style: 'gap:10px' }, [
          h('span', { cls: 'mono', style: 'font-size:11px', text: x.sku + ' · ' + x.cat + ' · ' + x.store.name + ', ' + x.store.city }),
          h('h1', { id: 'art-h', cls: 'h1', style: 'font-size:clamp(34px,4vw,52px)', text: x.name }),
          h('span', { style: 'font-size:18px;font-weight:300;color:#D6CDBE', text: x.col + ' · ' + x.size + ' · ' + inr(x.mrp) + ' · margin ' + inr(x.margin) + ' a unit' })
        ]),
        h('p', { style: 'margin:0;font-size:16px;line-height:1.6;color:#D6CDBE;max-width:620px', text: 'Sold ' + x.s7 + ' in the last 7 days and ' + x.s28 + ' in 28 at ' + x.store.name + (x.av === 0 ? '. It is already out of stock, so every day without a transfer is a lost sale. ' : '. With ' + x.av + ' left, it runs out around ' + fmtDate(stockout) + ' unless stock arrives. ') + x.cands.length + ' ' + plural(x.cands.length, 'store holds', 'stores hold') + ' a genuine surplus of this exact colour and size.' }),
        h('div', { cls: 'card pad col', style: 'gap:16px' }, [
          h('span', { cls: 'mono', text: 'Projected demand · units' }),
          h('div', { cls: 'bars' }, [
            [['7 days', x.d7], ['14 days', x.d14], ['30 days', x.d30]].map(function (d) {
              return h('div', { cls: 'b' }, [h('span', { cls: 'serif', style: 'font-size:24px', text: Math.round(d[1]) }), h('div', { style: 'width:100%;max-width:64px;border-radius:8px 8px 2px 2px;background:#E8925A;opacity:' + (0.45 + d[1] / x.d30 * 0.55).toFixed(2) + ';height:' + Math.max(4, Math.round(d[1] / x.d30 * 80)) + 'px' }), h('span', { cls: 'mono', text: d[0] })]);
            }),
            h('div', { style: 'flex:1.4;display:flex;flex-direction:column;justify-content:flex-end;gap:8px;height:100%;padding-left:18px;border-left:1px solid #2E271D' }, [
              h('span', { cls: 'mono', text: 'To cover 14 days' }),
              h('span', { cls: 'serif', style: 'font-size:44px;line-height:1;color:#F2B48A' }, [String(pl.units), h('span', { style: 'font-size:20px;color:#B3A895', text: ' / ' + x.need })]),
              h('div', { cls: 'track' }, h('i', { style: 'width:' + clamp(pl.units / x.need * 100, 0, 100) + '%;background:#E8925A' })),
              h('span', { cls: 'xs muted', text: 'units allocated from donors · safety stock ' + x.ss })
            ])
          ])
        ])
      ])
    ]));
    page.appendChild(stage);

    // donors
    var dsec = h('section', { cls: 'section', style: 'padding-bottom:0', 'aria-labelledby': 'don-h' });
    var dw = h('div', { cls: 'wrap col', style: 'gap:18px' });
    dw.appendChild(h('div', { cls: 'row between end' }, [
      h('div', { cls: 'col' }, [h('span', { cls: 'eyebrow', text: 'Where it can come from' }), h('h2', { id: 'don-h', cls: 'h2', text: x.cands.length + ' ' + plural(x.cands.length, 'store holds', 'stores hold') + ' the same piece' })]),
      h('span', { cls: 'small muted', style: 'max-width:460px', text: 'Each donor keeps its own 14-day demand and safety stock. Only the true surplus can move. Ranked by on-time arrival, then net value.' })
    ]));
    var mates = h('div', { cls: 'mates' });
    x.cands.forEach(function (c, i) {
      var a = alloc[c.row.sid];
      var q = Math.min(a.q, c.tr), f = freight(c.ln, q), net = Math.min(q, x.need) * x.margin - f;
      var why = !c.onTime ? 'Arrives after the projected stockout' : c.ln.days === 0 ? 'Same-city surplus · ' + coverText(c.row.cover) + ' of cover there' : coverText(c.row.cover) + ' of cover at the donor';
      mates.appendChild(h('div', { cls: 'mate save' + (a.on ? ' on' : '') }, [
        h('div', { cls: 'row between', style: 'align-items:flex-start;gap:8px' }, [
          h('div', { cls: 'col', style: 'gap:3px' }, [h('span', { cls: 'mono', text: 'Donor 0' + (i + 1) }), h('span', { cls: 'serif', style: 'font-size:21px', text: c.row.store.name }), h('span', { cls: 'xs muted', text: c.row.store.city + ' · ' + c.row.s28 + ' sold in 28 days' })]),
          h('button', { cls: 'toggle', 'aria-pressed': a.on ? 'true' : 'false', onclick: function () { a.on = !a.on; if (a.on && a.q <= 0) a.q = Math.min(c.tr, x.need); render(false); }, text: a.on ? 'Selected' : 'Select' })
        ]),
        routeLine('#D8BC86', a.on ? '#E8925A' : '#4A3E2C', '#E8925A'),
        h('div', { cls: 'row between mono' }, [h('span', { text: num(c.ln.km) + ' km' }), h('span', { text: x.store.name })]),
        h('div', { cls: 'row', style: 'gap:8px' }, [h('span', { cls: 'chip' }, [icon('truck', 14), inr(f || freight(c.ln, 1))]), h('span', { cls: 'chip' }, [icon('clock', 14), transitText(c.ln.days)]), h('span', { cls: 'chip' }, [icon('box', 14), c.tr + ' spare'])]),
        h('span', { cls: 'xs muted', text: c.row.av + ' on hand − ' + Math.round(c.row.d14) + ' own demand − ' + c.row.ss + ' safety = ' + c.tr }),
        h('div', { cls: 'foot' }, [stepper(a, c.tr), h('span', { cls: 'col', style: 'align-items:flex-end;gap:0' }, [h('span', { cls: 'mono', text: 'Net' }), h('span', { cls: 'serif gold', style: 'font-size:20px', text: inr(Math.max(0, net)) })])]),
        h('span', { cls: 'xs', style: 'color:' + (c.onTime ? '#B3A895' : '#F2B48A'), text: why })
      ]));
    });
    dw.appendChild(mates);
    dsec.appendChild(dw);
    page.appendChild(dsec);

    // value + CTA
    page.appendChild(h('section', { cls: 'section', style: 'padding-bottom:64px', 'aria-label': 'Value of this transfer' }, h('div', { cls: 'wrap row', style: 'gap:20px;align-items:stretch' }, [
      h('div', { style: 'flex:3 1 620px;min-width:0' }, valueFlow({ title: 'Value of saving this sale', accent: '#E8925A', gainLabel: 'Margin protected', margin: pl.margin, gainNote: pl.sell + ' sellable units × ' + inr(x.margin), cost: pl.cost, ships: pl.ships, net: pl.net, eta: etaText(pl.eta) })),
      h('div', { cls: 'ready save' }, [
        h('span', { cls: 'eyebrow', text: 'Ready when you are' }),
        h('span', { style: 'font-size:15px;line-height:1.5;color:#D6CDBE', text: pl.units ? pl.units + ' units from ' + pl.ships + ' ' + plural(pl.ships, 'store') + ' reach ' + x.store.name + ' ' + etaText(pl.eta) + (pl.eta < x.cover ? ', before the projected stockout.' : ' — after the projected stockout.') : 'Select at least one donor store.' }),
        h('button', { cls: 'btn primary', disabled: !pl.units, onclick: function () { go('review', { review: { kind: 'save', key: x.key } }); }, text: 'Create transfer order' })
      ])
    ])));
    return page;
  }
  function routeLine(fromColor, lineColor, toColor) {
    return s('svg', { cls: 'route', viewBox: '0 0 220 30', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, [
      s('circle', { cx: 8, cy: 15, r: 5, fill: fromColor }),
      s('line', { x1: 16, y1: 15, x2: 204, y2: 15, stroke: lineColor, 'stroke-width': 1.5, 'stroke-dasharray': '4 6' }),
      s('circle', { cx: 212, cy: 15, r: 5, fill: toColor })
    ]);
  }
  function stepper(a, max) {
    var inp = h('input', { type: 'number', min: 0, max: max, value: Math.min(a.q, max), 'aria-label': 'Units to move', onchange: function (e) { a.q = clamp(parseInt(e.target.value, 10) || 0, 0, max); a.on = a.q > 0; render(false); } });
    return h('div', { cls: 'stepper' }, [
      h('button', { 'aria-label': 'Fewer units', onclick: function () { a.q = clamp(Math.min(a.q, max) - 1, 0, max); if (a.q === 0) a.on = false; render(false); }, text: '−' }),
      inp,
      h('button', { 'aria-label': 'More units', onclick: function () { a.q = clamp(Math.min(a.q, max) + 1, 0, max); a.on = true; render(false); }, text: '+' })
    ]);
  }
  function rail(list, sel, kind) {
    var r = h('div', { cls: 'rail', role: 'list', 'aria-label': kind === 'save' ? 'At-risk articles' : 'Idle articles' });
    list.slice(0, 60).forEach(function (x) {
      var note = kind === 'save' ? (x.av === 0 ? 'Out of stock now · ' : 'Out in ' + Math.max(0, x.cover).toFixed(1) + ' days · ') + inr(planFor(x).net) : x.age + ' days idle · ' + inr(planFor(x).net);
      r.appendChild(h('button', { role: 'listitem', cls: 'rail-item ' + kind + (x === sel ? ' on' : ''), 'aria-current': x === sel ? 'true' : null, onclick: function () { state[kind === 'save' ? 'saveKey' : 'idleKey'] = x.key; render(false); } }, [
        h('div', { cls: 'thumb' }, productArt(x.kind, x.tint, x.name, true)),
        h('span', { cls: 'col', style: 'gap:3px;min-width:0' }, [h('span', { cls: 't', text: x.name + ' · ' + x.col + ' ' + x.size }), h('span', { cls: 'xs muted t', text: x.store.name + ', ' + x.store.city }), h('span', { cls: 'xs', style: 'color:' + (kind === 'save' ? '#F2B48A' : '#BFD3F7'), text: note })])
      ]));
    });
    if (list.length > 60) r.appendChild(h('span', { cls: 'xs muted', style: 'align-self:center;padding:0 12px;white-space:nowrap', text: '+' + num(list.length - 60) + ' more · refine filters' }));
    return r;
  }

  // ------------------------------------------------------------------ UNLOCK IDLE
  function viewIdle() {
    var f = state.fIdle, base = M.idles;
    var ageBand = function (a) { return a >= 120 ? '120+ days' : a >= 90 ? '90–119 days' : '60–89 days'; };
    var list = base.filter(function (x) {
      return (!f.store || x.sid === f.store) && (!f.region || x.store.region === f.region) && (!f.cat || x.cat === f.cat) && (!f.age || ageBand(x.age) === f.age) && matchesSearch(x);
    });
    var x = M.idleByKey[state.idleKey];
    if (!x || list.indexOf(x) === -1) x = list[0] || null;
    if (x) state.idleKey = x.key;
    var page = h('main', { 'aria-label': 'Unlock Idle Stock' });
    var head = h('section', { cls: 'section', style: 'padding-bottom:0' });
    var hw = h('div', { cls: 'wrap col', style: 'gap:14px' });
    var totalVal = base.reduce(function (a, r) { return a + r.av * r.mrp; }, 0);
    var stOpts = storeOptions(base);
    hw.appendChild(h('div', { cls: 'row between center' }, [
      h('span', { cls: 'eyebrow azure', text: 'Unlock idle stock · ' + num(list.length) + ' of ' + num(base.length) + ' wanted elsewhere · ' + inrShort(totalVal) + ' resting' }),
      searchBox('Search article, SKU or store')
    ]));
    hw.appendChild(h('div', { cls: 'toolbar', role: 'toolbar', 'aria-label': 'Filters' }, [
      filterSelect('Store', 'store', f, stOpts, stOpts.map(function (id) { return M.stores[id].name + ' · ' + M.stores[id].city; })),
      filterSelect('Region', 'region', f, uniq(base, function (r) { return r.store.region; })),
      filterSelect('Category', 'cat', f, uniq(base, function (r) { return r.cat; })),
      filterSelect('Ageing', 'age', f, ['60–89 days', '90–119 days', '120+ days']),
      (f.store || f.region || f.cat || f.age || state.search) ? h('button', { cls: 'toggle', onclick: function () { state.fIdle = { store: '', region: '', cat: '', age: '' }; state.search = ''; render(true); }, text: 'Clear' }) : null
    ]));
    hw.appendChild(rail(list, x, 'idle'));
    var deadVal = M.dead.reduce(function (a, r) { return a + r.av * r.mrp; }, 0);
    var deadSkus = uniq(M.dead, function (r) { return r.sku; }).length;
    hw.appendChild(h('div', { cls: 'notice' }, [icon('info', 18), h('span', { style: 'flex:1 1 400px', text: deadSkus + ' SKUs (' + inrShort(deadVal) + ') aren’t selling anywhere in the network, so they are never moved. They’re set aside for a markdown, liquidation or discontinuation decision.' }),
      h('button', { cls: 'toggle', 'aria-expanded': state.showDead ? 'true' : 'false', onclick: function () { state.showDead = !state.showDead; render(false); }, text: state.showDead ? 'Hide list' : 'View the list' })]));
    if (state.showDead) {
      var bySku = {};
      M.dead.forEach(function (r) { var b = bySku[r.sku] = bySku[r.sku] || { r: r, units: 0, stores: 0 }; b.units += r.av; b.stores++; });
      var tbl = h('table', { cls: 'lines' }, [h('thead', null, h('tr', null, ['Article', 'SKU', 'Stores', 'Units', 'Value', 'Best store velocity'].map(function (t) { return h('th', { scope: 'col', text: t }); })))]);
      var tb = h('tbody');
      Object.keys(bySku).sort(function (a, b) { return bySku[b].units * bySku[b].r.mrp - bySku[a].units * bySku[a].r.mrp; }).forEach(function (k) {
        var b = bySku[k];
        tb.appendChild(h('tr', null, [h('td', { text: b.r.name + ' · ' + b.r.col + ' / ' + b.r.size }), h('td', { text: k }), h('td', { cls: 'num', text: b.stores }), h('td', { cls: 'num', text: b.units }), h('td', { cls: 'num', text: inr(b.units * b.r.mrp) }), h('td', { text: M.maxV[k].toFixed(2) + ' / day' })]));
      });
      tbl.appendChild(tb);
      hw.appendChild(h('div', { cls: 'card pad', style: 'overflow-x:auto' }, tbl));
    }
    head.appendChild(hw);
    page.appendChild(head);
    if (!x) { page.appendChild(h('section', { cls: 'section' }, h('div', { cls: 'wrap empty', text: 'No idle articles match these filters.' }))); return page; }

    var pl = planFor(x), alloc = allocFor(x);
    var selling = (M.bySku[x.sku] || []).filter(function (r) { return r !== x && r.s28 > 0; }).sort(function (a, b) { return b.s28 - a.s28; }).slice(0, 5);
    var maxS = selling.length ? selling[0].s28 : 1;
    page.appendChild(h('section', { cls: 'section', style: 'padding-top:24px;padding-bottom:0', 'aria-labelledby': 'idle-h' }, h('div', { cls: 'wrap stage' }, [
      h('div', { cls: 'stage-img' }, [
        productArt(x.kind, x.tint, x.name + ' in ' + x.col),
        h('div', { cls: 'tl' }, [h('span', { cls: 'mono', text: 'On hand' }), h('span', { cls: 'num', text: pad2(x.av) })]),
        h('div', { cls: 'tr' }, [h('span', { cls: 'mono', text: 'Sold · 28d' }), h('span', { cls: 'num', text: pad2(x.s28) })]),
        h('div', { cls: 'banner', style: 'border:1px solid #34507E' }, [
          h('span', { style: 'display:flex;align-items:center;gap:12px' }, [h('span', { style: 'width:12px;height:12px;border-radius:50%;background:#A9C4F5;display:inline-block' }), h('span', { cls: 'mono', style: 'color:#BFD3F7;font-size:11px', text: 'Resting on the floor' })]),
          h('span', { cls: 'serif', style: 'font-size:30px' }, [x.age + ' days ', h('span', { style: 'font-size:15px;color:#B3A895', text: '· ' + inr(x.av * x.mrp) + ' idle' })])
        ])
      ]),
      h('div', { cls: 'stage-copy fadein' }, [
        h('div', { cls: 'col', style: 'gap:10px' }, [
          h('span', { cls: 'mono', style: 'font-size:11px', text: x.sku + ' · ' + x.cat + ' · ' + x.store.name + ', ' + x.store.city }),
          h('h1', { id: 'idle-h', cls: 'h1', style: 'font-size:clamp(34px,4vw,52px)', text: x.name }),
          h('span', { style: 'font-size:18px;font-weight:300;color:#D6CDBE', text: x.col + ' · ' + x.size + ' · ' + inr(x.mrp) + ' · margin ' + inr(x.margin) + ' a unit' })
        ]),
        h('p', { style: 'margin:0;font-size:16px;line-height:1.6;color:#D6CDBE;max-width:620px', text: 'At ' + x.store.name + ' this has ' + coverText(x.cover) + ' of cover. Elsewhere it’s a different story: ' + x.cands.length + ' ' + plural(x.cands.length, 'store has', 'stores have') + ' proven sales of this exact SKU and will run short within two weeks.' }),
        h('div', { cls: 'card pad col', style: 'gap:14px' }, [
          h('div', { cls: 'row between center' }, [h('span', { cls: 'mono', text: 'Where the same SKU is selling · 28 days' }), h('span', { cls: 'xs muted', text: 'units sold' })]),
          selling.map(function (r) {
            return h('div', { style: 'display:flex;align-items:center;gap:12px' }, [h('span', { style: 'width:170px;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', text: r.store.name + ', ' + r.store.city }), h('div', { cls: 'hbar' }, h('i', { style: 'width:' + Math.round(r.s28 / maxS * 100) + '%;background:#A9C4F5' })), h('span', { cls: 'serif', style: 'width:32px;text-align:right;font-size:17px', text: r.s28 })]);
          }),
          h('div', { cls: 'col', style: 'gap:8px;padding-top:12px;border-top:1px solid #2E271D' }, [
            h('div', { cls: 'row between small', style: 'gap:8px' }, [h('span', { text: 'Spare to move: ' + x.av + ' on hand − ' + Math.round(x.d30) + ' own 30-day demand − ' + x.ss + ' safety = ' + x.tr }), h('span', { cls: 'muted', text: pl.units + ' of ' + x.tr + ' placed' })]),
            h('div', { cls: 'track' }, h('i', { style: 'width:' + clamp(pl.units / x.tr * 100, 0, 100) + '%;background:#A9C4F5' }))
          ])
        ])
      ])
    ])));

    var dsec = h('section', { cls: 'section', style: 'padding-bottom:0', 'aria-labelledby': 'dest-h' });
    var dw = h('div', { cls: 'wrap col', style: 'gap:18px' });
    dw.appendChild(h('div', { cls: 'row between end' }, [
      h('div', { cls: 'col' }, [h('span', { cls: 'eyebrow', text: 'Where it will sell' }), h('h2', { id: 'dest-h', cls: 'h2', text: x.cands.length + ' ' + plural(x.cands.length, 'store is', 'stores are') + ' asking for it' })]),
      h('span', { cls: 'small muted', style: 'max-width:460px', text: 'A store qualifies only with proven sales of this exact SKU and a 14-day shortfall.' + (x.notNeeded ? ' ' + x.notNeeded + ' other ' + plural(x.notNeeded, 'store sells', 'stores sell') + ' it but doesn’t need more.' : '') })
    ]));
    var mates = h('div', { cls: 'mates' });
    var used = 0;
    x.cands.forEach(function (c) { var a = alloc[c.row.sid]; if (a.on) used += Math.min(a.q, c.gap); });
    x.cands.forEach(function (c, i) {
      var a = alloc[c.row.sid];
      var q = Math.min(a.q, c.gap), f = freight(c.ln, q), net = q * x.margin - f;
      var cap = Math.min(c.gap, x.tr - used + (a.on ? q : 0));
      mates.appendChild(h('div', { cls: 'mate idle' + (a.on ? ' on' : '') }, [
        h('div', { cls: 'row between', style: 'align-items:flex-start;gap:8px' }, [
          h('div', { cls: 'col', style: 'gap:3px' }, [h('span', { cls: 'mono', text: 'Destination 0' + (i + 1) }), h('span', { cls: 'serif', style: 'font-size:21px', text: c.row.store.name }), h('span', { cls: 'xs muted', text: c.row.store.city + ' · sold ' + c.row.s28 + ' in 28 days' })]),
          h('button', { cls: 'toggle', 'aria-pressed': a.on ? 'true' : 'false', onclick: function () { a.on = !a.on; if (a.on) a.q = Math.max(1, Math.min(a.q, cap)); render(false); }, text: a.on ? 'Selected' : 'Select' })
        ]),
        routeLine('#A9C4F5', a.on ? '#A9C4F5' : '#4A3E2C', '#D8BC86'),
        h('div', { cls: 'row between mono' }, [h('span', { text: x.store.name }), h('span', { text: num(c.ln.km) + ' km' })]),
        h('div', { cls: 'row', style: 'gap:8px' }, [h('span', { cls: 'chip' }, [icon('truck', 14), inr(f || freight(c.ln, 1))]), h('span', { cls: 'chip' }, [icon('clock', 14), transitText(c.ln.days)]), h('span', { cls: 'chip' }, [icon('trend', 14), 'gap ' + c.gap])]),
        h('span', { cls: 'xs muted', text: Math.round(c.row.d14) + ' demand + ' + c.row.ss + ' safety − ' + c.row.av + ' on hand = gap ' + c.gap }),
        h('div', { cls: 'foot' }, [stepper(a, Math.max(0, cap)), h('span', { cls: 'col', style: 'align-items:flex-end;gap:0' }, [h('span', { cls: 'mono', text: 'Net' }), h('span', { cls: 'serif gold', style: 'font-size:20px', text: inr(Math.max(0, net)) })])]),
        h('span', { cls: 'xs muted', text: coverText(c.row.cover) + ' of cover left there' })
      ]));
    });
    dw.appendChild(mates);
    dsec.appendChild(dw);
    page.appendChild(dsec);

    page.appendChild(h('section', { cls: 'section', style: 'padding-bottom:64px', 'aria-label': 'Value of this transfer' }, h('div', { cls: 'wrap row', style: 'gap:20px;align-items:stretch' }, [
      h('div', { style: 'flex:3 1 620px;min-width:0' }, valueFlow({ title: 'Value of unlocking this stock', accent: '#A9C4F5', gainLabel: 'Margin unlocked', margin: pl.margin, gainNote: pl.units + ' units × ' + inr(x.margin), cost: pl.cost, ships: pl.ships, net: pl.net, eta: etaText(pl.eta), extra: [['tag', 'Markdown avoided ' + inr(pl.markdown)], ['box', 'Holding cost saved ' + inr(pl.holding)]] })),
      h('div', { cls: 'ready idle' }, [
        h('span', { cls: 'eyebrow', style: 'color:#BFD3F7', text: inrShort(pl.value) + ' of stock back in play' }),
        h('span', { style: 'font-size:15px;line-height:1.5;color:#D6CDBE', text: pl.units ? pl.units + ' units leave a store where they rest and land where they sell, ' + etaText(pl.eta) + '.' : 'Select at least one destination.' }),
        h('button', { cls: 'btn primary', disabled: !pl.units, onclick: function () { go('review', { review: { kind: 'idle', key: x.key } }); }, text: 'Create transfer order' })
      ])
    ])));
    return page;
  }

  // ------------------------------------------------------------------ REVIEW
  var submittedApprover = 'the approver';
  function nextOrderId() {
    var mx = 0;
    M.transfers.concat(state.orders).forEach(function (o) { var n = parseInt(String(o.id).replace(/\D/g, ''), 10); if (n > mx) mx = n; });
    return 'TO-' + (mx + 1);
  }
  function viewReview() {
    var r = state.review;
    var x = r ? (r.kind === 'save' ? M.riskByKey[r.key] : M.idleByKey[r.key]) : null;
    var page = h('main', { 'aria-label': 'Review transfer order' });
    if (!x) {
      page.appendChild(h('section', { cls: 'section' }, h('div', { cls: 'wrap empty' }, ['Pick an opportunity first. ', h('button', { cls: 'btn', onclick: function () { go('save'); }, text: 'Go to Save a Sale' })])));
      return page;
    }
    var save = r.kind === 'save', pl = planFor(x), accent = save ? '#E8925A' : '#A9C4F5';
    var submitted = state.submitted;
    var steps = ['Recommendation', 'Allocation', 'Review', 'Submitted'], current = submitted ? 4 : 3;
    var head = h('section', { cls: 'section', style: 'padding-bottom:0', 'aria-labelledby': 'rv-h' });
    var hw = h('div', { cls: 'wrap col', style: 'gap:22px' });
    hw.appendChild(h('button', { cls: 'toggle', style: 'align-self:flex-start', onclick: function () { go(save ? 'save' : 'idle'); } }, [icon('back', 14, 'currentColor', 2.2), ' Back to the article']));
    var headline = save ? [pl.ships + ' ' + plural(pl.ships, 'store') + '. ' + pl.units + ' ' + plural(pl.units, 'piece') + '.', 'One saved sale.'] : ['One store. ' + pl.ships + ' ' + plural(pl.ships, 'destination') + '.', inrShort(pl.value) + ' back in play.'];
    hw.appendChild(h('div', { cls: 'row between end', style: 'gap:18px' }, [
      h('div', { cls: 'col', style: 'gap:10px' }, [
        h('span', { cls: 'eyebrow', style: 'color:' + accent, text: 'Transfer order · ' + (save ? 'Save a Sale' : 'Unlock idle stock') + ' · ' + x.name + ' ' + x.col + ' / ' + x.size }),
        h('h1', { id: 'rv-h', cls: 'h1', style: 'font-size:clamp(32px,4vw,48px)' }, [headline[0], h('br'), h('em', { text: headline[1] })])
      ]),
      h('ol', { cls: 'steps', 'aria-label': 'Progress' }, steps.map(function (lbl, i) {
        var n = i + 1, done = n < current, active = n === current;
        return h('li', { cls: done ? 'done' : active ? 'active' : '', 'aria-current': active ? 'step' : null }, [h('span', { text: done ? '✓' : n }), lbl]);
      }))
    ]));
    if (submitted) {
      hw.appendChild(h('div', { cls: 'success fadein', role: 'status' }, [
        h('div', { cls: 'seal' }, icon('check', 26, '#14110D', 2.2)),
        h('div', { cls: 'col', style: 'flex:1 1 320px;gap:4px' }, [h('span', { cls: 'serif', style: 'font-size:22px', text: 'Sent for approval' }), h('span', { cls: 'small', style: 'color:#D6CDBE', text: submitted.join(', ') + ' ' + plural(submitted.length, 'is', 'are') + ' now pending approval with the ' + submittedApprover + '. Follow ' + plural(submitted.length, 'it', 'them') + ' in Transfers.' })]),
        h('button', { cls: 'btn primary', onclick: function () { go('orders', { orderTab: 'Pending approval', orderSel: submitted[0] }); }, text: 'Follow the journey' })
      ]));
    }
    // route canvas
    var lefts, rights, single;
    if (save) {
      lefts = pl.lines.map(function (l) { return { title: l.from.name, sub: 'From · ' + num(l.km) + ' km', note: l.q + ' units · ' + transitText(l.days).toLowerCase() + ' · ' + inr(l.cost) }; });
      rights = [{ title: x.store.name, sub: 'To', note: x.av + ' → ' + (x.av + pl.units) + ' units' }]; single = 'right';
    } else {
      lefts = [{ title: x.store.name, sub: 'From', note: x.av + ' → ' + (x.av - pl.units) + ' units' }];
      rights = pl.lines.map(function (l) { return { title: l.to.name, sub: 'To · ' + num(l.km) + ' km', note: l.q + ' units · ' + transitText(l.days).toLowerCase() + ' · ' + inr(l.cost) }; }); single = 'left';
    }
    var n = Math.max(lefts.length, rights.length, 1), H = Math.max(240, n * 104 + 40);
    var canvas = h('div', { cls: 'route-canvas', role: 'img', 'aria-label': 'Route of this transfer', style: 'height:' + H + 'px' });
    var paths = [];
    function ys(count) { var out = []; for (var i = 0; i < count; i++) out.push(count === 1 ? H / 2 : 52 + i * ((H - 104) / (count - 1))); return out; }
    var ly = ys(lefts.length), ry = ys(rights.length), mid = (H / 2).toFixed(0);
    var svg = s('svg', { viewBox: '0 0 960 ' + H, width: 960, height: H, style: 'position:absolute;left:0;top:0', 'aria-hidden': 'true' });
    if (single === 'right') ly.forEach(function (y) { var yy = y.toFixed(0); paths.push('M200 ' + yy + 'C440 ' + yy + ' 560 ' + mid + ' 740 ' + mid); });
    else ry.forEach(function (y) { var yy = y.toFixed(0); paths.push('M220 ' + mid + 'C400 ' + mid + ' 520 ' + yy + ' 760 ' + yy); });
    paths.forEach(function (d) {
      svg.appendChild(s('path', { d: d, fill: 'none', stroke: '#3A2E20', 'stroke-width': 6, 'stroke-linecap': 'round' }));
      svg.appendChild(s('path', { cls: 'flow', d: d, fill: 'none', stroke: accent, 'stroke-width': 1.6, 'stroke-dasharray': '4 8' }));
    });
    canvas.appendChild(svg);
    paths.forEach(function (d, i) {
      canvas.appendChild(h('div', { cls: 'truck', style: 'offset-path:path(\'' + d + '\');animation-duration:' + (4.2 + i * 0.7).toFixed(1) + 's;animation-delay:' + (i * 0.6).toFixed(1) + 's' }, icon('truck', 16, '#14110D', 2)));
    });
    function nodeCard(o, top, left) {
      return h('div', { cls: 'node', style: 'top:' + Math.round(top - 40) + 'px;left:' + left + 'px' }, [h('span', { cls: 'mono', text: o.sub }), h('span', { cls: 'serif', style: 'font-size:18px', text: o.title }), h('span', { cls: 'xs', style: 'color:#D6CDBE', text: o.note })]);
    }
    function destCard(o, top, left) {
      return h('div', { cls: 'dest', style: 'top:' + Math.round(top - 80) + 'px;left:' + left + 'px;border:1px solid ' + (save ? '#8A5330' : '#34507E') }, [
        h('div', { style: 'width:86px;flex:none' }, productArt(x.kind, x.tint, x.name, true)),
        h('div', { style: 'flex:1;padding:14px 12px;background:#1F1810;display:flex;flex-direction:column;justify-content:center;gap:4px' }, [h('span', { cls: 'mono', style: 'color:' + accent, text: o.sub }), h('span', { cls: 'serif', style: 'font-size:18px', text: o.title }), h('span', { cls: 'xs', style: 'color:#D6CDBE', text: o.note })])
      ]);
    }
    if (single === 'right') { lefts.forEach(function (o, i) { canvas.appendChild(nodeCard(o, ly[i], 0)); }); canvas.appendChild(destCard(rights[0], H / 2, 744)); }
    else { canvas.appendChild(destCard(lefts[0], H / 2, 0)); rights.forEach(function (o, i) { canvas.appendChild(nodeCard(o, ry[i], 764)); }); }
    hw.appendChild(h('div', { cls: 'route-stage' }, canvas));
    hw.appendChild(valueFlow(save
      ? { title: 'What this order earns', accent: accent, gainLabel: 'Margin protected', margin: pl.margin, gainNote: pl.sell + ' sellable units × ' + inr(x.margin), cost: pl.cost, ships: pl.ships, net: pl.net, eta: 'by ' + fmtDate(addDays(SNAPSHOT, pl.eta)) }
      : { title: 'What this order earns', accent: accent, gainLabel: 'Margin unlocked', margin: pl.margin, gainNote: pl.units + ' units × ' + inr(x.margin), cost: pl.cost, ships: pl.ships, net: pl.net, eta: 'by ' + fmtDate(addDays(SNAPSHOT, pl.eta)), extra: [['tag', 'Markdown avoided ' + inr(pl.markdown)]] }));
    head.appendChild(hw);
    page.appendChild(head);

    // lines + approval
    var tbl = h('table', { cls: 'lines' }, [h('thead', null, h('tr', null, ['Article', 'From', 'To', 'Units', 'Freight', 'Arrives'].map(function (t, i) { return h('th', { scope: 'col', style: i === 3 || i === 4 ? 'text-align:right' : '', text: t }); })))]);
    var tb = h('tbody');
    pl.lines.forEach(function (l) {
      tb.appendChild(h('tr', null, [h('td', null, [x.name, h('br'), h('span', { cls: 'xs muted', text: x.sku + ' · ' + x.col + ' / ' + x.size })]), h('td', { text: l.from.name + ', ' + l.from.city }), h('td', { text: l.to.name + ', ' + l.to.city }), h('td', { cls: 'num', text: l.q }), h('td', { style: 'text-align:right', text: inr(l.cost) }), h('td', null, [fmtDate(addDays(SNAPSHOT, l.days)), h('br'), h('span', { cls: 'xs muted', text: l.mode })])]));
    });
    tbl.appendChild(tb);
    var approver = h('select', { 'aria-label': 'Approver' }, ['Regional Ops Manager · ' + x.store.region, 'Merchandising Lead · ' + x.cat, 'Store Manager · ' + x.store.name].map(function (o) { return h('option', { text: o }); }));
    var priority = h('select', { 'aria-label': 'Priority' }, (save ? ['Urgent · stockout in ' + Math.max(1, Math.round(x.cover)) + ' days', 'Standard'] : ['Standard', 'Urgent']).map(function (o) { return h('option', { text: o }); }));
    var note = h('textarea', { rows: 3, placeholder: 'e.g. Weekend footfall will be high; please approve before the 2 pm courier cut-off.', 'aria-label': 'Note for the approver' });
    var why = save
      ? ['Every donor stays above its own 14-day demand plus safety stock.', pl.eta < x.cover ? 'Stock lands before the projected stockout on ' + fmtDate(addDays(SNAPSHOT, Math.floor(x.cover))) + '.' : 'Some stock lands after the projected stockout; consider a faster donor.', 'Freight is ' + (pl.margin ? Math.round(pl.cost / pl.margin * 100) : 0) + '% of the margin it protects.']
      : ['Every destination has sold this exact SKU in the last 28 days.', 'Units are capped at each store’s 14-day shortfall, so nothing new goes idle.', x.store.name + ' keeps its own 30-day demand plus safety stock.'];
    page.appendChild(h('section', { cls: 'section', style: 'padding-bottom:64px', 'aria-label': 'Order details' }, h('div', { cls: 'wrap row', style: 'gap:20px;align-items:flex-start' }, [
      h('div', { style: 'flex:2 1 560px;min-width:0;display:flex;flex-direction:column;gap:20px' }, [
        h('div', { cls: 'card pad col', style: 'gap:12px' }, [h('span', { cls: 'eyebrow', text: 'Order lines' }), h('div', { style: 'overflow-x:auto' }, tbl)]),
        h('div', { cls: 'card pad col', style: 'gap:14px' }, [
          h('span', { cls: 'eyebrow', text: 'Approval' }),
          h('div', { cls: 'row' }, [h('label', { cls: 'field' }, ['Approver', approver]), h('label', { cls: 'field' }, ['Priority', priority])]),
          h('label', { cls: 'field' }, ['Note for the approver (optional)', note])
        ])
      ]),
      h('aside', { cls: 'card', style: 'flex:1 1 320px;min-width:0;padding:26px;background:#1F1810;border-color:#4A3E2C;display:flex;flex-direction:column;gap:16px', 'aria-labelledby': 'why-h' }, [
        h('h2', { id: 'why-h', cls: 'h2', style: 'font-size:24px', text: 'Why this plan' }),
        h('ul', { style: 'margin:0;padding-left:18px;display:flex;flex-direction:column;gap:10px;font-size:14px;line-height:1.5;color:#D6CDBE' }, why.map(function (w) { return h('li', { text: w }); })),
        h('button', { cls: 'btn primary', disabled: !!submitted || !pl.units, onclick: function () {
          submittedApprover = approver.value.split(' · ')[0];
          var ids = [];
          pl.lines.forEach(function (l) {
            var id = nextOrderId();
            state.orders.push({ id: id, type: save ? 'Save a Sale' : 'Unlock Idle', sku: x.sku, name: x.name, col: x.col, size: x.size, kind: x.kind, tint: x.tint, from: l.from.id, to: l.to.id, qty: l.q, cost: l.cost,
              net: Math.round(save ? pl.net * l.q / Math.max(1, pl.units) : l.q * x.margin - l.cost), created: new Date(SNAPSHOT.getTime()), expected: addDays(SNAPSHOT, l.days), completed: null, status: 'Pending approval', session: true,
              approver: approver.value, priority: priority.value, note: note.value });
            ids.push(id);
          });
          saveSession();
          state.submitted = ids;
          render(true);
        }, text: submitted ? 'Submitted' : 'Submit for approval' }),
        h('button', { cls: 'btn', onclick: function () { go(save ? 'save' : 'idle'); }, text: 'Change the allocation' })
      ])
    ])));
    return page;
  }

  // ------------------------------------------------------------------ ORDERS
  var STAGES = ['Pending approval', 'Approved', 'Dispatched', 'In transit', 'Completed'];
  function allOrders() {
    return state.orders.concat(M.transfers).map(function (o) {
      var st = state.overrides[o.id];
      if (st && st !== o.status) { var c = {}; Object.keys(o).forEach(function (k) { c[k] = o[k]; }); c.status = st; if (st === 'Completed' && !c.completed) c.completed = c.expected; return c; }
      return o;
    });
  }
  function viewOrders() {
    var orders = allOrders();
    orders.sort(function (a, b) { return ((b.session ? 1 : 0) - (a.session ? 1 : 0)) || ((b.created ? b.created.getTime() : 0) - (a.created ? a.created.getTime() : 0)) || b.id.localeCompare(a.id); });
    var counts = { All: orders.length };
    STAGES.forEach(function (sname) { counts[sname] = 0; });
    var inflight = 0, inflightVal = 0, onTime = 0, completed = 0;
    orders.forEach(function (o) {
      counts[o.status] = (counts[o.status] || 0) + 1;
      if (o.status !== 'Completed') { inflight++; inflightVal += o.net; }
      else { completed++; if (o.completed && o.expected && o.completed <= o.expected) onTime++; }
    });
    var list = orders.filter(function (o) { return state.orderTab === 'All' || o.status === state.orderTab; });
    var sel = null;
    list.forEach(function (o) { if (o.id === state.orderSel) sel = o; });
    if (!sel) sel = list.filter(function (o) { return o.status !== 'Completed'; })[0] || list[0] || null;
    var page = h('main', { 'aria-label': 'Transfers' });
    var sec = h('section', { cls: 'section', style: 'padding-bottom:64px', 'aria-labelledby': 'tj-h' });
    var w = h('div', { cls: 'wrap col', style: 'gap:24px' });
    w.appendChild(h('div', { cls: 'row between end', style: 'gap:18px' }, [
      h('div', { cls: 'col', style: 'gap:10px' }, [h('span', { cls: 'eyebrow', text: 'Transfers · simulated in this prototype' }), h('h1', { id: 'tj-h', cls: 'h1', style: 'font-size:clamp(32px,4vw,48px)', text: 'Stock on the move' })]),
      h('div', { cls: 'row', style: 'gap:28px' }, [
        h('div', { cls: 'col', style: 'gap:2px' }, [h('span', { cls: 'mono', text: 'In flight' }), h('span', { cls: 'serif', style: 'font-size:30px', text: num(inflight) + ' ' + plural(inflight, 'order') })]),
        h('div', { cls: 'col', style: 'gap:2px' }, [h('span', { cls: 'mono', text: 'Value in flight' }), h('span', { cls: 'serif gold', style: 'font-size:30px', text: inrShort(inflightVal) })]),
        h('div', { cls: 'col', style: 'gap:2px' }, [h('span', { cls: 'mono', text: 'On time · completed' }), h('span', { cls: 'serif', style: 'font-size:30px', text: (completed ? Math.round(onTime / completed * 100) : 0) + '%' })])
      ])
    ]));
    w.appendChild(h('div', { cls: 'tabs', role: 'tablist', 'aria-label': 'Status' }, ['All'].concat(STAGES).map(function (t) {
      return h('button', { role: 'tab', 'aria-selected': state.orderTab === t ? 'true' : 'false', onclick: function () { state.orderTab = t; state.orderSel = null; render(false); } }, [t + ' ', h('span', { style: 'opacity:.75', text: num(counts[t] || 0) })]);
    })));
    var body = h('div', { cls: 'row', style: 'gap:20px;align-items:flex-start' });
    var left = h('div', { style: 'flex:2 1 620px;min-width:0;display:flex;flex-direction:column;gap:12px' });
    if (!list.length) left.appendChild(h('div', { cls: 'empty', text: 'No orders in this stage.' }));
    list.slice(0, 40).forEach(function (o) {
      var pct = STAGES.indexOf(o.status) / (STAGES.length - 1) * 100;
      var from = M.stores[o.from] || { name: o.from, city: '' }, to = M.stores[o.to] || { name: o.to, city: '' };
      var on = sel && o.id === sel.id;
      left.appendChild(h('button', { cls: 'journey' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', onclick: function () { state.orderSel = o.id; render(false); } }, [
        h('div', { cls: 'thumb' }, productArt(o.kind, o.tint, o.name, true)),
        h('div', { style: 'flex:1 1 380px;min-width:0;display:flex;flex-direction:column;gap:10px' }, [
          h('div', { cls: 'row between', style: 'align-items:baseline;gap:8px' }, [
            h('span', { style: 'display:flex;flex-wrap:wrap;align-items:baseline;gap:10px' }, [h('span', { cls: 'serif', style: 'font-size:19px', text: o.id }), h('span', { cls: 'mono', style: 'color:' + (o.type === 'Save a Sale' ? '#F2B48A' : '#BFD3F7'), text: o.type }), o.session ? h('span', { cls: 'tag gold', text: 'New' }) : null, h('span', { cls: 'small muted', text: o.name + ' · ' + o.col + ' / ' + o.size + ' · ' + o.qty + ' units' })]),
            h('span', { cls: 'small gold', text: inr(o.net) })
          ]),
          h('div', { cls: 'row between xs', style: 'color:#D6CDBE' }, [h('span', { text: from.name + (from.city ? ', ' + from.city : '') }), h('span', { text: to.name + (to.city ? ', ' + to.city : '') })]),
          h('div', { cls: 'jtrack', 'aria-hidden': 'true' }, [h('div', { cls: 'base' }), h('div', { cls: 'fill', style: 'width:' + pct + '%' }), h('div', { cls: 'truck', style: 'left:' + pct + '%' }, icon('truck', 14, '#14110D', 2.2))]),
          h('div', { cls: 'row between mono' }, [h('span', { text: o.status }), h('span', { text: (o.status === 'Completed' ? 'Delivered ' : 'ETA ') + fmtDate(o.status === 'Completed' ? o.completed : o.expected) })])
        ])
      ]));
    });
    if (list.length > 40) left.appendChild(h('span', { cls: 'xs muted', text: 'Showing the 40 most recent of ' + num(list.length) + '.' }));
    body.appendChild(left);
    if (sel) body.appendChild(orderDetail(sel));
    w.appendChild(body);
    sec.appendChild(w);
    page.appendChild(sec);
    return page;
  }
  function orderDetail(o) {
    var from = M.stores[o.from] || { name: o.from, city: '' }, to = M.stores[o.to] || { name: o.to, city: '' };
    var reached = STAGES.indexOf(o.status);
    var c = o.created || SNAPSHOT;
    var stamps = [c, c, addDays(c, 1), addDays(c, 1), o.completed || o.expected];
    var labelsWhen = ['Raised', 'Approved', 'Packed and handed to carrier', 'On the road', o.status === 'Completed' ? 'Received at destination' : 'Expected at destination'];
    return h('aside', { cls: 'card', style: 'flex:1 1 340px;min-width:0;padding:24px;display:flex;flex-direction:column;gap:18px', 'aria-labelledby': 'od-h' }, [
      h('div', { style: 'height:210px;border-radius:16px;overflow:hidden' }, productArt(o.kind, o.tint, o.name + ' in ' + o.col)),
      h('div', { cls: 'col', style: 'gap:4px' }, [h('span', { cls: 'mono', text: o.sku }), h('h2', { id: 'od-h', cls: 'h2', style: 'font-size:26px', text: o.id + ' · ' + o.name }), h('span', { cls: 'small', style: 'color:#D6CDBE', text: from.name + ', ' + from.city + ' → ' + to.name + ', ' + to.city })]),
      h('div', { cls: 'row', style: 'gap:10px' }, [
        h('div', { cls: 'stat' }, [icon('box', 18), h('span', { cls: 'xs muted', text: 'Units' }), h('span', { cls: 'v', text: o.qty })]),
        h('div', { cls: 'stat' }, [icon('truck', 18), h('span', { cls: 'xs muted', text: 'Freight' }), h('span', { cls: 'v', text: inr(o.cost) })]),
        h('div', { cls: 'stat', style: 'background:#1F1810;border-color:#4A3E2C' }, [icon('gem', 18), h('span', { cls: 'xs muted', text: 'Net value' }), h('span', { cls: 'v gold', text: inr(o.net) })])
      ]),
      h('ol', { cls: 'timeline', 'aria-label': 'Journey' }, STAGES.map(function (sname, i) {
        var done = i <= reached;
        return h('li', null, [
          h('div', { cls: 'rail2' }, [h('span', { cls: 'tdot' + (done ? ' done' : '') }), i < STAGES.length - 1 ? h('span', { cls: 'tline' + (i < reached ? ' done' : '') }) : null]),
          h('div', { cls: 'col', style: 'gap:2px;padding-bottom:14px' }, [h('span', { style: 'font-size:14px;color:' + (done ? '#F3EDE2' : '#B3A895'), text: sname }), h('span', { cls: 'xs muted', text: done || i === STAGES.length - 1 ? labelsWhen[i] + ' · ' + fmtDate(stamps[i]) : 'Not yet' })])
        ]);
      })),
      o.note ? h('p', { cls: 'small', style: 'margin:0;color:#D6CDBE', text: '“' + o.note + '”' }) : null,
      reached < STAGES.length - 1 ? h('button', { cls: 'btn outline-gold', onclick: function () { state.overrides[o.id] = STAGES[reached + 1]; state.orderSel = o.id; saveSession(); render(false); }, text: 'Simulate next step → ' + STAGES[reached + 1] }) : null,
      h('p', { cls: 'xs muted', style: 'margin:0;line-height:1.5', text: 'In production, approvals and status updates come from the ERP / warehouse system.' })
    ]);
  }

  // ------------------------------------------------------------------ NETWORK
  function viewNetwork() {
    var cities = {};
    M.storeList.forEach(function (st) {
      var c = cities[st.city] = cities[st.city] || { name: st.city, stores: 0, mx: 0, my: 0, val: 0, av: 0, v: 0, riskVal: 0, idleVal: 0, rows: 0, riskRows: 0 };
      c.stores++; c.mx += st.mx; c.my += st.my;
    });
    M.rows.forEach(function (x) {
      var c = cities[x.store.city];
      c.val += x.av * x.mrp; c.av += x.av; c.v += x.v; c.rows++;
      if (x.v >= P.riskMinVelocity && x.cover <= P.riskCoverDays) { c.riskRows++; c.riskVal += Math.max(0, x.d14 - x.av) * x.mrp; }
      if (x.av >= P.idleMinUnits && x.cover >= P.idleCoverDays && x.age >= P.idleAgeDays) c.idleVal += x.av * x.mrp;
    });
    var list = Object.keys(cities).map(function (k) {
      var c = cities[k]; c.mx /= c.stores; c.my /= c.stores; c.cover = c.v ? c.av / c.v : 0;
      c.idleShare = c.val ? c.idleVal / c.val : 0; c.riskShare = c.rows ? c.riskRows / c.rows : 0;
      return c;
    });
    // classify relative to the network: top third by stockout pressure = short; top third by idle share = excess
    var rs = list.map(function (c) { return c.riskShare; }).sort(function (a, b) { return a - b; });
    var is = list.map(function (c) { return c.idleShare; }).sort(function (a, b) { return a - b; });
    var rCut = rs[Math.floor(rs.length * 0.66)], iCut = is[Math.floor(is.length * 0.66)];
    list.forEach(function (c) {
      var rz = c.riskShare / Math.max(1e-6, rCut), iz = c.idleShare / Math.max(1e-6, iCut);
      c.status = rz >= 1 && rz >= iz ? 'short' : iz >= 1 ? 'excess' : 'bal';
    });
    var COL = { short: '#E8925A', excess: '#A9C4F5', bal: '#D8BC86' }, LAB = { short: 'Short of demand', excess: 'Stock resting', bal: 'Balanced' };
    var selName = state.city && cities[state.city] ? state.city : (M.stores[state.store] ? M.stores[state.store].city : list[0].name);
    var sc = cities[selName];
    var maxVal = list.reduce(function (m, c) { return Math.max(m, c.val); }, 1);
    var pairs = {};
    allOrders().forEach(function (o) {
      if (o.status === 'Completed' || o.status === 'Pending approval') return;
      var a = M.stores[o.from], b = M.stores[o.to];
      if (!a || !b || a.city === b.city) return;
      var k = a.city + '|' + b.city; pairs[k] = (pairs[k] || 0) + o.qty;
    });
    var flowD = Object.keys(pairs).sort(function (a, b) { return pairs[b] - pairs[a]; }).slice(0, 8).map(function (k) {
      var p = k.split('|'), a = cities[p[0]], b = cities[p[1]];
      var mx = (a.mx + b.mx) / 2 + (b.my - a.my) * 0.25, my = (a.my + b.my) / 2 - (b.mx - a.mx) * 0.25;
      return 'M' + a.mx.toFixed(2) + ' ' + a.my.toFixed(2) + 'Q' + mx.toFixed(2) + ' ' + my.toFixed(2) + ' ' + b.mx.toFixed(2) + ' ' + b.my.toFixed(2);
    }).join(' ');
    var since = addDays(SNAPSHOT, -90), rec = 0, units = 0;
    var byMonth = {};
    allOrders().forEach(function (o) {
      if (o.status !== 'Completed' || !o.completed) return;
      if (o.completed >= since) { rec += o.net; units += o.qty; }
      var k = o.completed.getFullYear() * 12 + o.completed.getMonth();
      byMonth[k] = (byMonth[k] || 0) + o.net;
    });
    var annualUnits = 0, ohUnits = 0;
    M.rows.forEach(function (x) { annualUnits += x.s28 * 13; ohUnits += x.oh; });
    var turnover = ohUnits ? annualUnits / ohUnits : 0;

    var page = h('main', { 'aria-label': 'Network' });
    var sec = h('section', { cls: 'section', style: 'padding-bottom:64px;background:radial-gradient(800px 600px at 30% 45%,#211A11,rgba(14,12,9,0) 70%)', 'aria-labelledby': 'nw-h' });
    var w = h('div', { cls: 'wrap col', style: 'gap:26px' });
    w.appendChild(h('div', { cls: 'row between end', style: 'gap:18px' }, [
      h('div', { cls: 'col', style: 'gap:10px' }, [
        h('span', { cls: 'eyebrow', text: 'Network · ' + M.storeList.length + ' stores · ' + list.length + ' cities' }),
        h('h1', { id: 'nw-h', cls: 'h1', style: 'font-size:clamp(32px,4vw,48px)', text: 'One India, one wardrobe' }),
        h('p', { cls: 'lede', style: 'font-size:16px', text: 'Warm markers are short of what sells; cool markers hold stock that’s resting. Gold lines are transfers on the road now.' })
      ]),
      h('div', { cls: 'row', style: 'gap:28px' }, [
        h('div', { cls: 'col', style: 'gap:2px' }, [h('span', { cls: 'mono', text: 'Value recovered · 90d' }), h('span', { cls: 'serif gold', style: 'font-size:30px', text: inrShort(rec) })]),
        h('div', { cls: 'col', style: 'gap:2px' }, [h('span', { cls: 'mono', text: 'Units moved · 90d' }), h('span', { cls: 'serif', style: 'font-size:30px', text: num(units) })]),
        h('div', { cls: 'col', style: 'gap:2px' }, [h('span', { cls: 'mono', text: 'Stock turnover · annualised' }), h('span', { cls: 'serif', style: 'font-size:30px', text: turnover.toFixed(1) + '×' })])
      ])
    ]));
    var body = h('div', { cls: 'row', style: 'gap:28px;align-items:flex-start' });
    var mapCol = h('div', { style: 'flex:1.2 1 520px;min-width:0;display:flex;flex-direction:column;gap:14px' });
    var map = h('div', { cls: 'map' }, [h('img', { src: 'img/india-map.svg', alt: 'Map of India with all states and union territories' })]);
    if (flowD) map.appendChild(s('svg', { cls: 'flows', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true', style: 'overflow:visible' }, s('path', { d: flowD, fill: 'none', stroke: '#D8BC86', 'stroke-width': 1.4, 'stroke-dasharray': '3 5', 'vector-effect': 'non-scaling-stroke', opacity: 0.85 })));
    var leftLabel = { 'Mumbai': 1, 'Chandigarh': 1, 'Jaipur': 1, 'Ahmedabad': 1, 'Bengaluru': 1 };
    list.forEach(function (c) {
      var size = Math.round(12 + Math.sqrt(c.val / maxVal) * 26);
      var on = c.name === selName;
      map.appendChild(h('button', { cls: 'city' + (on ? ' on' : ''), style: 'left:' + c.mx + '%;top:' + c.my + '%', 'aria-label': c.name + ': ' + c.stores + ' stores, ' + LAB[c.status], 'aria-pressed': on ? 'true' : 'false', onclick: function () { state.city = c.name; render(false); } }, [
        h('span', { cls: 'bub', style: 'width:' + size + 'px;height:' + size + 'px;background:' + COL[c.status] + ';opacity:' + (on ? 1 : 0.85) + (on ? ';box-shadow:0 0 0 3px #0E0C09,0 0 0 5px ' + COL[c.status] : '') }),
        h('span', { cls: 'lbl', style: leftLabel[c.name] ? 'right:calc(50% + ' + (size / 2 + 6) + 'px)' : 'left:calc(50% + ' + (size / 2 + 6) + 'px)', text: c.name })
      ]));
    });
    mapCol.appendChild(map);
    mapCol.appendChild(h('div', { cls: 'legend' }, [
      h('span', null, [h('i', { cls: 'sw', style: 'background:#E8925A' }), 'Short of demand']),
      h('span', null, [h('i', { cls: 'sw', style: 'background:#A9C4F5' }), 'Stock resting']),
      h('span', null, [h('i', { cls: 'sw', style: 'background:#D8BC86' }), 'Balanced']),
      h('span', null, [s('svg', { width: 26, height: 8, viewBox: '0 0 26 8', 'aria-hidden': 'true' }, s('line', { x1: 0, y1: 4, x2: 26, y2: 4, stroke: '#D8BC86', 'stroke-width': 1.5, 'stroke-dasharray': '3 4' })), 'Transfers on the road']),
      h('span', null, ['Bubble size = stock value (approximate)'])
    ]));
    mapCol.appendChild(h('p', { cls: 'xs muted', style: 'margin:0;text-align:center', text: 'Boundaries as per Survey of India, including Jammu & Kashmir, Ladakh, the North-East, Andaman & Nicobar Islands and Lakshadweep.' }));
    body.appendChild(mapCol);

    var side = h('div', { style: 'flex:1 1 380px;min-width:0;display:flex;flex-direction:column;gap:18px' });
    var cityStores = M.storeList.filter(function (st) { return st.city === selName; }).map(function (st) { return { st: st, hl: M.health[st.id] }; }).sort(function (a, b) { return b.hl.score - a.hl.score; });
    var cityRisks = M.risks.filter(function (x) { return x.store.city === selName; }).length;
    var cityIdles = M.idles.filter(function (x) { return x.store.city === selName; }).length;
    side.appendChild(h('div', { cls: 'card fadein', style: 'padding:24px;border-color:#4A3E2C;display:flex;flex-direction:column;gap:14px' }, [
      h('div', { cls: 'row between', style: 'align-items:flex-start;gap:10px' }, [
        h('div', { cls: 'col', style: 'gap:4px' }, [h('span', { cls: 'mono', text: 'Selected city' }), h('span', { cls: 'serif', style: 'font-size:30px', text: selName })]),
        h('span', { cls: 'tag', style: 'border:1px solid ' + COL[sc.status] + ';color:' + COL[sc.status], text: LAB[sc.status] })
      ]),
      h('div', { cls: 'row', style: 'gap:10px' }, [
        h('div', { cls: 'stat' }, [h('span', { cls: 'xs muted', text: 'Stores' }), h('span', { cls: 'v', text: sc.stores })]),
        h('div', { cls: 'stat' }, [h('span', { cls: 'xs muted', text: 'Stock value' }), h('span', { cls: 'v', text: inrShort(sc.val) })]),
        h('div', { cls: 'stat' }, [h('span', { cls: 'xs muted', text: 'Cover' }), h('span', { cls: 'v', text: Math.round(sc.cover) + 'd' })])
      ]),
      h('span', { cls: 'small', style: 'color:#D6CDBE;line-height:1.5', text: cityRisks + ' ' + plural(cityRisks, 'article') + ' to save and ' + cityIdles + ' to unlock across ' + selName + '. ' + inrShort(sc.idleVal) + ' of stock is resting here.' }),
      h('div', { cls: 'col', style: 'gap:6px' }, cityStores.slice(0, 6).map(function (o) {
        return h('button', { cls: 'row between center', style: 'background:none;border:0;border-bottom:1px solid #2E271D;padding:8px 0;color:#F3EDE2;text-align:left;min-height:40px', onclick: function () { state.store = o.st.id; go('home'); } }, [h('span', { cls: 'small', text: o.st.name }), h('span', { cls: 'small' }, ['Health ', h('span', { cls: 'serif gold', style: 'font-size:16px', text: o.hl.score })])]);
      })),
      h('div', { cls: 'row', style: 'gap:10px' }, [
        h('button', { cls: 'btn', style: 'flex:1', onclick: function () { state.fSave = { region: '', state: '', city: selName, store: '', cat: '', article: '', col: '', size: '' }; state.search = ''; go('save'); }, text: 'Articles to save' }),
        h('button', { cls: 'btn', style: 'flex:1', onclick: function () { state.fIdle = { store: '', region: '', cat: '', age: '' }; state.search = selName; go('idle'); }, text: 'Stock to unlock' })
      ])
    ]));
    var conc = [];
    Object.keys(M.bySku).forEach(function (k) {
      var rows = M.bySku[k], tot = rows.reduce(function (a, r) { return a + r.av; }, 0);
      if (tot < 20) return;
      rows.forEach(function (r) { if (r.av / tot >= 0.2 && r.cover >= P.idleCoverDays) conc.push({ r: r, pct: r.av / tot, val: r.av * r.mrp }); });
    });
    conc.sort(function (a, b) { return b.val - a.val; });
    side.appendChild(h('div', { cls: 'card pad col', style: 'gap:12px' }, [
      h('span', { cls: 'eyebrow', text: 'Where stock is piling up' }),
      conc.slice(0, 4).map(function (c) {
        return h('div', { style: 'display:flex;align-items:center;gap:12px' }, [
          h('div', { style: 'width:44px;height:50px;border-radius:10px;overflow:hidden;flex:none' }, productArt(c.r.kind, c.r.tint, c.r.name, true)),
          h('div', { style: 'flex:1;min-width:0;display:flex;flex-direction:column;gap:6px' }, [
            h('div', { cls: 'row between small', style: 'gap:8px' }, [h('span', null, [c.r.name + ' ' + c.r.col + ' / ' + c.r.size + ' · ', h('span', { cls: 'muted', text: c.r.store.name })]), h('span', { cls: 'serif', style: 'font-size:16px', text: Math.round(c.pct * 100) + '%' })]),
            h('div', { cls: 'track', style: 'height:5px' }, h('i', { style: 'width:' + Math.round(c.pct * 100) + '%;background:#A9C4F5' }))
          ])
        ]);
      }),
      h('span', { cls: 'xs muted', text: 'Share of the network’s stock of that SKU held in one store with 90+ days cover.' })
    ]));
    var keys = Object.keys(byMonth).map(Number).sort(function (a, b) { return a - b; }).slice(-6);
    var mxv = keys.reduce(function (m, k) { return Math.max(m, byMonth[k]); }, 1);
    side.appendChild(h('div', { cls: 'card pad col', style: 'gap:14px' }, [
      h('span', { cls: 'eyebrow', text: 'Value recovered by month · completed transfers' }),
      h('div', { cls: 'vbars', role: 'img', 'aria-label': 'Net value recovered per month' }, keys.map(function (k) {
        var partial = (k % 12) === SNAPSHOT.getMonth() && Math.floor(k / 12) === SNAPSHOT.getFullYear();
        return h('div', { cls: 'b' }, [h('span', { cls: 'xs', style: 'color:#D6CDBE', text: (byMonth[k] / 1e5).toFixed(1) + ' L' }), h('i', { style: 'height:' + Math.round(byMonth[k] / mxv * 100) + 'px;background:' + (partial ? '#6B5A3E' : '#D8BC86') }), h('span', { cls: 'mono', text: MONTHS[k % 12] })]);
      })),
      h('span', { cls: 'xs muted', text: 'Net value = margin protected or unlocked minus freight. ' + MONTHS[SNAPSHOT.getMonth()] + ' is month to date.' })
    ]));
    body.appendChild(side);
    w.appendChild(body);
    sec.appendChild(w);
    page.appendChild(sec);
    return page;
  }

  // ------------------------------------------------------------------ render
  var loadedAt = '';
  function render(toTop, keepFocus) {
    var y = root.scrollTop;
    var active = keepFocus ? document.activeElement : null;
    var caret = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    var hadSearch = active && active.type === 'search';
    root.textContent = '';
    var v;
    try {
      root.appendChild(topbar());
      v = state.view === 'save' ? viewSave() : state.view === 'idle' ? viewIdle() : state.view === 'review' ? viewReview() : state.view === 'orders' ? viewOrders() : state.view === 'network' ? viewNetwork() : viewHome();
    } catch (e) { renderError('Could not draw this view: ' + (e && e.message ? e.message : e)); return; }
    root.appendChild(v);
    root.appendChild(footer());
    root.scrollTop = toTop ? 0 : y;
    if (hadSearch) {
      var inp = root.querySelector('input[type="search"]');
      if (inp) { inp.focus(); if (caret !== null) { try { inp.setSelectionRange(caret, caret); } catch (e) { /* ignore */ } } }
    }
  }
  function renderLoading(msg) {
    root.textContent = '';
    root.appendChild(h('div', { cls: 'loading' }, [
      h('div', { cls: 'mark' }, brandMark(84)),
      h('div', { cls: 'brand-word', style: 'align-items:center' }, [h('b', { style: 'font-size:32px', text: 'AUREL' }), h('small', { text: 'STOCKSENSE' })]),
      h('span', { cls: 'mono', text: msg })
    ]));
  }
  function renderError(msg) {
    root.textContent = '';
    var p = document.createElement('p');
    p.className = 'error';
    p.textContent = 'StockSense could not start: ' + msg;
    root.appendChild(p);
  }

  // ------------------------------------------------------------------ data sources: Tableau or hosted CSV
  // 1) Inside Tableau Cloud/Server as a data app: query the workbook's datasources live (queryAsync).
  // 2) Anywhere else (Tableau Public dashboard extension, Desktop, or a plain browser): load the
  //    synthetic snapshot published next to this page in ./data/ (same origin, no external calls).
  var dataMode = 'csv';
  var CSV = { stores: 'data/stores.csv', lanes: 'data/lanes.csv', inv: 'data/inventory.csv', tr: 'data/transfer-history.csv', wk: 'data/weekly-sales.csv' };
  function parseCSV(text) {
    var rows = [], row = [], field = '', q = false, i = 0, c;
    text = text.replace(/^\uFEFF/, '');
    for (; i < text.length; i++) {
      c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    var head = rows.shift() || [];
    return rows.map(function (r) { var o = {}; head.forEach(function (k, n) { o[k] = r[n]; }); return o; });
  }
  function fetchCSV(url) {
    return fetch(url, { cache: 'force-cache' }).then(function (r) {
      if (!r.ok) throw new Error('Could not load ' + url + ' (HTTP ' + r.status + ')');
      return r.text();
    }).then(parseCSV);
  }
  function loadFromCSV() {
    dataMode = 'csv';
    renderLoading('Loading the network snapshot…');
    return Promise.all([fetchCSV(CSV.stores), fetchCSV(CSV.lanes), fetchCSV(CSV.inv), fetchCSV(CSV.tr), fetchCSV(CSV.wk)]);
  }
  function loadFromTableau() {
    return getDataSources().then(function (list) {
      var ds = {
        inv: byCaption(list, CAPTION.inv), stores: byCaption(list, CAPTION.stores), lanes: byCaption(list, CAPTION.lanes),
        tr: byCaption(list, CAPTION.tr), wk: byCaption(list, CAPTION.wk)
      };
      if (typeof ds.inv.queryAsync !== 'function') throw new Error('queryAsync not available in this host');
      renderLoading('Querying 5 live sources…');
      return Promise.all([
        query(ds.stores, ['Store ID', 'Store Name', 'City', 'State', 'Region', 'Store Format'], ['Map X', 'Map Y']),
        query(ds.lanes, ['From City', 'To City', 'Mode'], ['Distance Km', 'Transit Days', 'Base Cost', 'Cost Per Unit']),
        query(ds.inv, ['Store ID', 'SKU', 'Article ID', 'Article Name', 'Category', 'Colour', 'Size', 'Image Kind', 'Colour Hex'], ['MRP', 'Unit Margin', 'On Hand', 'Reserved', 'Units Sold 7D', 'Units Sold 28D', 'Stock Age Days']),
        query(ds.tr, ['Order ID', 'Order Type', 'SKU', 'Article Name', 'Colour', 'Size', 'Image Kind', 'Colour Hex', 'From Store ID', 'To Store ID', 'Created Date', 'Expected Date', 'Completed Date', 'Status'], ['Quantity', 'Freight Cost', 'Net Value']),
        query(ds.wk, ['Store ID', 'Category', 'Week Start'], ['Units'])
      ]).then(function (res) {
        if (!res[2].length) throw new Error('Inventory Snapshot returned no rows');
        dataMode = 'tableau';
        return res;
      });
    });
  }
  function initTableau() {
    var framed = false;
    try { framed = window.self !== window.top; } catch (e) { framed = true; }
    if (!framed || !window.tableau || !tableau.extensions || typeof tableau.extensions.initializeAsync !== 'function') return Promise.resolve(false);
    var timeout = new Promise(function (resolve) { setTimeout(function () { resolve(false); }, 6000); });
    var init = tableau.extensions.initializeAsync().then(function () { return true; }, function () { return false; });
    return Promise.race([init, timeout]);
  }

  function boot() {
    if (!root) return;
    renderLoading('Reading the network…');
    initTableau().then(function (inTableau) {
      if (!inTableau) return loadFromCSV();
      // Tableau host: prefer live datasources, fall back to the hosted snapshot (e.g. Tableau Public).
      return loadFromTableau().catch(function () { return loadFromCSV(); });
    }).then(function (res) {
      renderLoading('Finding imbalances across ' + res[0].length + ' stores…');
      buildModel({ stores: res[0], lanes: res[1], inv: res[2], tr: res[3], wk: res[4] });
      var now = new Date();
      loadedAt = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
      loadSession();
      var def = M.storeList.filter(function (st) { return st.name === DEFAULT_STORE_NAME; })[0] || M.storeList[0];
      state.store = def.id;
      render(true);
    }).catch(function (err) {
      renderError((err && (err.message || err.errorCode)) || String(err));
    });
  }

  boot();
})();
