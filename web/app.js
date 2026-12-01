(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STORAGE_KEY = 'parkcare_audit_shortlist_v1';
  const PAGE_SIZE = 40;
  const MAP_W = 760;
  const MAP_H = 620;
  const MAP_PAD = 24;
  const DEFAULT_NYC_BOUNDS = { minLon: -74.27, maxLon: -73.68, minLat: 40.48, maxLat: 40.93 };

  const STATUS_META = {
    'with-table': { key: 'with-table', label: 'Open, table recorded', cls: 'status-with-table' },
    'no-table': { key: 'no-table', label: 'Open, no table', cls: 'status-no-table' },
    closed: { key: 'closed', label: 'Closed', cls: 'status-closed' },
    unknown: { key: 'unknown', label: 'Incomplete record', cls: 'status-unknown' },
  };

  const DEFAULT_BOROUGHS = {
    B: 'Brooklyn',
    M: 'Manhattan',
    Q: 'Queens',
    R: 'Staten Island',
    X: 'Bronx',
  };

  const state = {
    data: null,
    boroughs: { ...DEFAULT_BOROUGHS },
    boroughCodeByName: new Map(),
    areasById: new Map(),
    allRooms: [],
    roomsById: new Map(),
    roomsByArea: new Map(),
    boundaries: [],
    boroughBounds: new Map(),
    fullBounds: { ...DEFAULT_NYC_BOUNDS },

    filteredRooms: [],
    filteredRoomsByArea: new Map(),
    mappedFilteredAreas: [],
    unmappedFilteredAreas: [],

    filters: {
      search: '',
      borough: '',
      status: '',
      olderThanDays: '',
      ageAsOf: getLocalTodayIso(),
      sort: 'name',
      shortlistOnly: false,
    },
    flagThresholdDays: 365,
    currentPage: 1,
    selectedRoomId: null,
    shortlist: new Set(),

    mapBounds: { ...DEFAULT_NYC_BOUNDS },
    projection: null,
    dragging: false,
    dragMoved: false,
    dragStart: null,
    dragStartBounds: null,
    lastDrawerTrigger: null,
  };

  const el = {};

  function cacheElements() {
    const ids = [
      'app-shell', 'dataset-meta', 'open-checklist-btn', 'header-shortlist-count', 'header-export-btn',
      'filter-form', 'filter-search', 'filter-borough', 'filter-status', 'filter-age',
      'age-as-of', 'reset-today-btn', 'filter-sort', 'reset-filters-btn',
      'results-summary', 'filter-shortlist-only', 'add-matching-btn',
      'status-banner', 'error-banner', 'error-detail', 'retry-load-btn', 'main-workspace',
      'list-range-text', 'page-prev-btn', 'page-indicator', 'page-next-btn',
      'room-list-container', 'empty-list-state', 'empty-list-reason',
      'empty-reset-btn', 'empty-clear-search-btn', 'empty-clear-age-btn',
      'list-footer', 'unmapped-list-note', 'page-prev-bottom-btn', 'page-next-bottom-btn',
      'map-zoom-in', 'map-zoom-out', 'map-fit-matching', 'map-reset-view',
      'map-stage', 'nyc-map', 'map-graticule', 'map-boundaries', 'map-borough-labels',
      'map-markers', 'map-tooltip', 'map-empty-overlay', 'map-empty-text', 'map-summary-text',
      'detail-empty', 'detail-content', 'detail-borough-line', 'detail-area-name',
      'detail-location-line', 'detail-shortlist-btn', 'detail-siblings-bar', 'detail-siblings-list',
      'detail-status-tag', 'detail-age-note', 'detail-latest-date', 'detail-tables',
      'detail-station-room', 'detail-inspection-id', 'detail-area-id', 'detail-geometry',
      'detail-threshold-select', 'detail-reasons-list', 'detail-history-count',
      'detail-transition-summary', 'detail-history-body',
      'disclosure-span', 'disclosure-count',
      'checklist-backdrop', 'checklist-drawer', 'drawer-summary-text', 'close-checklist-btn',
      'drawer-export-btn', 'drawer-clear-btn', 'drawer-status-breakdown', 'drawer-list',
      'drawer-empty', 'sr-announcer',
    ];
    for (const id of ids) {
      el[id] = document.getElementById(id);
    }
  }

  function getLocalTodayIso() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseIsoUtc(iso) {
    if (typeof iso !== 'string') return NaN;
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
    if (!match) return NaN;
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }

  function daysBetween(recordDate, refDate) {
    const tRec = parseIsoUtc(recordDate);
    const tRef = parseIsoUtc(refDate);
    if (!Number.isFinite(tRec) || !Number.isFinite(tRef)) return null;
    return Math.round((tRef - tRec) / 86400000);
  }

  function normalizeStatus(raw) {
    const val = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
    if (val === 'with-table' || val === 'open-with-table') return 'with-table';
    if (val === 'no-table' || val === 'open-no-table') return 'no-table';
    if (val === 'closed') return 'closed';
    return 'unknown';
  }

  function statusMeta(status) {
    return STATUS_META[normalizeStatus(status)] || STATUS_META.unknown;
  }

  function parseTables(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isInteger(n) ? n : null;
  }

  function formatTables(tables) {
    return tables === null ? 'Not recorded' : String(tables);
  }

  function hasValidCenter(area) {
    return Boolean(
      area &&
      Array.isArray(area.center) &&
      area.center.length >= 2 &&
      typeof area.center[0] === 'number' &&
      typeof area.center[1] === 'number' &&
      Number.isFinite(area.center[0]) &&
      Number.isFinite(area.center[1])
    );
  }

  function normalizeBoroughCode(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (state.boroughs[s]) return s;
    const upper = s.toUpperCase();
    if (state.boroughs[upper]) return upper;
    return state.boroughCodeByName.get(s.toLowerCase()) || s;
  }

  function boroughName(code) {
    return state.boroughs[code] || code || 'Unknown borough';
  }

  function announce(msg) {
    if (!el['sr-announcer']) return;
    el['sr-announcer'].textContent = '';
    requestAnimationFrame(() => {
      el['sr-announcer'].textContent = msg;
    });
  }

  function loadShortlist() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return new Set();
      return new Set(parsed.map((v) => String(v)));
    } catch {
      return new Set();
    }
  }

  function saveShortlist() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(state.shortlist)));
    } catch {
      // Ignore storage quota or private-mode restrictions.
    }
  }

  function createStatusTag(status) {
    const meta = statusMeta(status);
    const span = document.createElement('span');
    span.className = `status-tag ${meta.cls}`;
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    dot.setAttribute('aria-hidden', 'true');
    span.appendChild(dot);
    span.appendChild(document.createTextNode(meta.label));
    return span;
  }

  function parseHistory(room) {
    const src = Array.isArray(room.history) && room.history.length > 0
      ? room.history
      : [[room.date, room.status, room.tables, room.inspectionId]];
    return src.map((entry) => {
      if (Array.isArray(entry)) {
        return {
          date: entry[0] ? String(entry[0]) : '',
          status: normalizeStatus(entry[1]),
          tables: parseTables(entry[2]),
          inspectionId: entry[3] != null ? String(entry[3]) : '',
        };
      }
      return {
        date: entry && entry.date ? String(entry.date) : '',
        status: normalizeStatus(entry && entry.status),
        tables: parseTables(entry && entry.tables),
        inspectionId: entry && entry.inspectionId != null ? String(entry.inspectionId) : '',
      };
    });
  }

  function summarizeHistoryTransition(history, asciiArrow) {
    const arrow = asciiArrow ? '->' : '\u2192';
    if (!history || history.length <= 1) {
      const onlyDate = history && history[0] && history[0].date ? ` on ${history[0].date}` : '';
      return `1 recorded visit${onlyDate}; no prior visit to compare.`;
    }

    const total = history.length;
    const latest = history[0];
    const oldest = history[total - 1];
    let statusChanges = 0;
    let firstDiff = null;

    for (let i = 0; i < total - 1; i++) {
      const cur = history[i];
      const prev = history[i + 1];
      const stDiff = cur.status !== prev.status;
      const tbDiff = cur.tables !== prev.tables;
      if (stDiff) statusChanges += 1;
      if (!firstDiff && (stDiff || tbDiff)) {
        firstDiff = { index: i, cur, prev, stDiff, tbDiff };
      }
    }

    if (!firstDiff) {
      return `No recorded status or count change across ${total} visits (${oldest.date} to ${latest.date}).`;
    }

    const { index, cur, prev, stDiff, tbDiff } = firstDiff;
    const when = index === 0 ? `Latest visit (${cur.date})` : `Most recent change (${cur.date})`;
    const parts = [];
    if (stDiff) {
      parts.push(`${statusMeta(prev.status).label} ${arrow} ${statusMeta(cur.status).label}`);
    }
    if (tbDiff) {
      parts.push(`tables ${formatTables(prev.tables)} ${arrow} ${formatTables(cur.tables)}`);
    }
    const plural = statusChanges === 1 ? 'change' : 'changes';
    return `${when}: ${parts.join('; ')} (${statusChanges} status ${plural} across ${total} visits).`;
  }

  function computeFactualReasons(room, area, ageAsOf, thresholdDays) {
    const reasons = [];
    const days = daysBetween(room.date, ageAsOf);

    if (room.status === 'closed') {
      reasons.push(`Recorded as Closed on ${room.date}.`);
    } else if (room.status === 'unknown') {
      const opening = room.opening === 'open' ? 'The inspector recorded the room as open. ' : '';
      const table = room.tables === null ? ' The table count is missing.' : '';
      reasons.push(`${opening}The ${room.date} inspection record is incomplete.${table}`);
    } else if (room.status === 'no-table') {
      reasons.push(`Recorded as Open, no table on ${room.date}.`);
    } else if (room.status === 'with-table' && room.tables === null) {
      reasons.push(`Recorded as Open, table recorded on ${room.date}, with table count not recorded.`);
    }

    if (days !== null && days > thresholdDays) {
      reasons.push(`Last observation is ${days.toLocaleString()} days before ${ageAsOf} (older than ${thresholdDays}-day flag).`);
    } else if (days !== null && days < 0) {
      reasons.push(`Observation date (${room.date}) is ${Math.abs(days).toLocaleString()} days after selected reference date (${ageAsOf}).`);
    }

    if (room.history.length > 1) {
      const latest = room.history[0];
      const prior = room.history[1];
      if (latest.status !== prior.status) {
        reasons.push(`Status changed from prior visit (${prior.date}): ${statusMeta(prior.status).label} \u2192 ${statusMeta(latest.status).label}.`);
      } else if (latest.tables !== prior.tables) {
        reasons.push(`Recorded table count changed from prior visit (${prior.date}): ${formatTables(prior.tables)} \u2192 ${formatTables(latest.tables)}.`);
      }
    }

    if (!hasValidCenter(area)) {
      reasons.push('Inspection area has no matched map geometry; confirm park zone location during field check.');
    }

    if (reasons.length === 0) {
      reasons.push(`Within the ${thresholdDays}-day check window as of ${ageAsOf}. Recheck the door and tables during the next visit.`);
    }

    return reasons;
  }

  function formatAgePhrase(recordDate, ageAsOf) {
    const days = daysBetween(recordDate, ageAsOf);
    if (days === null) return 'Observation age unavailable';
    if (days > 0) return `${days.toLocaleString()} days before ${ageAsOf}`;
    if (days === 0) return `Recorded on reference date (${ageAsOf})`;
    return `${Math.abs(days).toLocaleString()} days after ${ageAsOf}`;
  }

  function formatCompactAge(recordDate, ageAsOf) {
    const days = daysBetween(recordDate, ageAsOf);
    if (days === null) return '';
    if (days >= 0) return `${days.toLocaleString()}d old`;
    return `${Math.abs(days).toLocaleString()}d after ref`;
  }

  /* ---------- Geometry & Map Projection ---------- */

  function extractPolygons(geometry) {
    if (!geometry || !geometry.coordinates) return [];
    if (geometry.type === 'MultiPolygon') return geometry.coordinates;
    if (geometry.type === 'Polygon') return [geometry.coordinates];
    return [];
  }

  function expandBounds(bounds, lon, lat) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (lon < bounds.minLon) bounds.minLon = lon;
    if (lon > bounds.maxLon) bounds.maxLon = lon;
    if (lat < bounds.minLat) bounds.minLat = lat;
    if (lat > bounds.maxLat) bounds.maxLat = lat;
  }

  function emptyBounds() {
    return { minLon: Infinity, maxLon: -Infinity, minLat: Infinity, maxLat: -Infinity };
  }

  function isBoundsValid(b) {
    return b && Number.isFinite(b.minLon) && Number.isFinite(b.maxLon) &&
      Number.isFinite(b.minLat) && Number.isFinite(b.maxLat);
  }

  function padBounds(b, minLatSpan, minLonSpan, marginRatio) {
    let minLon = b.minLon;
    let maxLon = b.maxLon;
    let minLat = b.minLat;
    let maxLat = b.maxLat;

    const lonSpan = maxLon - minLon;
    const latSpan = maxLat - minLat;

    if (lonSpan < minLonSpan) {
      const mid = (minLon + maxLon) / 2;
      minLon = mid - minLonSpan / 2;
      maxLon = mid + minLonSpan / 2;
    }
    if (latSpan < minLatSpan) {
      const mid = (minLat + maxLat) / 2;
      minLat = mid - minLatSpan / 2;
      maxLat = mid + minLatSpan / 2;
    }

    const lonPad = (maxLon - minLon) * marginRatio;
    const latPad = (maxLat - minLat) * marginRatio;
    return {
      minLon: minLon - lonPad,
      maxLon: maxLon + lonPad,
      minLat: minLat - latPad,
      maxLat: maxLat + latPad,
    };
  }

  function computeProjection(bounds) {
    const midLat = (bounds.minLat + bounds.maxLat) / 2;
    const cosLat = Math.cos((midLat * Math.PI) / 180);
    const projW = Math.max(1e-6, (bounds.maxLon - bounds.minLon) * cosLat);
    const projH = Math.max(1e-6, bounds.maxLat - bounds.minLat);
    const availW = MAP_W - MAP_PAD * 2;
    const availH = MAP_H - MAP_PAD * 2;
    const scale = Math.min(availW / projW, availH / projH);
    const offsetX = (MAP_W - projW * scale) / 2;
    const offsetY = (MAP_H - projH * scale) / 2;

    return {
      bounds,
      cosLat,
      scale,
      offsetX,
      offsetY,
      project(lon, lat) {
        return [
          offsetX + (lon - bounds.minLon) * cosLat * scale,
          offsetY + (bounds.maxLat - lat) * scale,
        ];
      },
    };
  }

  function fitBoundsForCurrentBorough() {
    const bCode = state.filters.borough;
    if (!bCode) {
      state.mapBounds = { ...state.fullBounds };
      return;
    }
    const b = emptyBounds();
    const bPoly = state.boroughBounds.get(bCode);
    if (isBoundsValid(bPoly)) {
      expandBounds(b, bPoly.minLon, bPoly.minLat);
      expandBounds(b, bPoly.maxLon, bPoly.maxLat);
    }
    for (const area of state.mappedFilteredAreas) {
      expandBounds(b, area.center[0], area.center[1]);
    }
    state.mapBounds = isBoundsValid(b)
      ? padBounds(b, 0.04, 0.05, 0.05)
      : { ...state.fullBounds };
  }

  function fitBoundsToMatchingAreas() {
    if (state.mappedFilteredAreas.length === 0) {
      fitBoundsForCurrentBorough();
      return;
    }
    const b = emptyBounds();
    for (const area of state.mappedFilteredAreas) {
      expandBounds(b, area.center[0], area.center[1]);
    }
    state.mapBounds = padBounds(b, 0.035, 0.045, 0.12);
  }

  function keepSelectedAreaVisible() {
    const room = state.roomsById.get(state.selectedRoomId);
    const area = room && state.areasById.get(room.areaId);
    if (!hasValidCenter(area) || !state.filteredRoomsByArea.has(area.id)) return false;

    const [x, y] = computeProjection(state.mapBounds).project(...area.center);
    if (x >= MAP_PAD && x <= MAP_W - MAP_PAD && y >= MAP_PAD && y <= MAP_H - MAP_PAD) {
      return false;
    }
    fitBoundsToMatchingAreas();
    return true;
  }

  function zoomMap(factor) {
    const b = state.mapBounds;
    const midLon = (b.minLon + b.maxLon) / 2;
    const midLat = (b.minLat + b.maxLat) / 2;
    const fullLon = state.fullBounds.maxLon - state.fullBounds.minLon;
    const fullLat = state.fullBounds.maxLat - state.fullBounds.minLat;

    let nextLonSpan = (b.maxLon - b.minLon) * factor;
    let nextLatSpan = (b.maxLat - b.minLat) * factor;

    // Clamp between street-park detail and full NYC view.
    const minSpan = 0.015;
    if (nextLonSpan < minSpan || nextLatSpan < minSpan) {
      const ratio = minSpan / Math.min(nextLonSpan, nextLatSpan);
      nextLonSpan *= ratio;
      nextLatSpan *= ratio;
    }
    if (nextLonSpan > fullLon * 1.15 && nextLatSpan > fullLat * 1.15) {
      state.mapBounds = { ...state.fullBounds };
      renderMap();
      return;
    }

    state.mapBounds = {
      minLon: midLon - nextLonSpan / 2,
      maxLon: midLon + nextLonSpan / 2,
      minLat: midLat - nextLatSpan / 2,
      maxLat: midLat + nextLatSpan / 2,
    };
    renderMap();
  }

  /* ---------- Data Ingestion ---------- */

  function ingestData(raw) {
    if (!raw || !Array.isArray(raw.areas) || !Array.isArray(raw.rooms)) {
      throw new Error('data.json is missing expected areas or rooms arrays.');
    }

    state.data = raw;
    state.boroughs = { ...DEFAULT_BOROUGHS, ...(raw.boroughs || {}) };
    state.boroughCodeByName.clear();
    for (const [code, name] of Object.entries(state.boroughs)) {
      state.boroughCodeByName.set(String(name).toLowerCase(), code);
      state.boroughCodeByName.set(String(code).toLowerCase(), code);
    }

    state.areasById.clear();
    for (const rawArea of raw.areas) {
      const id = String(rawArea.id);
      const area = {
        id,
        borough: normalizeBoroughCode(rawArea.borough),
        name: rawArea.name ? String(rawArea.name) : id,
        park: rawArea.park ? String(rawArea.park) : '',
        location: rawArea.location ? String(rawArea.location) : '',
        center: hasValidCenter(rawArea) ? [rawArea.center[0], rawArea.center[1]] : null,
      };
      state.areasById.set(id, area);
    }

    state.allRooms = [];
    state.roomsById.clear();
    state.roomsByArea.clear();

    for (const rawRoom of raw.rooms) {
      const id = String(rawRoom.id);
      const areaId = String(rawRoom.area);
      let area = state.areasById.get(areaId);
      if (!area) {
        area = { id: areaId, borough: '', name: areaId, park: '', location: '', center: null };
        state.areasById.set(areaId, area);
      }

      const history = parseHistory(rawRoom);
      const latest = history[0] || {};
      const date = rawRoom.date ? String(rawRoom.date) : (latest.date || '');
      const status = normalizeStatus(rawRoom.status || latest.status);
      const tables = parseTables(rawRoom.tables !== undefined ? rawRoom.tables : latest.tables);
      const inspectionId = rawRoom.inspectionId != null
        ? String(rawRoom.inspectionId)
        : (latest.inspectionId || '');
      const station = rawRoom.station != null ? String(rawRoom.station) : '';
      const roomCode = rawRoom.room != null ? String(rawRoom.room) : '';

      const searchBlob = [
        area.name,
        area.park,
        area.location,
        area.id,
        boroughName(area.borough),
        id,
        station,
        roomCode,
        inspectionId,
      ].join(' ').toLowerCase();

      const roomObj = {
        id,
        areaId,
        borough: area.borough,
        station,
        room: roomCode,
        date,
        status,
        tables,
        opening: rawRoom.opening,
        inspectionId,
        history,
        searchBlob,
      };

      state.allRooms.push(roomObj);
      state.roomsById.set(id, roomObj);

      if (!state.roomsByArea.has(areaId)) {
        state.roomsByArea.set(areaId, []);
      }
      state.roomsByArea.get(areaId).push(roomObj);
    }

    for (const list of state.roomsByArea.values()) {
      list.sort((a, b) => {
        const st = a.station.localeCompare(b.station, undefined, { numeric: true });
        return st !== 0 ? st : a.room.localeCompare(b.room, undefined, { numeric: true });
      });
    }

    // Parse boundaries and compute real borough/NYC extents.
    state.boundaries = [];
    state.boroughBounds.clear();
    const overall = emptyBounds();

    const rawBoundaries = Array.isArray(raw.boundaries) ? raw.boundaries : [];
    for (const item of rawBoundaries) {
      const code = normalizeBoroughCode(item.borough);
      const polygons = extractPolygons(item.geometry);
      if (polygons.length === 0) continue;

      const b = state.boroughBounds.get(code) || emptyBounds();
      for (const poly of polygons) {
        for (const ring of poly) {
          for (const pt of ring) {
            if (Array.isArray(pt) && pt.length >= 2) {
              expandBounds(b, pt[0], pt[1]);
              expandBounds(overall, pt[0], pt[1]);
            }
          }
        }
      }
      state.boroughBounds.set(code, b);
      state.boundaries.push({ borough: code, polygons });
    }

    for (const area of state.areasById.values()) {
      if (hasValidCenter(area)) {
        expandBounds(overall, area.center[0], area.center[1]);
      }
    }

    state.fullBounds = isBoundsValid(overall)
      ? padBounds(overall, 0.08, 0.08, 0.025)
      : { ...DEFAULT_NYC_BOUNDS };
    state.mapBounds = { ...state.fullBounds };

    // Reconcile stored shortlist against loaded rooms.
    const saved = loadShortlist();
    state.shortlist = new Set();
    for (const id of saved) {
      if (state.roomsById.has(id)) {
        state.shortlist.add(id);
      }
    }
    saveShortlist();

    populateBoroughSelect();
    updateDatasetHeader();
  }

  function populateBoroughSelect() {
    const sel = el['filter-borough'];
    sel.innerHTML = '';
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = 'All boroughs';
    sel.appendChild(allOpt);

    const entries = Object.entries(state.boroughs).sort((a, b) => a[1].localeCompare(b[1]));
    for (const [code, name] of entries) {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = name;
      sel.appendChild(opt);
    }
  }

  function updateDatasetHeader() {
    const d = state.data;
    const fromStr = d.from || 'earliest record';
    const asOfStr = d.asOf || 'latest record';
    const countStr = typeof d.inspectionCount === 'number'
      ? d.inspectionCount.toLocaleString()
      : String(d.inspectionCount || state.allRooms.length);

    el['dataset-meta'].textContent =
      `NYC Parks records ${fromStr} to ${asOfStr} \u00b7 ${countStr} room inspections \u00b7 ${state.allRooms.length.toLocaleString()} women\u2019s restrooms`;

    if (el['disclosure-span']) {
      el['disclosure-span'].textContent = `${fromStr} to ${asOfStr}`;
    }
    if (el['disclosure-count']) {
      el['disclosure-count'].textContent = countStr;
    }
  }

  /* ---------- Filtering, Sorting & Synchronization ---------- */

  function applyFilters(options = {}) {
    const { fitBorough = false, preserveSelection = true } = options;
    const q = state.filters.search.trim().toLowerCase();
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];
    const borough = state.filters.borough;
    const status = state.filters.status;
    const olderThan = state.filters.olderThanDays ? Number(state.filters.olderThanDays) : null;
    const ageAsOf = state.filters.ageAsOf || getLocalTodayIso();
    const shortlistOnly = state.filters.shortlistOnly;

    const matched = [];
    for (const room of state.allRooms) {
      if (borough && room.borough !== borough) continue;
      if (status && room.status !== status) continue;
      if (shortlistOnly && !state.shortlist.has(room.id)) continue;

      if (olderThan !== null) {
        const days = daysBetween(room.date, ageAsOf);
        if (days === null || days <= olderThan) continue;
      }

      if (terms.length > 0) {
        let allHit = true;
        for (const t of terms) {
          if (!room.searchBlob.includes(t)) {
            allHit = false;
            break;
          }
        }
        if (!allHit) continue;
      }

      matched.push(room);
    }

    const sortMode = state.filters.sort;
    matched.sort((a, b) => {
      const areaA = state.areasById.get(a.areaId);
      const areaB = state.areasById.get(b.areaId);
      const nameCmp = (areaA ? areaA.name : a.areaId).localeCompare(
        areaB ? areaB.name : b.areaId,
        undefined,
        { sensitivity: 'base', numeric: true }
      );
      if (sortMode === 'recent') {
        const dCmp = b.date.localeCompare(a.date);
        if (dCmp !== 0) return dCmp;
      } else if (sortMode === 'oldest') {
        const dCmp = a.date.localeCompare(b.date);
        if (dCmp !== 0) return dCmp;
      }
      if (nameCmp !== 0) return nameCmp;
      const stCmp = a.station.localeCompare(b.station, undefined, { numeric: true });
      if (stCmp !== 0) return stCmp;
      return a.room.localeCompare(b.room, undefined, { numeric: true });
    });

    state.filteredRooms = matched;
    state.filteredRoomsByArea.clear();
    for (const room of matched) {
      if (!state.filteredRoomsByArea.has(room.areaId)) {
        state.filteredRoomsByArea.set(room.areaId, []);
      }
      state.filteredRoomsByArea.get(room.areaId).push(room);
    }

    state.mappedFilteredAreas = [];
    state.unmappedFilteredAreas = [];
    for (const areaId of state.filteredRoomsByArea.keys()) {
      const area = state.areasById.get(areaId);
      if (hasValidCenter(area)) {
        state.mappedFilteredAreas.push(area);
      } else if (area) {
        state.unmappedFilteredAreas.push(area);
      }
    }

    // Keep selection in sync with matching set; pick first matching sample by default.
    const stillVisible = preserveSelection &&
      state.selectedRoomId &&
      matched.some((r) => r.id === state.selectedRoomId);

    if (!stillVisible) {
      state.selectedRoomId = matched.length > 0 ? matched[0].id : null;
      state.currentPage = 1;
    } else {
      const idx = matched.findIndex((r) => r.id === state.selectedRoomId);
      state.currentPage = Math.floor(idx / PAGE_SIZE) + 1;
    }

    if (fitBorough) {
      fitBoundsForCurrentBorough();
    } else {
      keepSelectedAreaVisible();
    }

    renderAll();
  }

  function selectRoom(roomId, options = {}) {
    const { scrollList = false } = options;
    if (!roomId || !state.roomsById.has(roomId)) return;

    state.selectedRoomId = roomId;
    const idx = state.filteredRooms.findIndex((r) => r.id === roomId);
    if (idx !== -1) {
      state.currentPage = Math.floor(idx / PAGE_SIZE) + 1;
    }

    renderRoomList();
    if (keepSelectedAreaVisible()) {
      renderMap();
    } else {
      renderMapMarkersAndSummary();
    }
    renderDetail();

    if (scrollList) {
      for (const child of el['room-list-container'].children) {
        if (child.dataset && child.dataset.roomId === roomId) {
          if (typeof child.scrollIntoView === 'function') {
            child.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }
          break;
        }
      }
    }
  }

  function selectArea(areaId) {
    const active = state.filteredRoomsByArea.get(areaId);
    if (!active || active.length === 0) return;

    const currentRoom = state.selectedRoomId ? state.roomsById.get(state.selectedRoomId) : null;
    const chosen = currentRoom && currentRoom.areaId === areaId && active.some((r) => r.id === currentRoom.id)
      ? currentRoom
      : active[0];

    selectRoom(chosen.id, { scrollList: true });
    const area = state.areasById.get(areaId);
    announce(`Selected ${area ? area.name : areaId}, room ${chosen.room}. ${active.length} matching room${active.length === 1 ? '' : 's'} at this inspection area.`);
  }

  /* ---------- Rendering: Results Strip & Room List ---------- */

  function renderResultsStrip() {
    const total = state.allRooms.length;
    const matchCount = state.filteredRooms.length;
    const areaCount = state.filteredRoomsByArea.size;
    const mappedCount = state.mappedFilteredAreas.length;
    const unmappedCount = state.unmappedFilteredAreas.length;

    let text = `Showing ${matchCount.toLocaleString()} of ${total.toLocaleString()} rooms across ${areaCount.toLocaleString()} inspection areas`;
    if (areaCount > 0) {
      text += ` (${mappedCount.toLocaleString()} mapped`;
      if (unmappedCount > 0) {
        text += `, ${unmappedCount.toLocaleString()} without map geometry`;
      }
      text += ')';
    }
    el['results-summary'].textContent = text;

    const addBtn = el['add-matching-btn'];
    if (matchCount === 0) {
      addBtn.disabled = true;
      addBtn.textContent = 'Add matching to checklist';
    } else {
      let unadded = 0;
      for (const r of state.filteredRooms) {
        if (!state.shortlist.has(r.id)) unadded += 1;
      }
      addBtn.disabled = unadded === 0;
      addBtn.textContent = unadded === 0
        ? `All ${matchCount.toLocaleString()} matching on checklist`
        : `Add ${unadded.toLocaleString()} matching to checklist`;
    }

    const todayIso = getLocalTodayIso();
    el['reset-today-btn'].hidden = state.filters.ageAsOf === todayIso;
  }

  function restoreRoomListFocus(roomId, buttonIndex) {
    const row = Array.from(el['room-list-container'].children)
      .find((item) => item.dataset.roomId === roomId);
    const fallback = el['room-list-container'].firstElementChild?.children[0]
      || el['filter-shortlist-only'];
    (row?.children[buttonIndex] || fallback).focus({ preventScroll: true });
  }

  function renderRoomList() {
    const container = el['room-list-container'];
    const total = state.filteredRooms.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.currentPage > totalPages) state.currentPage = totalPages;
    if (state.currentPage < 1) state.currentPage = 1;

    const startIdx = (state.currentPage - 1) * PAGE_SIZE;
    const endIdx = Math.min(total, startIdx + PAGE_SIZE);
    const slice = state.filteredRooms.slice(startIdx, endIdx);

    el['page-indicator'].textContent = `Page ${state.currentPage} of ${totalPages}`;
    const hasPrev = state.currentPage > 1;
    const hasNext = state.currentPage < totalPages;
    el['page-prev-btn'].disabled = !hasPrev;
    el['page-next-btn'].disabled = !hasNext;
    el['page-prev-bottom-btn'].disabled = !hasPrev;
    el['page-next-bottom-btn'].disabled = !hasNext;

    if (total === 0) {
      el['list-range-text'].textContent = '0 rooms';
      container.innerHTML = '';
      container.hidden = true;
      el['empty-list-state'].hidden = false;
      el['list-footer'].hidden = true;

      const reasons = [];
      if (state.filters.search.trim()) reasons.push(`search "${state.filters.search.trim()}"`);
      if (state.filters.borough) reasons.push(`borough ${boroughName(state.filters.borough)}`);
      if (state.filters.status) reasons.push(`status "${statusMeta(state.filters.status).label}"`);
      if (state.filters.olderThanDays) {
        reasons.push(`older than ${state.filters.olderThanDays} days as of ${state.filters.ageAsOf}`);
      }
      if (state.filters.shortlistOnly) reasons.push('checklist-only filter');

      el['empty-list-reason'].textContent = reasons.length > 0
        ? `No recorded rooms match ${reasons.join(', ')}.`
        : 'No recorded rooms are available.';
      el['empty-clear-search-btn'].hidden = !state.filters.search.trim();
      el['empty-clear-age-btn'].hidden = !state.filters.olderThanDays;
      return;
    }

    container.hidden = false;
    el['empty-list-state'].hidden = true;
    el['list-footer'].hidden = false;
    el['list-range-text'].textContent =
      `Showing ${(startIdx + 1).toLocaleString()}\u2013${endIdx.toLocaleString()} of ${total.toLocaleString()} rooms`;

    let unmappedRoomCount = 0;
    for (const area of state.unmappedFilteredAreas) {
      unmappedRoomCount += (state.filteredRoomsByArea.get(area.id) || []).length;
    }
    el['unmapped-list-note'].textContent = unmappedRoomCount > 0
      ? `${unmappedRoomCount.toLocaleString()} matching room${unmappedRoomCount === 1 ? '' : 's'} without map geometry stay findable here.`
      : 'All matching rooms have mapped inspection areas.';

    const frag = document.createDocumentFragment();
    const ageAsOf = state.filters.ageAsOf || getLocalTodayIso();

    for (const room of slice) {
      const area = state.areasById.get(room.areaId);
      const isSelected = room.id === state.selectedRoomId;
      const isListed = state.shortlist.has(room.id);
      const mapped = hasValidCenter(area);

      const row = document.createElement('div');
      row.className = isSelected ? 'room-row is-selected' : 'room-row';
      row.dataset.roomId = room.id;

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'room-row-main';
      mainBtn.setAttribute('aria-current', isSelected ? 'true' : 'false');
      mainBtn.addEventListener('click', () => {
        const focused = document.activeElement === mainBtn;
        selectRoom(room.id);
        if (focused) restoreRoomListFocus(room.id, 0);
      });

      const title = document.createElement('span');
      title.className = 'room-row-title';
      title.textContent = area ? area.name : room.areaId;

      const sub = document.createElement('span');
      sub.className = 'room-row-sub';
      const stParts = [boroughName(room.borough)];
      if (room.station) stParts.push(`Station ${room.station}`);
      if (room.room) stParts.push(`Room ${room.room}`);
      sub.textContent = stParts.join(' \u00b7 ');

      const meta = document.createElement('span');
      meta.className = 'room-row-meta';
      meta.appendChild(createStatusTag(room.status));

      const dateSpan = document.createElement('span');
      dateSpan.className = 'room-meta-text mono';
      const ageShort = formatCompactAge(room.date, ageAsOf);
      dateSpan.textContent = ageShort ? `${room.date} (${ageShort})` : room.date;
      meta.appendChild(dateSpan);

      const tableSpan = document.createElement('span');
      tableSpan.className = 'room-meta-text';
      tableSpan.textContent = `Tables: ${formatTables(room.tables)}`;
      meta.appendChild(tableSpan);

      if (!mapped) {
        const unmappedTag = document.createElement('span');
        unmappedTag.className = 'unmapped-tag';
        unmappedTag.textContent = 'No map geometry';
        meta.appendChild(unmappedTag);
      }

      mainBtn.appendChild(title);
      mainBtn.appendChild(sub);
      mainBtn.appendChild(meta);

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = isListed ? 'row-shortlist-btn is-listed' : 'row-shortlist-btn';
      toggleBtn.textContent = isListed ? 'Listed' : '+ List';
      toggleBtn.setAttribute(
        'aria-label',
        isListed
          ? `Remove ${area ? area.name : room.areaId} ${room.room} from field checklist`
          : `Add ${area ? area.name : room.areaId} ${room.room} to field checklist`
      );
      toggleBtn.setAttribute('aria-pressed', isListed ? 'true' : 'false');
      toggleBtn.addEventListener('click', () => {
        const focused = document.activeElement === toggleBtn;
        toggleShortlist(room.id);
        if (focused) restoreRoomListFocus(room.id, 1);
      });

      row.appendChild(mainBtn);
      row.appendChild(toggleBtn);
      frag.appendChild(row);
    }

    container.innerHTML = '';
    container.appendChild(frag);
  }

  /* ---------- Rendering: SVG Map ---------- */

  function renderMap() {
    state.projection = computeProjection(state.mapBounds);
    renderGraticule(state.projection);
    renderBoundaries(state.projection);
    renderMapMarkersAndSummary();
  }

  function renderGraticule(proj) {
    const g = el['map-graticule'];
    g.innerHTML = '';
    const { bounds } = proj;
    const lonSpan = bounds.maxLon - bounds.minLon;
    const step = lonSpan > 0.3 ? 0.1 : (lonSpan > 0.12 ? 0.05 : 0.02);

    const frag = document.createDocumentFragment();
    const startLon = Math.ceil(bounds.minLon / step) * step;
    for (let lon = startLon; lon <= bounds.maxLon; lon += step) {
      const [x1, y1] = proj.project(lon, bounds.maxLat);
      const [x2, y2] = proj.project(lon, bounds.minLat);
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('class', 'graticule-line');
      line.setAttribute('x1', x1.toFixed(1));
      line.setAttribute('y1', Math.max(0, y1).toFixed(1));
      line.setAttribute('x2', x2.toFixed(1));
      line.setAttribute('y2', Math.min(MAP_H, y2).toFixed(1));
      frag.appendChild(line);
    }

    const startLat = Math.ceil(bounds.minLat / step) * step;
    for (let lat = startLat; lat <= bounds.maxLat; lat += step) {
      const [x1, y1] = proj.project(bounds.minLon, lat);
      const [x2, y2] = proj.project(bounds.maxLon, lat);
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('class', 'graticule-line');
      line.setAttribute('x1', Math.max(0, x1).toFixed(1));
      line.setAttribute('y1', y1.toFixed(1));
      line.setAttribute('x2', Math.min(MAP_W, x2).toFixed(1));
      line.setAttribute('y2', y2.toFixed(1));
      frag.appendChild(line);
    }
    g.appendChild(frag);
  }

  function renderBoundaries(proj) {
    const g = el['map-boundaries'];
    const labelsG = el['map-borough-labels'];
    g.innerHTML = '';
    labelsG.innerHTML = '';

    const activeBorough = state.filters.borough;
    const frag = document.createDocumentFragment();

    for (const item of state.boundaries) {
      const dParts = [];
      for (const poly of item.polygons) {
        for (const ring of poly) {
          if (!ring || ring.length < 3) continue;
          for (let i = 0; i < ring.length; i++) {
            const pt = ring[i];
            const [x, y] = proj.project(pt[0], pt[1]);
            dParts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`);
          }
          dParts.push('Z');
        }
      }
      if (dParts.length === 0) continue;

      const path = document.createElementNS(SVG_NS, 'path');
      let cls = 'borough-path';
      if (activeBorough) {
        cls += item.borough === activeBorough ? ' is-active' : ' is-muted';
      }
      path.setAttribute('class', cls);
      path.setAttribute('fill-rule', 'evenodd');
      path.setAttribute('d', dParts.join(' '));
      frag.appendChild(path);
    }
    g.appendChild(frag);

    const labelFrag = document.createDocumentFragment();
    for (const [code, b] of state.boroughBounds.entries()) {
      if (!isBoundsValid(b)) continue;
      const midLon = (b.minLon + b.maxLon) / 2;
      const midLat = (b.minLat + b.maxLat) / 2;
      const [x, y] = proj.project(midLon, midLat);
      if (x < 18 || x > MAP_W - 18 || y < 16 || y > MAP_H - 12) continue;

      const txt = document.createElementNS(SVG_NS, 'text');
      txt.setAttribute('class', activeBorough && activeBorough !== code ? 'borough-label is-muted' : 'borough-label');
      txt.setAttribute('x', x.toFixed(1));
      txt.setAttribute('y', y.toFixed(1));
      txt.textContent = boroughName(code);
      labelFrag.appendChild(txt);
    }
    labelsG.appendChild(labelFrag);
  }

  function areaStatusSummary(rooms) {
    const counts = new Map();
    let latestDate = '';
    for (const r of rooms) {
      counts.set(r.status, (counts.get(r.status) || 0) + 1);
      if (r.date > latestDate) latestDate = r.date;
    }
    const keys = Array.from(counts.keys());
    const markerKind = keys.length === 1 ? keys[0] : 'mixed';
    const breakdownText = keys
      .map((k) => `${counts.get(k)} ${statusMeta(k).label}`)
      .join('; ');
    return { markerKind, counts, latestDate, breakdownText };
  }

  function buildMarkerShape(kind) {
    const shapeG = document.createElementNS(SVG_NS, 'g');
    shapeG.setAttribute('class', 'marker-shape');

    if (kind === 'with-table') {
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('r', '5.2');
      c.setAttribute('fill', '#1F6A4A');
      c.setAttribute('stroke', '#FCFBF8');
      c.setAttribute('stroke-width', '1.3');
      shapeG.appendChild(c);
    } else if (kind === 'no-table') {
      const p = document.createElementNS(SVG_NS, 'polygon');
      p.setAttribute('points', '0,-5.8 5.8,0 0,5.8 -5.8,0');
      p.setAttribute('fill', '#B85D19');
      p.setAttribute('stroke', '#FCFBF8');
      p.setAttribute('stroke-width', '1.25');
      shapeG.appendChild(p);
    } else if (kind === 'closed') {
      const r = document.createElementNS(SVG_NS, 'rect');
      r.setAttribute('x', '-4.7');
      r.setAttribute('y', '-4.7');
      r.setAttribute('width', '9.4');
      r.setAttribute('height', '9.4');
      r.setAttribute('rx', '1.2');
      r.setAttribute('fill', '#A63429');
      r.setAttribute('stroke', '#FCFBF8');
      r.setAttribute('stroke-width', '1.25');
      shapeG.appendChild(r);
    } else if (kind === 'unknown') {
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('r', '4.7');
      c.setAttribute('fill', '#FCFBF8');
      c.setAttribute('stroke', '#4D5E6B');
      c.setAttribute('stroke-width', '2.5');
      shapeG.appendChild(c);
    } else {
      // Mixed room records at the same inspection area.
      const base = document.createElementNS(SVG_NS, 'circle');
      base.setAttribute('r', '5.6');
      base.setAttribute('fill', '#C97A2B');
      base.setAttribute('stroke', '#FCFBF8');
      base.setAttribute('stroke-width', '1.3');
      const half = document.createElementNS(SVG_NS, 'path');
      half.setAttribute('d', 'M 0 -5.6 A 5.6 5.6 0 0 0 0 5.6 Z');
      half.setAttribute('fill', '#17322B');
      shapeG.appendChild(base);
      shapeG.appendChild(half);
    }

    return shapeG;
  }

  function renderMapMarkersAndSummary() {
    const g = el['map-markers'];
    g.innerHTML = '';
    const proj = state.projection || computeProjection(state.mapBounds);
    const selectedRoom = state.selectedRoomId ? state.roomsById.get(state.selectedRoomId) : null;
    const selectedAreaId = selectedRoom ? selectedRoom.areaId : null;

    const mapped = state.mappedFilteredAreas;
    el['map-empty-overlay'].hidden = mapped.length > 0;
    if (mapped.length === 0) {
      el['map-empty-text'].textContent = state.filteredRooms.length > 0
        ? 'Matching rooms have no matched map geometry; review them in the room list.'
        : 'No mapped inspection areas match the current filters.';
    }

    // Draw unselected first and selected last so the selected marker always sits on top.
    const ordered = mapped.slice().sort((a, b) => {
      if (a.id === selectedAreaId) return 1;
      if (b.id === selectedAreaId) return -1;
      return 0;
    });

    const frag = document.createDocumentFragment();
    for (const area of ordered) {
      const rooms = state.filteredRoomsByArea.get(area.id) || [];
      if (rooms.length === 0) continue;

      const [x, y] = proj.project(area.center[0], area.center[1]);
      if (x < -20 || x > MAP_W + 20 || y < -20 || y > MAP_H + 20) continue;

      const summary = areaStatusSummary(rooms);
      const isSelected = area.id === selectedAreaId;
      const hasShortlisted = rooms.some((r) => state.shortlist.has(r.id));

      // Markers are pointer/touch operable; keyboard users navigate via the equivalent room list.
      const markerG = document.createElementNS(SVG_NS, 'g');
      markerG.setAttribute('class', isSelected ? 'map-marker is-selected' : 'map-marker');
      markerG.setAttribute('transform', `translate(${x.toFixed(1)}, ${y.toFixed(1)})`);
      markerG.dataset.areaId = area.id;

      const statusText = summary.markerKind === 'mixed'
        ? `Mixed room records (${summary.breakdownText})`
        : statusMeta(summary.markerKind).label;

      const titleEl = document.createElementNS(SVG_NS, 'title');
      titleEl.textContent =
        `${area.name} (${boroughName(area.borough)}) \u2014 ${rooms.length} room${rooms.length === 1 ? '' : 's'}: ${statusText}. Latest: ${summary.latestDate}`;
      markerG.appendChild(titleEl);

      const hit = document.createElementNS(SVG_NS, 'circle');
      hit.setAttribute('class', 'marker-hit');
      hit.setAttribute('r', '10.5');
      markerG.appendChild(hit);

      if (isSelected) {
        const outerHalo = document.createElementNS(SVG_NS, 'circle');
        outerHalo.setAttribute('r', '11.5');
        outerHalo.setAttribute('fill', 'rgba(22, 48, 41, 0.14)');
        outerHalo.setAttribute('stroke', '#163029');
        outerHalo.setAttribute('stroke-width', '2.1');
        const innerHalo = document.createElementNS(SVG_NS, 'circle');
        innerHalo.setAttribute('r', '8.2');
        innerHalo.setAttribute('fill', '#FCFBF8');
        markerG.appendChild(outerHalo);
        markerG.appendChild(innerHalo);
      }

      if (hasShortlisted) {
        const listRing = document.createElementNS(SVG_NS, 'circle');
        listRing.setAttribute('r', isSelected ? '14' : '8.6');
        listRing.setAttribute('fill', 'none');
        listRing.setAttribute('stroke', '#163029');
        listRing.setAttribute('stroke-width', '1.6');
        listRing.setAttribute('stroke-dasharray', '2.5 2');
        markerG.appendChild(listRing);
      }

      markerG.appendChild(buildMarkerShape(summary.markerKind));

      markerG.addEventListener('click', (ev) => {
        if (state.dragMoved) return;
        ev.stopPropagation();
        selectArea(area.id);
      });
      markerG.addEventListener('pointerenter', (ev) => showTooltip(ev, area, rooms, statusText, summary.latestDate));
      markerG.addEventListener('pointermove', positionTooltip);
      markerG.addEventListener('pointerleave', hideTooltip);

      frag.appendChild(markerG);
    }
    g.appendChild(frag);

    updateMapSummaryText(selectedRoom);
  }

  function updateMapSummaryText(selectedRoom) {
    const mappedAreas = state.mappedFilteredAreas.length;
    const unmappedAreas = state.unmappedFilteredAreas.length;
    const boroughScope = state.filters.borough ? boroughName(state.filters.borough) : 'all boroughs';

    let mappedRooms = 0;
    for (const a of state.mappedFilteredAreas) {
      mappedRooms += (state.filteredRoomsByArea.get(a.id) || []).length;
    }
    let unmappedRooms = 0;
    for (const a of state.unmappedFilteredAreas) {
      unmappedRooms += (state.filteredRoomsByArea.get(a.id) || []).length;
    }

    const parts = [
      `Mapped: ${mappedAreas.toLocaleString()} inspection area${mappedAreas === 1 ? '' : 's'} (${mappedRooms.toLocaleString()} room${mappedRooms === 1 ? '' : 's'}) in ${boroughScope}.`,
    ];

    if (unmappedAreas > 0) {
      parts.push(
        `Unmapped: ${unmappedAreas.toLocaleString()} area${unmappedAreas === 1 ? '' : 's'} (${unmappedRooms.toLocaleString()} room${unmappedRooms === 1 ? '' : 's'}) available in the room list.`
      );
    }

    if (selectedRoom) {
      const selArea = state.areasById.get(selectedRoom.areaId);
      const mappedNote = hasValidCenter(selArea) ? 'highlighted on map' : 'no matched map geometry';
      parts.push(
        `Selected: ${selArea ? selArea.name : selectedRoom.areaId} (Room ${selectedRoom.room}, ${statusMeta(selectedRoom.status).label}, ${mappedNote}).`
      );
    }

    el['map-summary-text'].textContent = parts.join(' ');
  }

  function showTooltip(ev, area, rooms, statusText, latestDate) {
    const tt = el['map-tooltip'];
    tt.innerHTML = '';
    const strong = document.createElement('strong');
    strong.textContent = area.name;
    const line1 = document.createElement('div');
    line1.className = 'tt-meta';
    line1.textContent = `${boroughName(area.borough)} \u00b7 ${rooms.length} matching room${rooms.length === 1 ? '' : 's'}`;
    const line2 = document.createElement('div');
    line2.textContent = statusText;
    const line3 = document.createElement('div');
    line3.className = 'tt-meta';
    line3.textContent = `Latest observation: ${latestDate}`;

    tt.appendChild(strong);
    tt.appendChild(line1);
    tt.appendChild(line2);
    tt.appendChild(line3);
    tt.hidden = false;
    positionTooltip(ev);
  }

  function positionTooltip(ev) {
    const tt = el['map-tooltip'];
    if (tt.hidden) return;
    const stageRect = el['map-stage'].getBoundingClientRect();
    const x = ev.clientX - stageRect.left + 12;
    const y = ev.clientY - stageRect.top + 12;
    const maxX = Math.max(8, stageRect.width - tt.offsetWidth - 10);
    const maxY = Math.max(8, stageRect.height - tt.offsetHeight - 10);
    tt.style.left = `${Math.min(x, maxX)}px`;
    tt.style.top = `${Math.min(y, maxY)}px`;
  }

  function hideTooltip() {
    el['map-tooltip'].hidden = true;
  }

  /* ---------- Rendering: Room Detail Panel ---------- */

  function renderDetail() {
    const room = state.selectedRoomId ? state.roomsById.get(state.selectedRoomId) : null;
    if (!room) {
      el['detail-empty'].hidden = false;
      el['detail-content'].hidden = true;
      return;
    }

    el['detail-empty'].hidden = true;
    el['detail-content'].hidden = false;

    const area = state.areasById.get(room.areaId);
    const ageAsOf = state.filters.ageAsOf || getLocalTodayIso();
    const isListed = state.shortlist.has(room.id);

    const kickerParts = [boroughName(room.borough)];
    if (area && area.park && area.park.toLowerCase() !== area.name.toLowerCase()) {
      kickerParts.push(area.park);
    }
    el['detail-borough-line'].textContent = kickerParts.join(' \u00b7 ');
    el['detail-area-name'].textContent = area ? area.name : room.areaId;
    el['detail-location-line'].textContent = area && area.location
      ? area.location
      : 'Street location not recorded for this inspection area.';

    const listBtn = el['detail-shortlist-btn'];
    listBtn.textContent = isListed ? 'Remove from checklist' : 'Add to checklist';
    listBtn.className = isListed ? 'btn btn-secondary' : 'btn btn-primary';
    listBtn.setAttribute('aria-pressed', isListed ? 'true' : 'false');

    // Area sibling rooms switcher (all rooms at this inspection area).
    const allSiblings = state.roomsByArea.get(room.areaId) || [room];
    if (allSiblings.length > 1) {
      el['detail-siblings-bar'].hidden = false;
      const sibWrap = el['detail-siblings-list'];
      sibWrap.innerHTML = '';
      const activeIds = new Set((state.filteredRoomsByArea.get(room.areaId) || []).map((r) => r.id));

      for (const sib of allSiblings) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = sib.id === room.id ? 'sibling-btn is-current' : 'sibling-btn';
        const stPrefix = sib.station ? `St ${sib.station} \u00b7 ` : '';
        const filterSuffix = activeIds.has(sib.id) ? '' : ' (filtered out)';
        btn.textContent = `${stPrefix}${sib.room || sib.id}${filterSuffix}`;
        btn.setAttribute('aria-current', sib.id === room.id ? 'true' : 'false');
        btn.addEventListener('click', () => {
          const focused = document.activeElement === btn;
          selectRoom(sib.id, { scrollList: true });
          if (focused) sibWrap.querySelector('.is-current').focus({ preventScroll: true });
        });
        sibWrap.appendChild(btn);
      }
    } else {
      el['detail-siblings-bar'].hidden = true;
    }

    // Status & observation age.
    const meta = statusMeta(room.status);
    el['detail-status-tag'].className = `status-tag ${meta.cls}`;
    el['detail-status-tag'].innerHTML = '';
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    dot.setAttribute('aria-hidden', 'true');
    el['detail-status-tag'].appendChild(dot);
    el['detail-status-tag'].appendChild(document.createTextNode(meta.label));
    el['detail-age-note'].textContent = formatAgePhrase(room.date, ageAsOf);

    // Core factual fields.
    el['detail-latest-date'].textContent = room.date || 'Not recorded';
    el['detail-tables'].textContent = formatTables(room.tables);
    el['detail-station-room'].textContent =
      `Station ${room.station || '\u2014'} / Room ${room.room || '\u2014'}`;
    el['detail-inspection-id'].textContent = room.inspectionId || 'Not recorded';
    el['detail-area-id'].textContent = room.areaId;
    el['detail-geometry'].textContent = hasValidCenter(area)
      ? `Area center ${area.center[1].toFixed(4)}, ${area.center[0].toFixed(4)}`
      : 'No matched map geometry (findable in list)';

    // Configurable factual verification triggers.
    el['detail-threshold-select'].value = String(state.flagThresholdDays);
    const reasons = computeFactualReasons(room, area, ageAsOf, state.flagThresholdDays);
    const reasonsUl = el['detail-reasons-list'];
    reasonsUl.innerHTML = '';
    for (const rText of reasons) {
      const li = document.createElement('li');
      li.textContent = rText;
      reasonsUl.appendChild(li);
    }

    // History transition & visit table (newest first).
    el['detail-history-count'].textContent =
      `${room.history.length} visit${room.history.length === 1 ? '' : 's'}`;
    el['detail-transition-summary'].textContent = summarizeHistoryTransition(room.history, false);

    const tbody = el['detail-history-body'];
    tbody.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (let i = 0; i < room.history.length; i++) {
      const entry = room.history[i];
      const prior = room.history[i + 1] || null;
      const tr = document.createElement('tr');

      const tdDate = document.createElement('td');
      tdDate.className = 'mono';
      tdDate.textContent = entry.date || '\u2014';

      const tdStatus = document.createElement('td');
      tdStatus.appendChild(createStatusTag(entry.status));
      if (prior && (prior.status !== entry.status || prior.tables !== entry.tables)) {
        const diffNotes = [];
        if (prior.status !== entry.status) {
          diffNotes.push(`from ${statusMeta(prior.status).label}`);
        }
        if (prior.tables !== entry.tables) {
          diffNotes.push(`tables ${formatTables(prior.tables)} \u2192 ${formatTables(entry.tables)}`);
        }
        const note = document.createElement('span');
        note.className = 'history-change-note';
        note.textContent = `Changed (${diffNotes.join('; ')})`;
        tdStatus.appendChild(note);
      }

      const tdTables = document.createElement('td');
      tdTables.className = 'mono';
      tdTables.textContent = formatTables(entry.tables);

      const tdInsp = document.createElement('td');
      tdInsp.className = 'mono';
      tdInsp.textContent = entry.inspectionId || '\u2014';

      tr.appendChild(tdDate);
      tr.appendChild(tdStatus);
      tr.appendChild(tdTables);
      tr.appendChild(tdInsp);
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  }

  /* ---------- Checklist / Shortlist & CSV Export ---------- */

  function getShortlistRooms() {
    const rooms = [];
    for (const id of state.shortlist) {
      const r = state.roomsById.get(id);
      if (r) rooms.push(r);
    }
    rooms.sort((a, b) => {
      const areaA = state.areasById.get(a.areaId);
      const areaB = state.areasById.get(b.areaId);
      const bCmp = boroughName(a.borough).localeCompare(boroughName(b.borough));
      if (bCmp !== 0) return bCmp;
      const nCmp = (areaA ? areaA.name : a.areaId).localeCompare(
        areaB ? areaB.name : b.areaId,
        undefined,
        { sensitivity: 'base', numeric: true }
      );
      if (nCmp !== 0) return nCmp;
      return a.room.localeCompare(b.room, undefined, { numeric: true });
    });
    return rooms;
  }

  function toggleShortlist(roomId) {
    const room = state.roomsById.get(roomId);
    if (!room) return;
    const area = state.areasById.get(room.areaId);
    const label = `${area ? area.name : room.areaId} ${room.room}`.trim();

    if (state.shortlist.has(roomId)) {
      state.shortlist.delete(roomId);
      announce(`Removed ${label} from field checklist. ${state.shortlist.size} remaining.`);
    } else {
      state.shortlist.add(roomId);
      announce(`Added ${label} to field checklist. ${state.shortlist.size} listed.`);
    }
    saveShortlist();

    if (state.filters.shortlistOnly) {
      applyFilters({ preserveSelection: true });
    } else {
      renderShortlistUi();
      renderResultsStrip();
      renderRoomList();
      renderMapMarkersAndSummary();
      renderDetail();
    }
  }

  function addAllMatchingToShortlist() {
    let added = 0;
    for (const r of state.filteredRooms) {
      if (!state.shortlist.has(r.id)) {
        state.shortlist.add(r.id);
        added += 1;
      }
    }
    if (added === 0) return;
    saveShortlist();
    renderShortlistUi();
    renderResultsStrip();
    renderRoomList();
    renderMapMarkersAndSummary();
    renderDetail();
    announce(`Added ${added.toLocaleString()} rooms to field checklist. Total ${state.shortlist.size.toLocaleString()} rooms.`);
  }

  function clearShortlist() {
    if (state.shortlist.size === 0) return;
    state.shortlist.clear();
    saveShortlist();
    if (state.filters.shortlistOnly) {
      applyFilters({ preserveSelection: false });
    } else {
      renderShortlistUi();
      renderResultsStrip();
      renderRoomList();
      renderMapMarkersAndSummary();
      renderDetail();
    }
    announce('Cleared all rooms from field checklist.');
  }

  function renderShortlistUi() {
    const rooms = getShortlistRooms();
    const count = rooms.length;
    el['header-shortlist-count'].textContent = count.toLocaleString();
    el['header-export-btn'].disabled = count === 0;
    el['header-export-btn'].textContent = count > 0
      ? `Export checklist CSV (${count.toLocaleString()})`
      : 'Export checklist CSV';

    el['drawer-export-btn'].disabled = count === 0;
    el['drawer-export-btn'].textContent = count > 0
      ? `Download CSV (${count.toLocaleString()} room${count === 1 ? '' : 's'})`
      : 'Download CSV';
    el['drawer-clear-btn'].disabled = count === 0;

    let unmappedCount = 0;
    const byStatus = new Map();
    for (const r of rooms) {
      byStatus.set(r.status, (byStatus.get(r.status) || 0) + 1);
      if (!hasValidCenter(state.areasById.get(r.areaId))) unmappedCount += 1;
    }

    el['drawer-summary-text'].textContent = count === 0
      ? '0 rooms selected'
      : `${count.toLocaleString()} room${count === 1 ? '' : 's'} selected${unmappedCount > 0 ? ` (${unmappedCount} without map geometry)` : ''}`;

    const breakdownEl = el['drawer-status-breakdown'];
    const listEl = el['drawer-list'];
    const emptyEl = el['drawer-empty'];

    if (count === 0) {
      breakdownEl.hidden = true;
      listEl.hidden = true;
      emptyEl.hidden = false;
      listEl.innerHTML = '';
      return;
    }

    breakdownEl.hidden = false;
    breakdownEl.innerHTML = '';
    for (const key of ['with-table', 'no-table', 'closed', 'unknown']) {
      const n = byStatus.get(key) || 0;
      if (n === 0) continue;
      const span = document.createElement('span');
      span.textContent = `${statusMeta(key).label}: ${n}`;
      breakdownEl.appendChild(span);
    }

    emptyEl.hidden = true;
    listEl.hidden = false;
    listEl.innerHTML = '';
    const frag = document.createDocumentFragment();

    for (const room of rooms) {
      const area = state.areasById.get(room.areaId);
      const item = document.createElement('div');
      item.className = 'drawer-item';

      const info = document.createElement('div');
      info.className = 'drawer-item-info';

      const titleBtn = document.createElement('button');
      titleBtn.type = 'button';
      titleBtn.className = 'drawer-item-title';
      titleBtn.textContent = `${area ? area.name : room.areaId} \u2014 Room ${room.room || room.id}`;
      titleBtn.addEventListener('click', () => {
        closeChecklistDrawer();
        selectRoom(room.id, { scrollList: true });
      });

      const sub = document.createElement('div');
      sub.className = 'drawer-item-sub';
      sub.textContent = `${boroughName(room.borough)} \u00b7 Station ${room.station || '\u2014'} \u00b7 ${room.date} \u00b7 Tables: ${formatTables(room.tables)}`;

      const statusWrap = document.createElement('div');
      statusWrap.appendChild(createStatusTag(room.status));

      info.appendChild(titleBtn);
      info.appendChild(sub);
      info.appendChild(statusWrap);

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn btn-ghost';
      rmBtn.textContent = 'Remove';
      rmBtn.setAttribute('aria-label', `Remove ${area ? area.name : room.areaId} Room ${room.room} from checklist`);
      rmBtn.addEventListener('click', () => {
        const focused = document.activeElement === rmBtn;
        toggleShortlist(room.id);
        if (focused) (listEl.querySelector('.drawer-item .btn') || el['close-checklist-btn']).focus();
      });

      item.appendChild(info);
      item.appendChild(rmBtn);
      frag.appendChild(item);
    }

    listEl.appendChild(frag);
  }

  function openChecklistDrawer() {
    state.lastDrawerTrigger = document.activeElement;
    el['checklist-backdrop'].hidden = false;
    el['checklist-drawer'].hidden = false;
    el['open-checklist-btn'].setAttribute('aria-expanded', 'true');
    el['app-shell'].inert = true;
    el['close-checklist-btn'].focus();
  }

  function closeChecklistDrawer() {
    if (el['checklist-drawer'].hidden) return;
    el['checklist-backdrop'].hidden = true;
    el['checklist-drawer'].hidden = true;
    el['app-shell'].inert = false;
    el['open-checklist-btn'].setAttribute('aria-expanded', 'false');
    if (state.lastDrawerTrigger && typeof state.lastDrawerTrigger.focus === 'function') {
      state.lastDrawerTrigger.focus();
    }
  }

  function csvCell(value) {
    let str = value === null || value === undefined ? '' : String(value);
    // Prevent spreadsheet formula interpretation from untrusted source fields.
    if (/^[\t\r\n ]*[=+\-@]|^[\t\r]/.test(str)) {
      str = `'${str}`;
    }
    if (/[",\r\n]|^\s|\s$/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function buildChecklistCsv(rooms) {
    const ageAsOf = state.filters.ageAsOf || getLocalTodayIso();
    const headers = [
      'Recorded_Room_ID',
      'Recorded_Area_ID',
      'Recorded_Borough',
      'Recorded_Area_Name',
      'Recorded_Park',
      'Recorded_Location',
      'Recorded_Geometry_Status',
      'Recorded_Inspection_Area_Lat_Lon',
      'Recorded_Station',
      'Recorded_Room',
      'Recorded_Latest_Date',
      'Reference_Age_As_Of',
      'Recorded_Days_Before_Ref',
      'Recorded_Status',
      'Recorded_Tables',
      'Recorded_Inspection_ID',
      'Recorded_Visit_Count',
      'Recorded_History_Transition',
      'Recorded_Verification_Triggers',
      'Field_Visit_Date',
      'Field_Door_Status',
      'Field_Actual_Table_Count',
      'Field_Notes',
    ];

    const lines = [headers.map(csvCell).join(',')];

    for (const room of rooms) {
      const area = state.areasById.get(room.areaId);
      const mapped = hasValidCenter(area);
      const days = daysBetween(room.date, ageAsOf);
      const transition = summarizeHistoryTransition(room.history, true);
      const triggers = computeFactualReasons(room, area, ageAsOf, state.flagThresholdDays)
        .map((s) => s.replace(/\u2192/g, '->'))
        .join(' | ');

      const row = [
        room.id,
        room.areaId,
        boroughName(room.borough),
        area ? area.name : room.areaId,
        area ? area.park : '',
        area ? area.location : '',
        mapped ? 'Mapped area' : 'No matched geometry',
        mapped ? `${area.center[1].toFixed(5)}, ${area.center[0].toFixed(5)}` : '',
        room.station,
        room.room,
        room.date,
        ageAsOf,
        days === null ? '' : String(days),
        statusMeta(room.status).label,
        room.tables ?? '',
        room.inspectionId,
        String(room.history.length),
        transition,
        triggers,
        '', // Field_Visit_Date (blank for on-site verification)
        '', // Field_Door_Status (blank for on-site verification)
        '', // Field_Actual_Table_Count (blank for on-site verification)
        '', // Field_Notes (blank for on-site verification)
      ];
      lines.push(row.map(csvCell).join(','));
    }

    return `${lines.join('\r\n')}\r\n`;
  }

  function downloadChecklistCsv() {
    const rooms = getShortlistRooms();
    if (rooms.length === 0) return;

    const csv = buildChecklistCsv(rooms);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const stamp = state.filters.ageAsOf || getLocalTodayIso();
    const link = document.createElement('a');
    link.href = url;
    link.download = `parkcare-audit-checklist-${stamp}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    announce(`Downloaded CSV field checklist for ${rooms.length.toLocaleString()} rooms.`);
  }

  /* ---------- Orchestration & Events ---------- */

  function renderAll() {
    renderShortlistUi();
    renderResultsStrip();
    renderRoomList();
    renderMap();
    renderDetail();
  }

  function resetAllFilters() {
    state.filters.search = '';
    state.filters.borough = '';
    state.filters.status = '';
    state.filters.olderThanDays = '';
    state.filters.ageAsOf = getLocalTodayIso();
    state.filters.sort = 'name';
    state.filters.shortlistOnly = false;
    state.flagThresholdDays = 365;

    el['filter-search'].value = '';
    el['filter-borough'].value = '';
    el['filter-status'].value = '';
    el['filter-age'].value = '';
    el['age-as-of'].value = state.filters.ageAsOf;
    el['filter-sort'].value = 'name';
    el['filter-shortlist-only'].checked = false;
    el['detail-threshold-select'].value = '365';

    applyFilters({ fitBorough: true, preserveSelection: false });
    announce('Filters reset to all recorded rooms.');
  }

  function bindMapPanZoom() {
    const svg = el['nyc-map'];

    svg.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      state.dragging = true;
      state.dragMoved = false;
      state.dragStart = { x: ev.clientX, y: ev.clientY };
      state.dragStartBounds = { ...state.mapBounds };
    });

    window.addEventListener('pointermove', (ev) => {
      if (!state.dragging || !state.projection || !state.dragStart) return;
      const dx = ev.clientX - state.dragStart.x;
      const dy = ev.clientY - state.dragStart.y;
      if (!state.dragMoved && Math.hypot(dx, dy) < 5) return;

      state.dragMoved = true;
      svg.classList.add('is-dragging');
      hideTooltip();

      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const svgDx = (dx / rect.width) * MAP_W;
      const svgDy = (dy / rect.height) * MAP_H;
      const dLon = -svgDx / (state.projection.cosLat * state.projection.scale);
      const dLat = svgDy / state.projection.scale;

      state.mapBounds = {
        minLon: state.dragStartBounds.minLon + dLon,
        maxLon: state.dragStartBounds.maxLon + dLon,
        minLat: state.dragStartBounds.minLat + dLat,
        maxLat: state.dragStartBounds.maxLat + dLat,
      };
      renderMap();
    });

    window.addEventListener('pointerup', () => {
      if (!state.dragging) return;
      state.dragging = false;
      svg.classList.remove('is-dragging');
      setTimeout(() => {
        state.dragMoved = false;
      }, 0);
    });
  }

  function bindEvents() {
    el['filter-form'].addEventListener('submit', (ev) => ev.preventDefault());

    el['filter-search'].addEventListener('input', (ev) => {
      state.filters.search = ev.target.value;
      applyFilters({ preserveSelection: true });
    });

    el['filter-borough'].addEventListener('change', (ev) => {
      state.filters.borough = ev.target.value;
      applyFilters({ fitBorough: true, preserveSelection: true });
    });

    el['filter-status'].addEventListener('change', (ev) => {
      state.filters.status = ev.target.value;
      applyFilters({ preserveSelection: true });
    });

    el['filter-age'].addEventListener('change', (ev) => {
      state.filters.olderThanDays = ev.target.value;
      if (ev.target.value) {
        state.flagThresholdDays = Number(ev.target.value);
        el['detail-threshold-select'].value = ev.target.value;
      }
      applyFilters({ preserveSelection: true });
    });

    el['age-as-of'].addEventListener('change', (ev) => {
      state.filters.ageAsOf = ev.target.value || getLocalTodayIso();
      if (!ev.target.value) el['age-as-of'].value = state.filters.ageAsOf;
      applyFilters({ preserveSelection: true });
    });

    el['reset-today-btn'].addEventListener('click', () => {
      state.filters.ageAsOf = getLocalTodayIso();
      el['age-as-of'].value = state.filters.ageAsOf;
      applyFilters({ preserveSelection: true });
    });

    el['filter-sort'].addEventListener('change', (ev) => {
      state.filters.sort = ev.target.value;
      applyFilters({ preserveSelection: true });
    });

    el['filter-shortlist-only'].addEventListener('change', (ev) => {
      state.filters.shortlistOnly = ev.target.checked;
      applyFilters({ preserveSelection: true });
    });

    el['reset-filters-btn'].addEventListener('click', resetAllFilters);
    el['empty-reset-btn'].addEventListener('click', resetAllFilters);

    el['empty-clear-search-btn'].addEventListener('click', () => {
      state.filters.search = '';
      el['filter-search'].value = '';
      applyFilters({ preserveSelection: false });
      el['filter-search'].focus();
    });

    el['empty-clear-age-btn'].addEventListener('click', () => {
      state.filters.olderThanDays = '';
      el['filter-age'].value = '';
      applyFilters({ preserveSelection: false });
    });

    const goPrev = () => {
      if (state.currentPage <= 1) return;
      state.currentPage -= 1;
      renderRoomList();
      el['room-list-container'].scrollTop = 0;
    };
    const goNext = () => {
      const totalPages = Math.max(1, Math.ceil(state.filteredRooms.length / PAGE_SIZE));
      if (state.currentPage >= totalPages) return;
      state.currentPage += 1;
      renderRoomList();
      el['room-list-container'].scrollTop = 0;
    };
    el['page-prev-btn'].addEventListener('click', goPrev);
    el['page-next-btn'].addEventListener('click', goNext);
    el['page-prev-bottom-btn'].addEventListener('click', goPrev);
    el['page-next-bottom-btn'].addEventListener('click', goNext);

    el['map-zoom-in'].addEventListener('click', () => zoomMap(0.68));
    el['map-zoom-out'].addEventListener('click', () => zoomMap(1.45));
    el['map-fit-matching'].addEventListener('click', () => {
      fitBoundsToMatchingAreas();
      renderMap();
      if (state.mappedFilteredAreas.length > 0) {
        announce(`Map zoomed to ${state.mappedFilteredAreas.length} matching inspection areas.`);
      }
    });
    el['map-reset-view'].addEventListener('click', () => {
      state.mapBounds = { ...state.fullBounds };
      renderMap();
      announce('Map reset to all NYC boroughs.');
    });

    el['detail-shortlist-btn'].addEventListener('click', () => {
      if (state.selectedRoomId) toggleShortlist(state.selectedRoomId);
    });

    el['detail-threshold-select'].addEventListener('change', (ev) => {
      state.flagThresholdDays = Number(ev.target.value) || 365;
      renderDetail();
    });

    el['add-matching-btn'].addEventListener('click', addAllMatchingToShortlist);
    el['header-export-btn'].addEventListener('click', downloadChecklistCsv);
    el['drawer-export-btn'].addEventListener('click', downloadChecklistCsv);
    el['drawer-clear-btn'].addEventListener('click', clearShortlist);

    el['open-checklist-btn'].addEventListener('click', openChecklistDrawer);
    el['close-checklist-btn'].addEventListener('click', closeChecklistDrawer);
    el['checklist-backdrop'].addEventListener('click', closeChecklistDrawer);

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !el['checklist-drawer'].hidden) {
        closeChecklistDrawer();
      }
    });

    el['retry-load-btn'].addEventListener('click', loadData);
    bindMapPanZoom();
  }

  async function loadData() {
    el['status-banner'].hidden = false;
    el['error-banner'].hidden = true;
    el['main-workspace'].hidden = true;

    try {
      const response = await fetch('./data.json', { cache: 'no-cache' });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText || ''}`.trim());
      }
      const raw = await response.json();
      ingestData(raw);

      el['status-banner'].hidden = true;
      el['error-banner'].hidden = true;
      el['main-workspace'].hidden = false;

      applyFilters({ fitBorough: true, preserveSelection: false });
    } catch (err) {
      el['status-banner'].hidden = true;
      el['main-workspace'].hidden = true;
      el['error-banner'].hidden = false;
      const msg = err instanceof Error ? err.message : String(err);
      el['error-detail'].textContent = `Could not load ./data.json (${msg}).`;
      el['dataset-meta'].textContent = 'Inspection data unavailable.';
    }
  }

  function init() {
    cacheElements();
    el['age-as-of'].value = state.filters.ageAsOf;
    bindEvents();
    loadData();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
