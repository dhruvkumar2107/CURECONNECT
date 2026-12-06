// Medicine Shortage Predictor: analytics over REAL stock history (ailab_stock_events) and real demand events.
//
// Nothing here is simulated. When there is not enough history the response says so and carries the numbers
// still needed. Restock windows are statistical estimates from past outages, never guaranteed dates.

import { DAY, HOUR, bad, notFound, round } from './util.mjs';

export const MIN_EVENTS = 10;
export const MIN_PHARMACIES = 3;
export const MIN_SPAN_DAYS = 7;
export const MIN_OUTAGES_FOR_ESTIMATE = 3;
/** A reported state is trusted for at most this long without a new report. */
export const STALE_CAP_MS = 7 * DAY;

const stateOf = (e) => (e.kind === 'remove' ? null : e.status === 'unavailable' ? 'out' : 'in');

/** Turns one pharmacy+medicine event list into time segments of known state inside [from, to]. */
export function segmentsFor(events, from, to, cap = STALE_CAP_MS) {
  const sorted = [...events].sort((a, b) => (a.at < b.at ? -1 : 1));
  const segs = [];
  sorted.forEach((e, i) => {
    const state = stateOf(e);
    if (!state) return;
    const at = Date.parse(e.at);
    const next = i + 1 < sorted.length ? Date.parse(sorted[i + 1].at) : Infinity;
    const start = Math.max(at, from);
    const end = Math.min(next, at + cap, to);
    if (end > start) segs.push({ start, end, state });
  });
  return segs;
}

export function rateOf(segs, from = -Infinity, to = Infinity) {
  let inMs = 0;
  let outMs = 0;
  for (const s of segs) {
    const ms = Math.min(s.end, to) - Math.max(s.start, from);
    if (ms <= 0) continue;
    if (s.state === 'in') inMs += ms;
    else outMs += ms;
  }
  const total = inMs + outMs;
  return { rate: total ? inMs / total : null, observedMs: total };
}

/** Outage episodes (unavailable → next in-stock report) for one pharmacy+medicine. */
export function outagesFor(events, nowMs) {
  const sorted = [...events].sort((a, b) => (a.at < b.at ? -1 : 1));
  const out = [];
  let open = null;
  for (const e of sorted) {
    const s = stateOf(e);
    const at = Date.parse(e.at);
    if (s === 'out' && !open) open = at;
    else if (s === 'in' && open != null) {
      out.push({ start: open, end: at, completed: true });
      open = null;
    } else if (s === null) open = null; // removal: no longer tracked, not a restock
  }
  if (open != null) out.push({ start: open, end: null, completed: false, ageMs: nowMs - open });
  return out;
}

