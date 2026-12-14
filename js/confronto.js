/* Confronto tra stagioni: stesso periodo in due anni diversi, con grafici affiancati. */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const CACHE_KEY = 'allenamenti.cache.confronto';
  const PREFS_KEY = 'allenamenti.confronto.prefs';
  const EF_MIN_SECS = 60 * 60;        // EF sulle uscite di almeno 1 ora
  const DEC_MIN_SECS = 90 * 60;       // decoupling sulle uscite di almeno 1h30'
  const COL_PREV = 'var(--muted)';    // stagione precedente: grigio
  const COL_CURR = 'var(--accent)';   // stagione attuale: azzurro

  let initialized = false;
  let loaded = false;

  /* ---------- utilità ---------- */

  function storeGet(key) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch (e) { return null; }
  }
  function storeSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignora */ }
  }

  const nf = (dec) => new Intl.NumberFormat('it-IT', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const fmt = (v, dec = 0) => (v == null || isNaN(v) ? '—' : nf(dec).format(v));
  const dayShort = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'numeric' });
  const dayLong = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });

  function parseDay(s) {
    const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function daysBetween(a, b) { return Math.round((parseDay(Api.isoDate(b)) - parseDay(Api.isoDate(a))) / 86400000); }
  function shiftYears(d, n) {
    const x = new Date(d);
    x.setFullYear(x.getFullYear() - n);
    if (x.getMonth() !== d.getMonth()) x.setDate(0); // 29 febbraio -> 28
    return x;
  }

  function setStatus(node, text, kind = 'info', spinner = false) {
    if (!text) { node.hidden = true; node.textContent = ''; return; }
    node.hidden = false;
    node.className = 'status ' + kind;
    node.innerHTML = '';
    if (spinner) { const s = document.createElement('span'); s.className = 'spinner'; node.appendChild(s); }
    node.appendChild(document.createTextNode(text));
  }

  /* ---------- periodi ---------- */

  function currentRange() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const preset = $('#cmp-preset').value;
    let start = today;
    let end = today;
    if (preset === 'nov') {
      const y = today.getMonth() >= 10 ? today.getFullYear() : today.getFullYear() - 1;
      start = new Date(y, 10, 1);
    } else if (preset === '30') {
      start = addDays(today, -29);
    } else if (preset === '90') {
      start = addDays(today, -89);
    } else if (preset === 'ytd') {
      start = new Date(today.getFullYear(), 0, 1);
    } else {
      const s = $('#cmp-from').value;
      const e = $('#cmp-to').value;
      if (!s || !e) return null;
      start = parseDay(s);
      end = parseDay(e);
      if (end < start) return null;
    }
    const years = Number($('#cmp-years').value) || 1;
    return {
      curr: { start, end },
      prev: { start: shiftYears(start, years), end: shiftYears(end, years) },
    };
  }

  function seasonName(r) {
    const y1 = r.start.getFullYear();
    const y2 = r.end.getFullYear();
    return y1 === y2 ? String(y1) : `${y1}/${String(y2).slice(2)}`;
  }

  function describeRanges() {
    const r = currentRange();
    $('#cmp-ranges').textContent = r
      ? `${dayLong.format(r.curr.start)} → ${dayLong.format(r.curr.end)}  contro  ${dayLong.format(r.prev.start)} → ${dayLong.format(r.prev.end)}`
      : 'Scegli le date del periodo.';
  }

  /* ---------- analisi di un periodo ---------- */

  function isBike(a) {
    const t = a.type || '';
    return t.includes('Ride') && !t.includes('EBike');
  }

  function analyze(activities, wellness, range) {
    const nDays = daysBetween(range.start, range.end) + 1;
    const nWeeks = Math.ceil(nDays / 7);
    const hoursW = new Array(nWeeks).fill(0);
    const tssW = new Array(nWeeks).fill(0);
    const pz = {};
    const hz = [];
    const ef = new Array(nDays).fill(null);
    const dec = new Array(nDays).fill(null);
    const efList = [];
    const decList = [];
    const tot = { rides: 0, secs: 0, km: 0, tss: 0 };

    (activities || []).forEach((a) => {
      if (!a.start_date_local || a._note || !isBike(a)) return;
      const i = daysBetween(range.start, parseDay(a.start_date_local));
      if (i < 0 || i >= nDays) return;
      const secs = a.moving_time ?? a.elapsed_time ?? 0;
      const tss = a.icu_training_load || 0;
      hoursW[Math.floor(i / 7)] += secs / 3600;
      tssW[Math.floor(i / 7)] += tss;
      tot.rides += 1;
      tot.secs += secs;
      tot.km += (a.distance ?? a.icu_distance ?? 0) / 1000;
      tot.tss += tss;

      (Array.isArray(a.icu_zone_times) ? a.icu_zone_times : []).forEach((z) => {
        if (z && /^Z\d+$/.test(z.id)) pz[z.id] = (pz[z.id] || 0) + (z.secs || 0);
      });
      (Array.isArray(a.icu_hr_zone_times) ? a.icu_hr_zone_times : []).forEach((s, k) => {
        hz[k] = (hz[k] || 0) + (s || 0);
      });

      if (secs >= EF_MIN_SECS && a.icu_efficiency_factor) {
        ef[i] = a.icu_efficiency_factor;   // se ci sono due uscite nello stesso giorno resta l'ultima
        efList.push(a.icu_efficiency_factor);
      }
      if (secs >= DEC_MIN_SECS && a.decoupling != null) {
        dec[i] = a.decoupling;
        decList.push(a.decoupling);
      }
    });

    const ctl = new Array(nDays).fill(null);
    (wellness || []).forEach((w) => {
      if (w.ctl == null) return;
      const i = daysBetween(range.start, parseDay(w.id));
      if (i >= 0 && i < nDays) ctl[i] = w.ctl;
    });
    const ctlStart = ctl.find((v) => v != null);
    const ctlEnd = [...ctl].reverse().find((v) => v != null);

    const avg = (l) => (l.length ? l.reduce((s, v) => s + v, 0) / l.length : null);
    const weeks = nDays / 7;
    const hzObj = {};
    hz.forEach((s, k) => { hzObj['Z' + (k + 1)] = s || 0; });

    return {
      name: seasonName(range),
      start: Api.isoDate(range.start),
      end: Api.isoDate(range.end),
      nDays,
      hoursW, tssW, ctl, ef, dec,
      zonesPower: pz,
      zonesHr: hzObj,
      sum: {
        rides: tot.rides,
        hours: tot.secs / 3600,
        hoursWeek: tot.secs / 3600 / weeks,
        km: tot.km,
        tss: tot.tss,
        tssWeek: tot.tss / weeks,
        ctlStart: ctlStart ?? null,
        ctlEnd: ctlEnd ?? null,
        ef: avg(efList),
        efCount: efList.length,
        dec: avg(decList),
        decCount: decList.length,
      },
    };
  }

  /* ---------- caricamento ---------- */

  async function load() {
    const st = $('#cmp-status');
    const r = currentRange();
    if (!r) return setStatus(st, 'Controlla le date: la fine deve venire dopo l\'inizio.', 'err');
    if (!Api.isConfigured()) return setStatus(st, 'Inserisci prima chiave API e Athlete ID nelle Impostazioni.', 'err');
    storeSet(PREFS_KEY, { preset: $('#cmp-preset').value, years: $('#cmp-years').value, from: $('#cmp-from').value, to: $('#cmp-to').value });

    setStatus(st, 'Scarico le uscite delle due stagioni da intervals.icu…', 'info', true);
    $('#cmp-go').disabled = true;
    try {
      const [aC, wC, aP, wP] = await Promise.all([
        Api.getActivities(r.curr.start, r.curr.end),
        Api.getWellness(r.curr.start, r.curr.end).catch(() => []),
        Api.getActivities(r.prev.start, r.prev.end),
        Api.getWellness(r.prev.start, r.prev.end).catch(() => []),
      ]);
      const data = {
        fetchedAt: Date.now(),
        prev: analyze(aP, wP, r.prev),
        curr: analyze(aC, wC, r.curr),
      };
      storeSet(CACHE_KEY, data);
      loaded = true;
      setStatus(st, '');
      render(data);
    } catch (err) {
      setStatus(st, err.message, 'err');
    } finally {
      $('#cmp-go').disabled = false;
    }
  }

  /* ---------- visualizzazione ---------- */

  function pctChange(a, b) {
    if (a == null || b == null || !b) return null;
    return ((a - b) / Math.abs(b)) * 100;
  }

  function summary(P, C) {
    const out = [];
    const p = P.sum;
    const c = C.sum;
    const add = (kind, text) => out.push({ kind, text });

    if (!c.rides && !p.rides) {
      add('warn', 'Nessuna uscita in bici in tutti e due i periodi.');
      return out;
    }
    if (!p.rides) add('info', `Nel ${P.name} non ci sono uscite in bici in questo periodo: il confronto mostra solo la stagione attuale.`);

    // Volume
    const dv = pctChange(c.hoursWeek, p.hoursWeek);
    if (dv != null) {
      const txt = `${fmt(c.hoursWeek, 1)} h a settimana contro ${fmt(p.hoursWeek, 1)} h (${dv > 0 ? '+' : ''}${fmt(dv)}%).`;
      if (dv >= 10) add('ok', 'Ti alleni di più: ' + txt);
      else if (dv <= -10) add('warn', 'Ti alleni meno: ' + txt);
      else add('info', 'Volume simile: ' + txt);
    }

    // Carico
    const dt = pctChange(c.tssWeek, p.tssWeek);
    if (dt != null && dv != null && Math.abs(dt - dv) >= 15) {
      add('info', dt > dv
        ? `Il carico (TSS) cresce più delle ore (${dt > 0 ? '+' : ''}${fmt(dt)}%): le uscite sono in media più intense.`
        : `Il carico (TSS) cresce meno delle ore (${dt > 0 ? '+' : ''}${fmt(dt)}%): le uscite sono in media più tranquille.`);
    }

    // Fitness
    if (c.ctlEnd != null && p.ctlEnd != null) {
      const d = c.ctlEnd - p.ctlEnd;
      const txt = `fitness (CTL) ${fmt(c.ctlEnd)} contro ${fmt(p.ctlEnd)} dell'anno prima alla stessa data.`;
      if (d >= 3) add('ok', `Sei più in forma: ${txt}`);
      else if (d <= -3) add('warn', `Sei meno allenato: ${txt}`);
      else add('info', `Fitness simile: ${txt}`);
    }

    // Efficienza aerobica
    const de = pctChange(c.ef, p.ef);
    if (de != null) {
      const txt = `EF ${fmt(c.ef, 2)} contro ${fmt(p.ef, 2)} (${de > 0 ? '+' : ''}${fmt(de, 1)}%).`;
      if (de >= 2) add('ok', 'Più watt a parità di battiti: la base aerobica è migliorata. ' + txt);
      else if (de <= -2) add('warn', 'Meno watt a parità di battiti rispetto all\'anno prima. ' + txt);
      else add('info', 'Efficienza aerobica stabile. ' + txt);
    }

    // Decoupling
    if (c.dec != null) {
      const prevTxt = p.dec != null ? ` (anno prima ${fmt(p.dec, 1)}%)` : '';
      if (c.dec < 5) add('ok', `Sulle uscite lunghe la FC deriva poco: decoupling ${fmt(c.dec, 1)}%${prevTxt}. Sotto il 5% la base aerobica è solida.`);
      else add('warn', `Sulle uscite lunghe la FC deriva parecchio: decoupling ${fmt(c.dec, 1)}%${prevTxt}. Sopra il 5% conviene insistere con le uscite lunghe in Z2.`);
    }

    // Zone
    const zt = zoneType(P, C);
    const easy = (z) => {
      const tot = Object.values(z).reduce((s, v) => s + v, 0);
      return tot ? ((z.Z1 || 0) + (z.Z2 || 0)) / tot * 100 : null;
    };
    const eC = easy(zt.curr);
    const eP = easy(zt.prev);
    if (eC != null) {
      add(eC >= 75 ? 'ok' : 'info',
        `Tempo facile (Z1+Z2, zone di ${zt.label}): ${fmt(eC)}%` + (eP != null ? ` contro ${fmt(eP)}% dell'anno prima.` : '.'));
    }
    return out;
  }

  function zoneType(P, C) {
    const has = (z) => Object.values(z).some((v) => v > 0);
    const power = has(P.zonesPower) && has(C.zonesPower);
    if (power || (!has(P.zonesHr) && !has(C.zonesHr) && has(C.zonesPower))) {
      return { label: 'potenza', prev: P.zonesPower, curr: C.zonesPower };
    }
    return { label: 'frequenza cardiaca', prev: P.zonesHr, curr: C.zonesHr };
  }

  function renderSummary(P, C) {
    const box = $('#cmp-summary');
    box.innerHTML = '';
    const ul = document.createElement('ul');
    summary(P, C).forEach((s) => {
      const li = document.createElement('li');
      li.className = s.kind;
      li.textContent = s.text;
      ul.appendChild(li);
    });
    box.appendChild(ul);
  }

  function renderTable(P, C) {
    // [etichetta, campo, decimali, più alto è meglio? (true/false/null = neutro)]
    const rows = [
      ['Uscite', 'rides', 0, null],
      ['Ore totali', 'hours', 1, true],
      ['Ore a settimana', 'hoursWeek', 1, true],
      ['Km totali', 'km', 0, true],
      ['TSS totale', 'tss', 0, true],
      ['TSS a settimana', 'tssWeek', 0, true],
      ['CTL a inizio periodo', 'ctlStart', 0, null],
      ['CTL a fine periodo', 'ctlEnd', 0, true],
      ['EF medio (uscite ≥ 1h)', 'ef', 2, true],
      ['Decoupling medio (≥ 1h30\')', 'dec', 1, false],
    ];
    const t = $('#cmp-table');
    t.innerHTML = '';
    const head = document.createElement('tr');
    ['', P.name, C.name, 'Diff.'].forEach((h, i) => {
      const th = document.createElement('th');
      th.textContent = h;
      if (i === 1) th.style.color = COL_PREV;
      if (i === 2) th.style.color = COL_CURR;
      head.appendChild(th);
    });
    t.appendChild(head);
    rows.forEach(([label, key, dec, better]) => {
      const a = P.sum[key];
      const b = C.sum[key];
      const tr = document.createElement('tr');
      const unit = key === 'dec' ? '%' : '';
      [label, fmt(a, dec) + (a != null ? unit : ''), fmt(b, dec) + (b != null ? unit : '')].forEach((v) => {
        const td = document.createElement('td');
        td.textContent = v;
        tr.appendChild(td);
      });
      const td = document.createElement('td');
      if (a != null && b != null) {
        const d = b - a;
        const rounded = Number(d.toFixed(dec));
        td.textContent = (rounded > 0 ? '+' : '') + fmt(d, dec) + unit;
        if (better !== null && rounded !== 0) td.className = (d > 0) === better ? 'up' : 'down';
      } else {
        td.textContent = '—';
      }
      tr.appendChild(td);
      t.appendChild(tr);
    });
  }

  function render(data) {
    const P = data.prev;
    const C = data.curr;
    $('#cmp-content').hidden = false;
    $('#cmp-updated').textContent = `Dati scaricati il ${new Date(data.fetchedAt).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
    document.querySelectorAll('.cmp-legend').forEach((lg) => {
      lg.innerHTML = '';
      [[P, COL_PREV], [C, COL_CURR]].forEach(([s, col]) => {
        const span = document.createElement('span');
        const i = document.createElement('i');
        i.style.background = col;
        span.appendChild(i);
        span.append(`${s.name} (${dayShort.format(parseDay(s.start))} → ${dayShort.format(parseDay(s.end))})`);
        lg.appendChild(span);
      });
    });

    renderSummary(P, C);
    renderTable(P, C);

    // Ore e TSS a settimana
    const nW = Math.max(P.hoursW.length, C.hoursW.length);
    const wLabels = Array.from({ length: nW }, (_, i) => 'S' + (i + 1));
    const partial = C.nDays % 7;
    $('#cmp-week-note').textContent = partial
      ? `S1 = prima settimana del periodo. L'ultima settimana ha solo ${partial} giorn${partial === 1 ? 'o' : 'i'}, quindi è più bassa.`
      : 'S1 = prima settimana del periodo.';
    Charts.groupedBars($('#cmp-hours'), wLabels, [
      { name: P.name, values: P.hoursW, color: COL_PREV },
      { name: C.name, values: C.hoursW, color: COL_CURR },
    ], { label: 'Ore a settimana', format: (v) => fmt(v, 1) + ' h', emptyText: 'Nessuna uscita nei due periodi.' });
    Charts.groupedBars($('#cmp-tss'), wLabels, [
      { name: P.name, values: P.tssW, color: COL_PREV },
      { name: C.name, values: C.tssW, color: COL_CURR },
    ], { label: 'TSS a settimana', format: (v) => fmt(v), emptyText: 'Nessun carico nei due periodi.' });

    // Assi giornalieri: date della stagione attuale
    const nD = Math.max(P.nDays, C.nDays);
    const start = parseDay(C.start);
    const dLabels = Array.from({ length: nD }, (_, i) => dayShort.format(addDays(start, i)));
    const pad = (arr) => arr.concat(new Array(nD - arr.length).fill(null));
    const titles = (s, arr, unit, dec) => pad(arr).map((v, i) =>
      v == null ? null : `${s.name} · ${dayShort.format(addDays(parseDay(s.start), i))}: ${fmt(v, dec)}${unit}`);

    Charts.lines($('#cmp-ctl'), dLabels, [
      { values: pad(P.ctl), color: COL_PREV },
      { values: pad(C.ctl), color: COL_CURR },
    ], { label: 'Fitness', fit: true, emptyText: 'Nessun dato di fitness (CTL) nei due periodi.' });

    // Zone
    const zt = zoneType(P, C);
    $('#cmp-zones-note').textContent = `Zone di ${zt.label}, in percentuale sul tempo totale di ogni stagione.`;
    const pct = (z) => {
      const tot = Object.values(z).reduce((s, v) => s + v, 0) || 1;
      return (k) => ((z[k] || 0) / tot) * 100;
    };
    const zl = [...new Set([...Object.keys(zt.prev), ...Object.keys(zt.curr)])]
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const pp = pct(zt.prev);
    const pc = pct(zt.curr);
    Charts.groupedBars($('#cmp-zones'), zl, [
      { name: P.name, values: zl.map(pp), color: COL_PREV },
      { name: C.name, values: zl.map(pc), color: COL_CURR },
    ], { label: 'Tempo nelle zone', format: (v) => fmt(v) + '%', emptyText: 'Nessun dato sulle zone nei due periodi.' });

    // EF e decoupling: un punto per uscita
    $('#cmp-ef-note').textContent = `Watt normalizzati ÷ FC media, uscite di almeno 1 ora (${P.sum.efCount} nel ${P.name}, ${C.sum.efCount} nel ${C.name}). Più alto = più watt a parità di battiti.`;
    Charts.lines($('#cmp-ef'), dLabels, [
      { values: pad(P.ef), color: COL_PREV, dots: true, noLine: true, titles: titles(P, P.ef, '', 2) },
      { values: pad(C.ef), color: COL_CURR, dots: true, noLine: true, titles: titles(C, C.ef, '', 2) },
    ], { label: 'Efficienza aerobica', fit: true, emptyText: 'Nessuna uscita di almeno 1 ora con potenza e FC.' });

    $('#cmp-dec-note').textContent = `Quanto sale la FC a parità di watt nella seconda metà dell'uscita, uscite di almeno 1h30' (${P.sum.decCount} nel ${P.name}, ${C.sum.decCount} nel ${C.name}). Sotto il 5% = base aerobica solida.`;
    Charts.lines($('#cmp-dec'), dLabels, [
      { values: pad(P.dec), color: COL_PREV, dots: true, noLine: true, titles: titles(P, P.dec, '%', 1) },
      { values: pad(C.dec), color: COL_CURR, dots: true, noLine: true, titles: titles(C, C.dec, '%', 1) },
    ], { label: 'Decoupling', emptyText: 'Nessuna uscita di almeno 1h30\' con potenza e FC.' });
  }

  /* ---------- avvio ---------- */

  function init() {
    const prefs = storeGet(PREFS_KEY);
    if (prefs) {
      if (prefs.preset) $('#cmp-preset').value = prefs.preset;
      if (prefs.years) $('#cmp-years').value = prefs.years;
      if (prefs.from) $('#cmp-from').value = prefs.from;
      if (prefs.to) $('#cmp-to').value = prefs.to;
    }
    const onChange = () => {
      $('#cmp-custom').hidden = $('#cmp-preset').value !== 'custom';
      describeRanges();
    };
    ['#cmp-preset', '#cmp-years', '#cmp-from', '#cmp-to'].forEach((s) => $(s).addEventListener('change', onChange));
    $('#cmp-go').addEventListener('click', load);
    window.addEventListener('resize', () => {
      if (!$('#view-confronto').hidden) { const c = storeGet(CACHE_KEY); if (c) render(c); }
    });
    onChange();
    initialized = true;
  }

  function enter() {
    if (!initialized) init();
    describeRanges();
    $('#cmp-setup').hidden = Api.isConfigured();
    const cached = storeGet(CACHE_KEY);
    if (cached && !loaded) render(cached);
    if (Api.isConfigured() && !loaded) load();
  }

  window.ConfrontoUI = { enter };
})();
