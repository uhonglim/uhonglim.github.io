"use strict";

window.MetroPlanner = (() => {
  const rad = Math.PI / 180;
  const radiusKm = 6371.0088;

  function kmBetween(a, b) {
    const dx = (b[0] - a[0]) * rad;
    const dy = (b[1] - a[1]) * rad;
    const h =
      Math.sin(dy / 2) ** 2 +
      Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dx / 2) ** 2;
    return 2 * radiusKm * Math.asin(Math.sqrt(Math.min(1, h)));
  }

  function isPoint(p) {
    return Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  }

  function pathLength(path) {
    let km = 0;
    for (let i = 1; i < path.length; i++) km += kmBetween(path[i - 1], path[i]);
    return km;
  }

  function endpointError(path, from, to) {
    const start = path[0],
      end = path[path.length - 1];
    return Math.min(
      Math.max(kmBetween(start, from), kmBetween(end, to)),
      Math.max(kmBetween(end, from), kmBetween(start, to)),
    );
  }

  // Also accept a whole-line polyline or consecutive sections split away from stations.
  function chainage(sections, stops) {
    const pieces = [];
    let last;
    let length = 0;
    function append(point, joiningSection) {
      if (last) {
        const km = kmBetween(last, point);
        if (km > 0) {
          pieces.push({
            a: last,
            b: point,
            start: length,
            end: length + km,
            bridge: joiningSection && km > 0.03,
          });
          length += km;
        }
      }
      last = point;
    }
    for (const path of sections) {
      if (path.length < 2) continue;
      const anchor = last || stops[0];
      const backwards =
        kmBetween(anchor, path.at(-1)) < kmBetween(anchor, path[0]);
      const ordered = backwards ? path.slice().reverse() : path;
      ordered.forEach((point, i) => append(point, i === 0));
    }

    function nearest(stop, minKm) {
      const xScale = Math.cos(stop[1] * rad);
      let best;
      for (const piece of pieces) {
        if (piece.end < minKm) continue;
        const dx = (piece.b[0] - piece.a[0]) * xScale;
        const dy = piece.b[1] - piece.a[1];
        const x = (stop[0] - piece.a[0]) * xScale;
        const y = stop[1] - piece.a[1];
        const minT = Math.max(
          0,
          (minKm - piece.start) / (piece.end - piece.start),
        );
        const t = Math.min(
          1,
          Math.max(minT, (x * dx + y * dy) / (dx * dx + dy * dy)),
        );
        const error = (x - t * dx) ** 2 + (y - t * dy) ** 2;
        if (!best || error < best.error) {
          best = {
            km: piece.start + t * (piece.end - piece.start),
            error,
            offsetKm: Math.sqrt(error) * rad * radiusKm,
          };
        }
      }
      return best;
    }

    let minKm = 0;
    const projected = stops.map((stop, i) => {
      // The end of a loop may have the same coordinates as its beginning.
      if (i === stops.length - 1 && last && kmBetween(stop, last) < 0.03) {
        return { km: length, offsetKm: kmBetween(stop, last) };
      }
      const p = nearest(stop, minKm);
      if (p) minKm = p.km;
      return p;
    });
    return stops.slice(1).map((stop, i) => {
      const a = projected[i],
        b = projected[i + 1];
      if (!a || !b || a.offsetKm > 0.25 || b.offsetKm > 0.25 || b.km <= a.km) {
        return { km: kmBetween(stops[i], stop), approximate: true };
      }
      return {
        km: b.km - a.km,
        approximate: pieces.some(
          (p) => p.bridge && p.end > a.km && p.start < b.km,
        ),
      };
    });
  }

  function distances(line, stops) {
    const raw = Array.isArray(line.segments) ? line.segments : [];
    const sections = (isPoint(raw[0]) ? [raw] : raw).map((path) =>
      Array.isArray(path) && path.every(isPoint) ? path : [],
    );
    if (
      sections.length === stops.length - 1 &&
      sections.every(
        (path, i) =>
          path.length < 2 || endpointError(path, stops[i], stops[i + 1]) < 0.1,
      )
    ) {
      return sections.map((path, i) =>
        path.length >= 2
          ? { km: pathLength(path), approximate: false }
          : { km: kmBetween(stops[i], stops[i + 1]), approximate: true },
      );
    }
    return chainage(sections, stops);
  }

  // Integer micrometres allow exact comparisons and reproducible ties.
  const distanceUnits = km => Math.round(km * 1e9);
  const transferPenaltyKm = 3;
  const transferPenaltyUnits = distanceUnits(transferPenaltyKm);

  function compare(a, b, preference) {
    const distance = a.units - b.units;
    const changes = a.changes - b.changes;
    if (preference === "balanced") return distance + changes * transferPenaltyUnits || changes;
    return preference === "transfers" ? changes || distance : distance || changes;
  }

  function itinerary(last, labels, preference, backward) {
    const path = [];
    for (let state = last; labels.get(state).prev; state = labels.get(state).prev) {
      const { prev, edge } = labels.get(state);
      if (backward) path.push({ from: state, to: prev, edge });
      else path.push({ from: prev, to: state, edge });
    }
    if (!backward) path.reverse();

    const legs = [];
    const transferWalks = [];
    let approximate = false;
    let stopCount = 0;
    for (const { from, to, edge } of path) {
      if (edge.transfer) {
        transferWalks.push({
          stationId: from.id,
          fromLineId: from.lineId,
          toLineId: to.lineId,
          km: edge.km,
          horizontalKm: edge.horizontalKm,
          levelDifferenceM: edge.levelDifferenceM,
          basis: edge.levelDifferenceM !== null ? "platform-spatial-lower-bound" :
            edge.km > 0 ? "platform-straight-line" : "unmapped",
        });
        continue;
      }

      let leg = legs.at(-1);
      if (!leg || leg.lineId !== from.lineId) {
        leg = { lineId: from.lineId, from: from.id, to: from.id, stops: [from.id], km: 0 };
        legs.push(leg);
      }
      leg.to = to.id;
      leg.stops.push(to.id);
      leg.km += edge.km;
      stopCount++;
      approximate ||= edge.approximate;
    }
    const km = legs.reduce((sum, leg) => sum + leg.km, 0);
    const walkKm = transferWalks.reduce((sum, walk) => sum + walk.km, 0);
    return {
      preference, legs,
      transfers: transferWalks.map((transfer) => transfer.stationId),
      transferWalks,
      transferCount: transferWalks.length,
      stopCount,
      km, walkKm, totalKm: km + walkKm,
      walkBasis: transferWalks.some(walk => walk.levelDifferenceM !== null) ? "platform-spatial-lower-bound" :
        transferWalks.length ? "platform-straight-line" : "none",
      // This dataset has platform points but no surveyed station passages.
      knownWalkKm: transferWalks.length ? null : 0,
      approximate,
    };
  }

  // Earlier atlases contain only rail and omit mode fields.
  const railTypes = new Set([
    "metro", "subway", "metrorail", "rapidtransit", "urbanrail",
    "regional", "regionalrail", "regionalrailway", "regionaltrain",
    "rail", "railway", "train", "commuterrail", "commuterrailway",
    "地铁", "地鐵", "区域铁路", "區域鐵路", "铁路", "鐵路",
    "市域铁路", "市域鐵路", "市域贯通", "市域貫通", "城际铁路", "城際鐵路",
  ]);

  const modeKey = value => String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, "");

  function isRailService(line) {
    const mode = modeKey(line.mode);
    // serviceType is the transport category; mode can also be a passenger-facing instruction.
    // An explicitly road-based or water-based service must never enter the rail graph.
    if (/^(road|car|van|truck|boat|walk|walking|bike|公路|步行)$/.test(mode) ||
        /bus|coach|taxi|ferry|公交|公車|公车|巴士|汽车|汽車|轮渡|輪渡|渡轮|渡輪/.test(mode)) return false;
    const category = modeKey(line.serviceType) || mode;
    return !category || railTypes.has(category);
  }

  function create(network) {
    const atStation = new Map();
    const services = new Map(network.lines.map(line => [line.id, line]));
    function stateFor(id, lineId, platform) {
      if (!atStation.has(id)) atStation.set(id, new Map());
      const lines = atStation.get(id);
      if (!lines.has(lineId)) {
        lines.set(lineId, { id, lineId, platform, adjacent: [] });
      }
      return lines.get(lineId);
    }
    for (const line of network.lines) {
      if (!isRailService(line)) continue;
      if (line.stations.length === 0) continue;
      const stops = line.stations.map((id) => {
        const stop = network.stations[id];
        const anchor = line.platformAnchors?.[id];
        return stop && (isPoint(anchor) ? anchor : [stop.lon, stop.lat]);
      });
      if (!stops.every(isPoint)) continue;
      const states = line.stations.map((id, i) => stateFor(id, line.id, stops[i]));
      const intervals = distances(line, stops);
      intervals.forEach((edge, i) => {
        const units = distanceUnits(edge.km);
        states[i].adjacent.push({ ...edge, units, to: states[i + 1] });
        states[i + 1].adjacent.push({ ...edge, units, to: states[i] });
      });
    }

    // Only explicitly shared station IDs support transfers. Nearby stations or
    // identical names do not imply a passenger passage between different IDs.
    for (const lines of atStation.values()) {
      const platforms = [...lines.values()];
      // A passenger who changes service must ride it before claiming another
      // transfer. This also prevents detours via an unmeasured third platform.
      const boarded = platforms.map(platform => ({ ...platform, adjacent: [...platform.adjacent] }));
      for (let i = 0; i < platforms.length; i++) {
        for (let j = i + 1; j < platforms.length; j++) {
          const from = platforms[i], to = platforms[j];
          const fromLevel = services.get(from.lineId).independentTerminalLevels?.[from.id];
          const toLevel = services.get(to.lineId).independentTerminalLevels?.[to.id];
          const connection = fromLevel?.throughLine === to.lineId ? fromLevel :
            toLevel?.throughLine === from.lineId ? toLevel : null;
          const levelDifferenceM = Number.isFinite(connection?.relativeRailLevelM)
            ? Math.abs(connection.relativeRailLevelM) : null;
          const horizontalKm = kmBetween(from.platform, to.platform);
          const km = Math.hypot(horizontalKm, (levelDifferenceM ?? 0) / 1000);
          const edge = { km, horizontalKm, levelDifferenceM, units: Math.ceil(km * 1e9), transfer: true };
          from.adjacent.push({ ...edge, to: boarded[j] });
          to.adjacent.push({ ...edge, to: boarded[i] });
        }
      }
    }

    function find(startId, endId, preference = "distance") {
      if (!atStation.has(startId) || !atStation.has(endId)) return null;
      if (preference !== "transfers" && preference !== "balanced") preference = "distance";
      // This graph is bidirectional. Resolve equally good itineraries once in
      // a stable orientation so reversing a query reverses the actual stops.
      const backward = startId > endId;
      const origin = backward ? endId : startId;
      const destination = backward ? startId : endId;
      const labels = new Map();
      const frontier = new Set(atStation.get(origin).values());
      for (const state of frontier) labels.set(state, { changes: 0, units: 0 });
      // Boarding the first service and alighting at the destination are free.
      // All objectives use non-negative rail and same-station transfer edges.
      while (frontier.size) {
        let current;
        for (const state of frontier) {
          if (!current || compare(labels.get(state), labels.get(current), preference) < 0) current = state;
        }
        frontier.delete(current);
        if (current.id === destination) return itinerary(current, labels, preference, backward);
        const currentCost = labels.get(current);
        for (const edge of current.adjacent) {
          const next = {
            changes: currentCost.changes + (edge.transfer ? 1 : 0),
            units: currentCost.units + edge.units,
            prev: current,
            edge,
          };
          const old = labels.get(edge.to);
          if (!old || compare(next, old, preference) < 0) {
            labels.set(edge.to, next);
            frontier.add(edge.to);
          }
        }
      }
      return null;
    }
    return { find };
  }
  return { create, transferPenaltyKm };
})();