const quantile = (sorted, q) => {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

export function restockEstimate(completedDurationsMs, open, nowMs) {
  const n = completedDurationsMs.length;
  if (n < MIN_OUTAGES_FOR_ESTIMATE) {
    return { available: false, basedOnOutages: n, needed: MIN_OUTAGES_FOR_ESTIMATE - n, message: `Not enough history for an estimate yet: ${n} completed outage${n === 1 ? '' : 's'} recorded, at least ${MIN_OUTAGES_FOR_ESTIMATE} needed.` };
  }
  const sorted = [...completedDurationsMs].sort((a, b) => a - b);
  const p25 = quantile(sorted, 0.25);
  const med = quantile(sorted, 0.5);
  const p75 = quantile(sorted, 0.75);
  const h = (ms) => round(ms / HOUR, 1);
  const base = { available: true, basedOnOutages: n, typicalOutageHours: { p25: h(p25), median: h(med), p75: h(p75) } };
  if (!open) return { ...base, message: 'Past outages for this medicine typically lasted this long. No pharmacy currently reports it as unavailable.' };
  if (open.ageMs > p75) {
    return { ...base, message: `This outage (${h(open.ageMs)} h so far) is already longer than most past ones, so a restock window cannot be estimated reliably.`, longerThanUsual: true };
  }
  return {
    ...base,
    window: { from: new Date(open.start + p25).toISOString(), to: new Date(open.start + p75).toISOString() },
    message: 'Estimate only. Based on how long earlier outages lasted; it is not a guaranteed restock date.',
  };
}

export function createShortageService({ core }) {
  const { store, now } = core;
  const cache = new Map();
  const memo = async (key, ms, fn) => {
    const hit = cache.get(key);
    if (hit && hit.exp > now()) return hit.value;
    const value = await fn();
    cache.set(key, { value, exp: now() + ms });
    return value;
  };

  const groupBy = (list, keyFn) => {
    const m = new Map();
    for (const x of list) {
      const k = keyFn(x);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(x);
    }
    return m;
  };

  function medicineStats(events, days) {
    const nowMs = now();
    const from = nowMs - days * DAY;
    const byPharmacy = groupBy(events, (e) => e.pharmacyId);
    const allSegs = [];
    const completed = [];
    const openOutages = [];
    let currentOut = 0;
    let currentIn = 0;
    for (const [pid, list] of byPharmacy) {
      const segs = segmentsFor(list, from, nowMs);
      allSegs.push(...segs);
      for (const o of outagesFor(list, nowMs)) {
        if (o.completed) completed.push(o.end - o.start);
        else openOutages.push({ pharmacyId: pid, ...o });
      }
      const latest = [...list].sort((a, b) => (a.at < b.at ? 1 : -1))[0];
      if (nowMs - Date.parse(latest.at) <= STALE_CAP_MS && stateOf(latest)) {
        if (stateOf(latest) === 'out') currentOut += 1;
        else currentIn += 1;
      }
    }
    const inWindow = events.filter((e) => Date.parse(e.at) >= from);
    const times = events.map((e) => Date.parse(e.at));
    const spanDays = times.length ? (times.reduce((m, t) => Math.max(m, t), 0) - times.reduce((m, t) => Math.min(m, t), Infinity)) / DAY : 0;
    const need = [];
    if (inWindow.length < MIN_EVENTS) need.push(`${MIN_EVENTS - inWindow.length} more stock report${MIN_EVENTS - inWindow.length === 1 ? '' : 's'}`);
    if (byPharmacy.size < MIN_PHARMACIES) need.push(`${MIN_PHARMACIES - byPharmacy.size} more reporting pharmac${MIN_PHARMACIES - byPharmacy.size === 1 ? 'y' : 'ies'}`);
    if (spanDays < MIN_SPAN_DAYS) need.push(`${Math.ceil(MIN_SPAN_DAYS - spanDays)} more day${Math.ceil(MIN_SPAN_DAYS - spanDays) === 1 ? '' : 's'} of history`);
    const sufficient = need.length === 0;

    const overall = rateOf(allSegs, from, nowMs);
    const recent = rateOf(allSegs, nowMs - 7 * DAY, nowMs);
    // Trend: compare the second half of what has actually been observed with the first half.
    const firstAt = Math.max(from, times.reduce((m, t) => Math.min(m, t), nowMs));
    const mid = firstAt + (nowMs - firstAt) / 2;
    const earlier = rateOf(allSegs, firstAt, mid);
    const later = rateOf(allSegs, mid, nowMs);
    let trend = 'unknown';
    let delta = null;
    if (sufficient && earlier.rate != null && later.rate != null && earlier.observedMs > DAY && later.observedMs > DAY) {
      delta = round((later.rate - earlier.rate) * 100, 0);
      trend = delta <= -15 ? 'declining' : delta >= 15 ? 'improving' : 'stable';
    }
    let alert = null;
    if (sufficient && recent.rate != null && recent.observedMs > DAY) {
      if (recent.rate <= 0.4) alert = 'shortage';
      else if (recent.rate <= 0.6 || trend === 'declining') alert = 'watch';
    }
    return {
      sufficient, needMore: need, events: inWindow.length, observedPharmacies: byPharmacy.size, spanDays: round(spanDays, 1),
      availabilityRate: sufficient && overall.rate != null ? round(overall.rate * 100, 0) : null,
      recentRate: sufficient && recent.rate != null ? round(recent.rate * 100, 0) : null,
      trend, trendDeltaPoints: delta, alert, currentlyUnavailable: currentOut, currentlyAvailable: currentIn,
      completedOutages: completed, openOutages, segs: allSegs,
    };
  }

  function demandStats(demandEvents) {
    const nowMs = now();
    const cnt = (a, b) => demandEvents.filter((d) => { const t = Date.parse(d.at); return t >= a && t < b; });
    const recent = cnt(nowMs - 7 * DAY, nowMs + 1);
    const prev = cnt(nowMs - 14 * DAY, nowMs - 7 * DAY);
    const sufficient = recent.length + prev.length >= 5;
    const by = (list, kind) => list.filter((d) => d.kind === kind).length;
    return {
      sufficient, last7Days: recent.length, previous7Days: prev.length,
      changePercent: sufficient && prev.length >= 3 ? round(((recent.length - prev.length) / prev.length) * 100, 0) : null,
      breakdownLast7Days: { searches: by(recent, 'search'), sos: by(recent, 'sos'), missions: by(recent, 'mission') },
    };
  }

  const svc = {
    async overview({ days = 90 } = {}) {
      if (![30, 90].includes(days)) throw bad('days must be 30 or 90.');
      return memo(`overview:${days}`, 60 * 1000, async () => {
        const [events, demand, meds] = await Promise.all([store.list('ailab_stock_events'), store.list('ailab_demand_events'), core.catalog.all()]);
        const medById = new Map(meds.map((m) => [m.id, m]));
        const byMed = groupBy(events, (e) => e.medicineId);
        const demandByMed = groupBy(demand, (d) => d.medicineId);
        const rows = [];
        for (const [id, list] of byMed) {
          const med = medById.get(id);
          if (!med) continue;
          const s = medicineStats(list, days);
          const { segs, completedOutages, openOutages, ...pub } = s;
          rows.push({ id, name: med.name, genericName: med.genericName, category: med.category, ...pub, demand: demandStats(demandByMed.get(id) ?? []) });
        }
        const sufficient = rows.filter((r) => r.sufficient);
        const times = events.map((e) => Date.parse(e.at));
        return {
          generatedAt: new Date(now()).toISOString(), windowDays: days,
          data: {
            stockReports: events.length, medicinesTracked: byMed.size, pharmaciesReporting: new Set(events.map((e) => e.pharmacyId)).size,
            historySpanDays: times.length ? round((times.reduce((m, t) => Math.max(m, t), 0) - times.reduce((m, t) => Math.min(m, t), Infinity)) / DAY, 1) : 0,
            thresholds: { minReports: MIN_EVENTS, minPharmacies: MIN_PHARMACIES, minDays: MIN_SPAN_DAYS },
          },
          alerts: sufficient.filter((r) => r.alert).sort((a, b) => (a.alert === 'shortage' ? 0 : 1) - (b.alert === 'shortage' ? 0 : 1) || (a.recentRate ?? 100) - (b.recentRate ?? 100)),
          frequentlyUnavailable: sufficient.filter((r) => r.availabilityRate < 100).sort((a, b) => a.availabilityRate - b.availabilityRate).slice(0, 10),
          medicines: rows.sort((a, b) => Number(b.sufficient) - Number(a.sufficient) || b.events - a.events),
          demandTrends: [...demandByMed].map(([id, l]) => ({ id, name: medById.get(id)?.name ?? id, ...demandStats(l) })).filter((d) => d.sufficient).sort((a, b) => b.last7Days - a.last7Days).slice(0, 10),
          disclaimer: 'Based only on stock reports from participating pharmacies. It shows where reported availability is falling; it does not measure real-world supply and is not medical advice.',
        };
      });
    },

    async medicine(id, { days = 90 } = {}) {
      if (![30, 90].includes(days)) throw bad('days must be 30 or 90.');
      const med = await core.catalog.get(id);
      if (!med) throw notFound('That medicine is not in the catalogue.');
      const [events, demand, pharmacies] = await Promise.all([store.list('ailab_stock_events', { eq: { medicineId: id } }), store.list('ailab_demand_events', { eq: { medicineId: id } }), core.directory.all()]);
      const s = medicineStats(events, days);
      const nowMs = now();
      const dayStart = (n) => { const d = new Date(nowMs - n * DAY); d.setUTCHours(0, 0, 0, 0); return d.getTime(); };
      const series = [];
      for (let n = days - 1; n >= 0; n--) {
        const a = dayStart(n);
        const r = rateOf(s.segs, a, Math.min(a + DAY, nowMs));
        series.push({ date: new Date(a).toISOString().slice(0, 10), availabilityRate: s.sufficient && r.observedMs >= HOUR ? round(r.rate * 100, 0) : null });
      }
      const nameOf = (pid) => pharmacies.find((p) => p.id === pid)?.name ?? 'A pharmacy';
      const openForEstimate = s.openOutages.sort((a, b) => a.start - b.start)[0] ?? null;
      const { segs, completedOutages, openOutages, ...pub } = s;
      return {
        medicine: { id: med.id, name: med.name, genericName: med.genericName, category: med.category },
        windowDays: days,
        ...pub,
        series,
        restock: restockEstimate(completedOutages, openForEstimate, nowMs),
        currentOutages: openOutages.map((o) => ({ pharmacy: nameOf(o.pharmacyId), since: new Date(o.start).toISOString() })),
        demand: demandStats(demand),
        generatedAt: new Date(nowMs).toISOString(),
        disclaimer: 'Estimates are derived from past stock reports and are not guaranteed restock dates.',
      };
    },

    /** Inventory analytics for one pharmacy's own history. */
    async forPharmacy(user) {
      const [events, records, meds] = await Promise.all([store.list('ailab_stock_events', { eq: { pharmacyId: user.id } }), core.stock.forPharmacy(user.id), core.catalog.all()]);
      const nowMs = now();
      const from = nowMs - 30 * DAY;
      const medById = new Map(meds.map((m) => [m.id, m]));
      const byMed = groupBy(events, (e) => e.medicineId);
      const perMedicine = [...byMed].map(([id, list]) => {
        const segs = segmentsFor(list, from, nowMs);
        const r = rateOf(segs, from, nowMs);
        const outages = outagesFor(list, nowMs).filter((o) => (o.end ?? nowMs) >= from);
        return { id, name: medById.get(id)?.name ?? id, reports: list.filter((e) => Date.parse(e.at) >= from).length, availabilityRate: r.rate == null ? null : round(r.rate * 100, 0), outages: outages.length, currentlyOut: outages.some((o) => !o.completed) };
      }).sort((a, b) => b.outages - a.outages || (a.availabilityRate ?? 101) - (b.availabilityRate ?? 101));
      const daily = [];
      for (let n = 29; n >= 0; n--) {
        const a = new Date(nowMs - n * DAY);
        a.setUTCHours(0, 0, 0, 0);
        const end = Math.min(a.getTime() + DAY, nowMs);
        let inCount = 0;
        let outCount = 0;
        for (const list of byMed.values()) {
          const r = rateOf(segmentsFor(list, a.getTime(), end), a.getTime(), end);
          if (r.rate == null) continue;
          if (r.rate >= 0.5) inCount += 1;
          else outCount += 1;
        }
        daily.push({ date: a.toISOString().slice(0, 10), inStock: inCount, unavailable: outCount, tracked: inCount + outCount });
      }
      const stale = records.filter((r) => nowMs - Date.parse(r.lastVerifiedAt) > core.freshMs).length;
      return {
        totals: { tracked: records.length, available: records.filter((r) => r.status !== 'unavailable').length, unavailable: records.filter((r) => r.status === 'unavailable').length, lowStock: records.filter((r) => r.status === 'low').length, needingReverification: stale },
        reportsLast30Days: events.filter((e) => Date.parse(e.at) >= from).length,
        daily, perMedicine: perMedicine.slice(0, 25), hasHistory: events.length > 0,
      };
    },
  };
  return svc;
}
