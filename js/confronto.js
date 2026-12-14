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

  /** Secondi in una zona di potenza (id = 'Z2') o in tutte le zone Z1..Zn (id = null). */
  function zoneSecs(zones, id) {
    if (!Array.isArray(zones) || !zones.length) return null;
    let t = 0;
    zones.forEach((z) => {
      if (!z || !/^Z\d+$/.test(z.id)) return;
      if (id === null || z.id === id) t += z.secs || 0;
    });
    return t;
  }

  /** Watt della Z2 per quell'uscita, dalla FTP e dai limiti delle zone in uso quel giorno. */
  function z2Range(a) {
    const ftp = a.icu_ftp;
    if (!ftp) return null;
    const pz = Array.isArray(a.icu_power_zones) && a.icu_power_zones.length > 1 ? a.icu_power_zones : [55, 75];
    return [Math.round((ftp * (pz[0] + 1)) / 100), Math.round((ftp * pz[1]) / 100)];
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
    const rides = [];

    (activities || []).forEach((a) => {
      if (!a.start_date_local || a._note || !isBike(a)) return;
      const i = daysBetween(range.start, parseDay(a.start_date_local));
      if (i < 0 || i >= nDays) return;
      const secs = a.moving_time ?? a.elapsed_time ?? 0;
      const tss = a.icu_training_load || 0;
      rides.push({
        day: i,
        date: String(a.start_date_local).slice(0, 16),
        name: a.name || '',
        indoor: (a.type || '') === 'VirtualRide' || Boolean(a.trainer),
        secs,
        km: (a.distance ?? a.icu_distance ?? 0) / 1000,
        tss,
        watts: a.icu_average_watts ?? a.average_watts ?? null,
        np: a.icu_weighted_avg_watts ?? null,
        hr: a.average_heartrate ?? null,
        ef: secs >= EF_MIN_SECS && a.icu_efficiency_factor ? a.icu_efficiency_factor : null,
        efAll: a.icu_efficiency_factor || null,
        dec: secs >= DEC_MIN_SECS && a.decoupling != null ? a.decoupling : null,
        decAll: a.decoupling ?? null,
        if: a.icu_intensity != null ? a.icu_intensity / (a.icu_intensity > 3 ? 100 : 1) : null,
        cad: a.average_cadence || null,
        ftp: a.icu_ftp || null,
        // tempo in Z2: intervals.icu lo calcola con le zone e la FTP valide il giorno dell'uscita
        z2: zoneSecs(a.icu_zone_times, 'Z2'),
        zTot: zoneSecs(a.icu_zone_times, null),
        z2hr: Array.isArray(a.icu_hr_zone_times) && a.icu_hr_zone_times.length > 1 ? a.icu_hr_zone_times[1] || 0 : null,
        z2Range: z2Range(a),
      });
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
    rides.sort((a, b) => (a.date < b.date ? -1 : 1));

    return {
      v: 3,
      name: seasonName(range),
      start: Api.isoDate(range.start),
      end: Api.isoDate(range.end),
      nDays,
      hoursW, tssW, ctl, ef, dec, rides,
      zonesPower: pz,
      zonesHr: hzObj,
      sum: Object.assign(aggregate(rides, ctl, 0, nDays - 1), {
        hoursWeek: tot.secs / 3600 / weeks,
        tssWeek: tot.tss / weeks,
        ctlStart: ctlStart ?? null,
        efCount: efList.length,
        decCount: decList.length,
        ef: avg(efList),
        dec: avg(decList),
      }),
    };
  }

  /** Valori di riepilogo delle uscite tra il giorno d0 e d1 (compresi). */
  function aggregate(allRides, ctl, d0, d1) {
    const rides = allRides.filter((r) => r.day >= d0 && r.day <= d1);
    const sum = (f) => rides.reduce((s, r) => s + (f(r) || 0), 0);
    // media pesata sulla durata, solo sulle uscite che hanno il dato
    const wAvg = (k) => {
      let t = 0, v = 0;
      rides.forEach((r) => { if (r[k]) { t += r.secs; v += r[k] * r.secs; } });
      return t ? v / t : null;
    };
    const avg = (k) => {
      const l = rides.map((r) => r[k]).filter((x) => x != null);
      return l.length ? l.reduce((s, x) => s + x, 0) / l.length : null;
    };
    let ctlEnd = null;
    for (let i = Math.min(d1, ctl.length - 1); i >= d0; i--) { if (ctl[i] != null) { ctlEnd = ctl[i]; break; } }
    const secs = sum((r) => r.secs);
    const withZ = rides.filter((r) => r.z2 != null);
    const z2 = withZ.reduce((s2, r) => s2 + r.z2, 0);
    const zTot = withZ.reduce((s2, r) => s2 + r.zTot, 0);
    const withHr = rides.filter((r) => r.z2hr != null);
    const last = (k) => { for (let i = rides.length - 1; i >= 0; i--) if (rides[i][k]) return rides[i][k]; return null; };
    const wPct = (() => {
      let t = 0, v = 0;
      rides.forEach((r) => { if (r.watts && r.ftp) { t += r.secs; v += (r.watts / r.ftp) * r.secs; } });
      return t ? (v / t) * 100 : null;
    })();
    const ifAvg = wAvg('if');
    return {
      z2Hours: withZ.length ? z2 / 3600 : null,
      z2Pct: zTot ? (z2 / zTot) * 100 : null,
      z2HrHours: withHr.length ? withHr.reduce((s2, r) => s2 + r.z2hr, 0) / 3600 : null,
      cad: wAvg('cad'),
      ftp: last('ftp'),
      z2Range: last('z2Range'),
      wattsPct: wPct,
      npPct: ifAvg != null ? ifAvg * 100 : null,
      rides: rides.length,
      hours: secs / 3600,
      avgRide: rides.length ? secs / 3600 / rides.length : null,
      km: sum((r) => r.km),
      tss: sum((r) => r.tss),
      watts: wAvg('watts'),
      np: wAvg('np'),
      hr: wAvg('hr'),
      if: wAvg('if'),
      ef: avg('ef'),
      dec: avg('dec'),
      ctlEnd,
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
      setStatus(st, 'Scarico le curve di potenza mese per mese…', 'info', true);
      data.curves = await loadCurves(data.prev, data.curr);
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

    // FTP e Z2 reale di ogni anno
    if (c.ftp && p.ftp) {
      const zr = (s2) => (s2.z2Range ? `, Z2 ${s2.z2Range[0]}–${s2.z2Range[1]} W` : '');
      add(c.ftp > p.ftp ? 'ok' : 'info', `FTP ${fmt(c.ftp)} W${zr(c)} contro ${fmt(p.ftp)} W${zr(p)} dell'anno prima. ` +
        'Le ore in Z2 sono calcolate con la Z2 di ciascun anno.');
    }
    if (c.z2Hours != null && p.z2Hours != null) {
      const weeks = C.nDays / 7;
      const d = pctChange(c.z2Hours, p.z2Hours);
      const txt = `${fmt(c.z2Hours / weeks, 1)} h a settimana contro ${fmt(p.z2Hours / weeks, 1)} h` + (d != null ? ` (${d > 0 ? '+' : ''}${fmt(d)}%).` : '.');
      if (d != null && d >= 10) add('ok', 'Più ore in Z2: ' + txt);
      else if (d != null && d <= -10) add('warn', 'Meno ore in Z2: ' + txt);
      else add('info', 'Ore in Z2 simili: ' + txt);
    }

    // Potenza
    if (c.np != null && p.np != null) {
      const d = c.np - p.np;
      const txt = `potenza normalizzata media per uscita ${fmt(c.np)} W contro ${fmt(p.np)} W` +
        (c.watts != null && p.watts != null ? ` (media semplice ${fmt(c.watts)} W contro ${fmt(p.watts)} W).` : '.');
      if (c.npPct != null && p.npPct != null) {
        add('info', `In proporzione alla FTP: NP al ${fmt(c.npPct)}% della FTP contro ${fmt(p.npPct)}% dell'anno prima.`);
      }
      if (d >= 5) add('ok', 'Spingi di più: ' + txt);
      else if (d <= -5) add('info', 'Spingi meno: ' + txt + ' In una fase di base in Z2 può essere normale.');
      else add('info', 'Potenza simile: ' + txt);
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

  // [etichetta, campo, decimali, unità, più alto è meglio? (true/false/null = neutro)]
  const ROWS_MAIN = [
    ['Uscite', 'rides', 0, '', null],
    ['Ore totali', 'hours', 1, '', true],
    ['Ore a settimana', 'hoursWeek', 1, '', true],
    ['Durata media uscita (h)', 'avgRide', 1, '', null],
    ['Km totali', 'km', 0, '', true],
    ['TSS totale', 'tss', 0, '', true],
    ['TSS a settimana', 'tssWeek', 0, '', true],
    ['Ore in Z2 (potenza)', 'z2Hours', 1, '', true],
    ['% del tempo in Z2', 'z2Pct', 0, '%', null],
    ['Ore in Z2 (cardio)', 'z2HrHours', 1, '', true],
    ['FTP', 'ftp', 0, ' W', true],
    ['Potenza media', 'watts', 0, ' W', true],
    ['Potenza media in % FTP', 'wattsPct', 0, '%', null],
    ['Potenza normalizzata', 'np', 0, ' W', true],
    ['NP in % FTP', 'npPct', 0, '%', null],
    ['FC media', 'hr', 0, '', null],
    ['Cadenza media', 'cad', 0, ' rpm', null],
    ['EF medio (uscite ≥ 1h)', 'ef', 2, '', true],
    ['Decoupling (≥ 1h30\')', 'dec', 1, '%', false],
    ['CTL a inizio periodo', 'ctlStart', 0, '', null],
    ['CTL a fine periodo', 'ctlEnd', 0, '', true],
  ];
  const ROWS_BUCKET = [
    ['Uscite', 'rides', 0, '', null],
    ['Ore', 'hours', 1, '', true],
    ['Durata media uscita (h)', 'avgRide', 1, '', null],
    ['Km', 'km', 0, '', true],
    ['TSS', 'tss', 0, '', true],
    ['Ore in Z2 (potenza)', 'z2Hours', 1, '', true],
    ['% del tempo in Z2', 'z2Pct', 0, '%', null],
    ['Ore in Z2 (cardio)', 'z2HrHours', 1, '', true],
    ['FTP', 'ftp', 0, ' W', true],
    ['Potenza media', 'watts', 0, ' W', true],
    ['Potenza media in % FTP', 'wattsPct', 0, '%', null],
    ['Potenza normalizzata', 'np', 0, ' W', true],
    ['NP in % FTP', 'npPct', 0, '%', null],
    ['FC media', 'hr', 0, '', null],
    ['Cadenza media', 'cad', 0, ' rpm', null],
    ['EF medio (uscite ≥ 1h)', 'ef', 2, '', true],
    ['Decoupling (≥ 1h30\')', 'dec', 1, '%', false],
    ['CTL a fine', 'ctlEnd', 0, '', true],
  ];

  function buildTable(t, pSum, cSum, pName, cName, rows) {
    t.innerHTML = '';
    const head = document.createElement('tr');
    ['', pName, cName, 'Diff.'].forEach((h, i) => {
      const th = document.createElement('th');
      th.textContent = h;
      if (i === 1) th.style.color = COL_PREV;
      if (i === 2) th.style.color = COL_CURR;
      head.appendChild(th);
    });
    t.appendChild(head);
    rows.forEach(([label, key, dec, unit, better]) => {
      const a = pSum[key];
      const b = cSum[key];
      if (a == null && b == null) return;   // riga senza dati in tutti e due: non la mostro
      const tr = document.createElement('tr');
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

  function renderTable(P, C) {
    buildTable($('#cmp-table'), P.sum, C.sum, P.name, C.name, ROWS_MAIN);
  }

  /* ---------- dettaglio: mesi, settimane, uscite ---------- */

  const monthFmt = new Intl.DateTimeFormat('it-IT', { month: 'long' });
  const rideDayFmt = new Intl.DateTimeFormat('it-IT', { weekday: 'short', day: 'numeric', month: 'numeric' });
  let detailMode = 'settimane';

  /** Intervalli di giorni [d0, d1] (indici dall'inizio del periodo) per mese o per settimana. */
  function buckets(C, mode) {
    const start = parseDay(C.start);
    const out = [];
    if (mode === 'mesi') {
      let d0 = 0;
      while (d0 < C.nDays) {
        const first = addDays(start, d0);
        const nextMonth = new Date(first.getFullYear(), first.getMonth() + 1, 1);
        const d1 = Math.min(C.nDays - 1, daysBetween(start, nextMonth) - 1);
        const m = monthFmt.format(first);
        const full = first.getDate() === 1 && d1 === daysBetween(start, nextMonth) - 1;
        out.push({ d0, d1, title: m.charAt(0).toUpperCase() + m.slice(1),
          sub: full ? '' : `dal ${first.getDate()} al ${addDays(start, d1).getDate()}` });
        d0 = d1 + 1;
      }
    } else {
      for (let d0 = 0, k = 1; d0 < C.nDays; d0 += 7, k++) {
        const d1 = Math.min(C.nDays - 1, d0 + 6);
        out.push({ d0, d1, title: `Settimana ${k}`,
          sub: `${dayShort.format(addDays(start, d0))} → ${dayShort.format(addDays(start, d1))}` + (d1 - d0 < 6 ? ` (${d1 - d0 + 1} giorni)` : '') });
      }
    }
    return out.reverse(); // la più recente per prima
  }

  /** Una riga di commento per mese/settimana. */
  function bucketNote(p, c) {
    const parts = [];
    if (!c.rides) return p.rides ? 'Nessuna uscita quest\'anno.' : 'Nessuna uscita in tutti e due gli anni.';
    if (!p.rides) return 'Nessuna uscita l\'anno prima in questo periodo.';
    const dh = pctChange(c.hours, p.hours);
    if (dh != null && Math.abs(dh) >= 10) parts.push(`${dh > 0 ? 'più' : 'meno'} ore (${dh > 0 ? '+' : ''}${fmt(dh)}%)`);
    else parts.push('ore simili');
    if (c.z2Hours != null && p.z2Hours != null) {
      const dz = c.z2Hours - p.z2Hours;
      parts.push(Math.abs(dz) >= 0.3 ? `${dz > 0 ? '+' : ''}${fmt(dz, 1)} h in Z2` : 'Z2 simile');
    }
    if (c.np != null && p.np != null) {
      const d = c.np - p.np;
      if (Math.abs(d) >= 5) parts.push(`NP ${d > 0 ? '+' : ''}${fmt(d)} W`);
    } else if (c.watts != null && p.watts != null) {
      const d = c.watts - p.watts;
      if (Math.abs(d) >= 5) parts.push(`potenza media ${d > 0 ? '+' : ''}${fmt(d)} W`);
    }
    const de = pctChange(c.ef, p.ef);
    if (de != null && Math.abs(de) >= 2) parts.push(`efficienza ${de > 0 ? 'migliore' : 'peggiore'} (${de > 0 ? '+' : ''}${fmt(de, 1)}%)`);
    if (c.dec != null && p.dec != null && Math.abs(c.dec - p.dec) >= 1) {
      parts.push(`decoupling ${c.dec < p.dec ? 'più basso' : 'più alto'} (${fmt(c.dec, 1)}% contro ${fmt(p.dec, 1)}%)`);
    }
    const t = parts.join(', ');
    return t.charAt(0).toUpperCase() + t.slice(1) + '.';
  }

  function rideItem(r, season, color) {
    const li = document.createElement('li');
    li.style.borderLeftColor = color;
    const head = document.createElement('div');
    head.className = 'ride-head';
    const d = document.createElement('span');
    d.className = 'ride-date';
    d.textContent = `${season} · ${rideDayFmt.format(parseDay(r.date))}${r.indoor ? ' · indoor' : ''}`;
    const n = document.createElement('span');
    n.className = 'ride-name';
    n.textContent = r.name;
    head.append(d, n);
    const stats = document.createElement('div');
    stats.className = 'ride-stats';
    const items = [
      ['⏱', fmtDur(r.secs)],
      ['↔', r.km ? fmt(r.km, r.km < 100 ? 1 : 0) + ' km' : null],
      ['Pot. media', r.watts ? fmt(r.watts) + ' W' + (r.ftp ? ` (${fmt((r.watts / r.ftp) * 100)}% FTP)` : '') : null],
      ['Pot. normalizzata', r.np ? fmt(r.np) + ' W' + (r.ftp ? ` (${fmt((r.np / r.ftp) * 100)}% FTP)` : '') : null],
      ['Z2', r.z2 != null ? fmtDur(r.z2) + (r.zTot ? ` (${fmt((r.z2 / r.zTot) * 100)}%)` : '') : null],
      ['♥', r.hr ? fmt(r.hr) : null],
      ['⟳', r.cad ? fmt(r.cad) + ' rpm' : null],
      ['FTP', r.ftp ? fmt(r.ftp) : null],
      ['EF', r.efAll ? fmt(r.efAll, 2) : null],
      ['Dec', r.decAll != null && r.secs >= EF_MIN_SECS ? fmt(r.decAll, 1) + '%' : null],
      ['TSS', r.tss ? fmt(r.tss) : null],
    ];
    items.forEach(([k, v]) => {
      if (v == null) return;
      const s = document.createElement('span');
      if (k.startsWith('Pot.')) s.className = 'ride-power';   // una riga ciascuna, ben leggibili
      s.append(k + ' ');
      const b = document.createElement('b');
      b.textContent = v;
      s.appendChild(b);
      stats.appendChild(s);
    });
    li.append(head, stats);
    return li;
  }

  function fmtDur(secs) {
    const h = Math.floor(secs / 3600);
    const m = Math.round((secs % 3600) / 60);
    return h ? `${h}h${String(m).padStart(2, '0')}` : `${m}'`;
  }

  function renderDetail(P, C) {
    document.querySelectorAll('#cmp-seg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === detailMode));
    const box = $('#cmp-detail');
    box.innerHTML = '';
    const showRides = detailMode === 'uscite';
    const list = buckets(C, showRides ? 'settimane' : detailMode);
    $('#cmp-detail-hint').textContent = showRides
      ? 'Tutte le uscite, raggruppate per settimana: prima quelle dell\'anno prima (grigio), poi quelle di quest\'anno (azzurro).'
      : `Tocca ${detailMode === 'mesi' ? 'un mese' : 'una settimana'} per vedere tutti i valori. Il più recente è in alto.`;

    list.forEach((bk, idx) => {
      const p = aggregate(P.rides || [], P.ctl, bk.d0, bk.d1);
      const c = aggregate(C.rides || [], C.ctl, bk.d0, bk.d1);
      const det = document.createElement('details');
      det.className = 'card bucket';
      if (idx === 0) det.open = true;
      const sum = document.createElement('summary');
      const h = document.createElement('div');
      h.className = 'bucket-head';
      const title = document.createElement('b');
      title.textContent = bk.title;
      const sub = document.createElement('span');
      sub.className = 'muted small';
      sub.textContent = bk.sub;
      h.append(title, sub);
      const quick = document.createElement('div');
      quick.className = 'bucket-quick';
      const q = (label, a, b2, dec, unit) => {
        const sp = document.createElement('span');
        sp.innerHTML = '';
        sp.append(label + ' ');
        const x = document.createElement('i'); x.style.color = COL_PREV; x.textContent = fmt(a, dec) + (a != null ? unit : '');
        const y = document.createElement('b'); y.style.color = COL_CURR; y.textContent = fmt(b2, dec) + (b2 != null ? unit : '');
        sp.append(x, ' → ', y);
        quick.appendChild(sp);
      };
      q('Ore', p.hours, c.hours, 1, '');
      q('Z2', p.z2Hours, c.z2Hours, 1, ' h');
      q('Pot. media', p.watts, c.watts, 0, ' W');
      q('NP', p.np, c.np, 0, ' W');
      sum.append(h, quick);
      det.appendChild(sum);

      const note = document.createElement('p');
      note.className = 'hint';
      note.textContent = bucketNote(p, c);
      det.appendChild(note);

      if (showRides) {
        const ul = document.createElement('ul');
        ul.className = 'ride-list';
        const pr = (P.rides || []).filter((r) => r.day >= bk.d0 && r.day <= bk.d1);
        const cr = (C.rides || []).filter((r) => r.day >= bk.d0 && r.day <= bk.d1);
        pr.forEach((r) => ul.appendChild(rideItem(r, P.name, COL_PREV)));
        cr.forEach((r) => ul.appendChild(rideItem(r, C.name, COL_CURR)));
        if (!pr.length && !cr.length) {
          const li = document.createElement('li');
          li.className = 'muted';
          li.textContent = 'Nessuna uscita.';
          ul.appendChild(li);
        }
        det.appendChild(ul);
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'table-wrap';
        const t = document.createElement('table');
        t.className = 'cmp-table';
        buildTable(t, p, c, P.name, C.name, ROWS_BUCKET);
        wrap.appendChild(t);
        det.appendChild(wrap);
      }
      box.appendChild(det);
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
    renderDetail(P, C);
    renderCurves(data);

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
    const z2W = (S) => Array.from({ length: nW }, (_, k) => {
      const v = aggregate(S.rides, S.ctl, k * 7, k * 7 + 6).z2Hours;
      return v == null ? 0 : v;
    });
    Charts.groupedBars($('#cmp-z2'), wLabels, [
      { name: P.name, values: z2W(P), color: COL_PREV },
      { name: C.name, values: z2W(C), color: COL_CURR },
    ], { label: 'Ore in Z2 a settimana', format: (v) => fmt(v, 1) + ' h', emptyText: 'Nessun dato sulle zone di potenza.' });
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

  /* ---------- curva di potenza ---------- */

  // Durate mostrate nel grafico (in secondi) e quelle "chiave" della tabella.
  const CURVE_D = [5, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600, 5400, 7200];
  const KEY_D = [5, 60, 300, 1200, 3600];
  const KEY_NAMES = { 5: '5 secondi', 60: '1 minuto', 300: '5 minuti', 1200: '20 minuti', 3600: '60 minuti' };

  function durLabel(d) {
    if (d < 60) return d + 's';
    if (d < 3600) return d / 60 + "'";
    return d % 3600 ? `${Math.floor(d / 3600)}h${(d % 3600) / 60}` : d / 3600 + 'h';
  }

  /** Estrae durate e watt dalla risposta di intervals.icu (accetta più formati). */
  function parseCurve(res) {
    let item = res;
    if (res && Array.isArray(res.list)) item = res.list[0];
    else if (Array.isArray(res)) item = res[0];
    if (!item) return null;
    const secs = item.secs;
    const vals = item.values || item.watts;
    if (!Array.isArray(secs) || !Array.isArray(vals) || !secs.length) return null;
    return { secs, vals, weight: item.weight || null };
  }

  /** Watt a una durata: se manca il punto esatto prende il primo punto più lungo (stima prudente). */
  function valueAt(c, d) {
    for (let i = 0; i < c.secs.length; i++) {
      if (c.secs[i] >= d) return c.vals[i] || null;
    }
    return null;
  }

  /** Curva per un intervallo di date: migliore tra bici su strada e bici indoor. */
  async function fetchCurve(start, end) {
    const res = await Promise.all(['Ride', 'VirtualRide'].map((t) =>
      Api.getPowerCurve(start, end, t).catch((e) => {
        if ([0, 401, 403, 429].includes(e.status)) throw e;
        return null;
      })));
    const curves = res.map(parseCurve).filter(Boolean);
    if (!curves.length) return null;
    const v = CURVE_D.map((d) => {
      const xs = curves.map((c) => valueAt(c, d)).filter((x) => x != null);
      return xs.length ? Math.max(...xs) : null;
    });
    if (v.every((x) => x == null)) return null;
    return { v, weight: curves.map((c) => c.weight).find(Boolean) || null };
  }

  async function loadCurves(P, C) {
    const months = buckets(C, 'mesi').reverse();   // in ordine di calendario
    const win = (S, d0, d1) => [addDays(parseDay(S.start), d0), addDays(parseDay(S.start), Math.min(d1, S.nDays - 1))];
    const jobs = [{ title: 'Tutto il periodo', sub: '', d0: 0, d1: C.nDays - 1 }, ...months];
    try {
      const out = [];
      for (const m of jobs) {    // una alla volta: poche richieste insieme a intervals.icu
        const [ps, pe] = win(P, m.d0, m.d1);
        const [cs, ce] = win(C, m.d0, m.d1);
        const [prev, curr] = await Promise.all([fetchCurve(ps, pe), fetchCurve(cs, ce)]);
        out.push({ title: m.title, sub: m.sub, prev, curr });
      }
      return { durations: CURVE_D, items: out };
    } catch (e) {
      return { error: e.message };
    }
  }

  function renderCurves(data) {
    const P = data.prev;
    const C = data.curr;
    const cv = data.curves;
    const card = $('#cmp-pc-card');
    card.hidden = !cv;
    if (!cv) return;
    if (cv.error || !cv.items || !cv.items.some((it) => it.prev || it.curr)) {
      $('#cmp-pc-body').hidden = true;
      $('#cmp-pc-msg').hidden = false;
      $('#cmp-pc-msg').textContent = cv.error
        ? 'Non sono riuscito a scaricare le curve di potenza: ' + cv.error
        : 'intervals.icu non ha restituito curve di potenza per questi periodi (servono uscite con il misuratore di potenza).';
      return;
    }
    $('#cmp-pc-body').hidden = false;
    $('#cmp-pc-msg').hidden = true;

    // menu mesi
    const sel = $('#cmp-pc-month');
    const keep = sel.value;
    sel.innerHTML = '';
    cv.items.forEach((it, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = it.title + (it.sub ? ` (${it.sub})` : '');
      sel.appendChild(o);
    });
    sel.value = keep && Number(keep) < cv.items.length ? keep : String(cv.items.length > 1 ? cv.items.length - 1 : 0);
    const it = cv.items[Number(sel.value)];
    const idx = (d) => cv.durations.indexOf(d);

    // grafico della curva
    // dal minuto in su: lo scatto (molti più watt) schiaccerebbe il resto del grafico
    const from = cv.durations.indexOf(60);
    Charts.lines($('#cmp-pc-chart'), cv.durations.slice(from).map(durLabel), [
      { values: it.prev ? it.prev.v.slice(from) : [], color: COL_PREV, dots: true },
      { values: it.curr ? it.curr.v.slice(from) : [], color: COL_CURR, dots: true },
    ], { label: 'Curva di potenza', fit: true, emptyText: 'Nessun dato di potenza in questo mese.' });

    // tabella sulle durate chiave
    const pS = {};
    const cS = {};
    const rows = [];
    KEY_D.forEach((d) => {
      pS['d' + d] = it.prev ? it.prev.v[idx(d)] : null;
      cS['d' + d] = it.curr ? it.curr.v[idx(d)] : null;
      rows.push([KEY_NAMES[d], 'd' + d, 0, ' W', true]);
    });
    const pw = it.prev && it.prev.weight;
    const cw = it.curr && it.curr.weight;
    if (pw && cw) {
      [300, 1200].forEach((d) => {
        pS['k' + d] = pS['d' + d] ? pS['d' + d] / pw : null;
        cS['k' + d] = cS['d' + d] ? cS['d' + d] / cw : null;
        rows.push([KEY_NAMES[d] + ' in W/kg', 'k' + d, 2, '', true]);
      });
    }
    // in % della FTP (la FTP di ciascun anno)
    if (P.sum.ftp && C.sum.ftp) {
      pS.f1200 = pS.d1200 ? (pS.d1200 / P.sum.ftp) * 100 : null;
      cS.f1200 = cS.d1200 ? (cS.d1200 / C.sum.ftp) * 100 : null;
      rows.push(['20 minuti in % FTP', 'f1200', 0, '%', null]);
    }
    buildTable($('#cmp-pc-table'), pS, cS, P.name, C.name, rows);

    // commento
    const box = $('#cmp-pc-summary');
    box.innerHTML = '';
    const ul = document.createElement('ul');
    const groups = [
      [[5, 60], 'Scatto e potenza anaerobica (5 s – 1 min)'],
      [[300], 'Motore massimo, VO2max (5 min)'],
      [[1200, 3600], 'Soglia e resistenza (20 – 60 min)'],
    ];
    groups.forEach(([ds, label]) => {
      const ch = ds.map((d) => pctChange(cS['d' + d], pS['d' + d])).filter((x) => x != null);
      if (!ch.length) return;
      const m = ch.reduce((a, b) => a + b, 0) / ch.length;
      const li = document.createElement('li');
      li.className = m >= 3 ? 'ok' : m <= -3 ? 'warn' : 'info';
      li.textContent = `${label}: ${m >= 3 ? 'migliorato' : m <= -3 ? 'peggiorato' : 'simile'} (${m > 0 ? '+' : ''}${fmt(m, 1)}%).`;
      ul.appendChild(li);
    });
    if (!ul.children.length) {
      const li = document.createElement('li');
      li.className = 'info';
      li.textContent = 'Per questo mese manca la curva di uno dei due anni: il confronto non è possibile.';
      ul.appendChild(li);
    }
    box.appendChild(ul);

    // record mese per mese su una durata
    const months = cv.items.slice(1);
    const dSel = Number($('#cmp-pc-dur').value) || 1200;
    $('#cmp-pc-rec-card').hidden = months.length < 1;
    Charts.groupedBars($('#cmp-pc-rec'), months.map((m) => m.title.slice(0, 3)), [
      { name: P.name, values: months.map((m) => (m.prev ? m.prev.v[idx(dSel)] || 0 : 0)), color: COL_PREV },
      { name: C.name, values: months.map((m) => (m.curr ? m.curr.v[idx(dSel)] || 0 : 0)), color: COL_CURR },
    ], { label: 'Migliore potenza mese per mese', format: (v) => fmt(v) + ' W', emptyText: 'Nessun dato di potenza.' });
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
    ['#cmp-pc-month', '#cmp-pc-dur'].forEach((id) => $(id).addEventListener('change', () => {
      const c = storeGet(CACHE_KEY);
      if (c && c.curves) renderCurves(c);
    }));
    document.querySelectorAll('#cmp-seg button').forEach((b) => b.addEventListener('click', () => {
      detailMode = b.dataset.mode;
      const c = storeGet(CACHE_KEY);
      if (c) renderDetail(c.prev, c.curr);
    }));
    // Ridisegna i grafici solo se cambia la larghezza (sul telefono l'altezza cambia
    // quando si nasconde la barra del browser: ridisegnare chiuderebbe i dettagli aperti).
    let lastW = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === lastW) return;
      lastW = window.innerWidth;
      if (!$('#view-confronto').hidden) { const c = storeGet(CACHE_KEY); if (c && c.curr && c.curr.v === 3) render(c); }
    });
    onChange();
    initialized = true;
  }

  function enter() {
    if (!initialized) init();
    describeRanges();
    $('#cmp-setup').hidden = Api.isConfigured();
    let cached = storeGet(CACHE_KEY);
    if (cached && !(cached.curr && cached.curr.v === 3)) cached = null; // formato vecchio
    if (cached && !loaded) render(cached);
    if (Api.isConfigured() && !loaded) load();
  }

  window.ConfrontoUI = { enter };
})();
