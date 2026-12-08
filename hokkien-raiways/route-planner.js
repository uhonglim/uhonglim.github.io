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
    return describePath(path, preference);
  }
  function describePath(path, preference) {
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
          passageKm: edge.passageKm,
          levelDifferenceM: edge.levelDifferenceM,
          basis: edge.passageKm != null ? "conceptual-passage" : edge.levelDifferenceM !== null ? "platform-spatial-lower-bound" :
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
      walkBasis: transferWalks.some(walk => walk.passageKm != null) ? "includes-designed-passage" :
        transferWalks.some(walk => walk.levelDifferenceM !== null) ? "platform-spatial-lower-bound" :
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

  function create(network, {isIslandStation} = {}) {
    const island = new Set(Object.entries(network.stations)
      .filter(([, station]) => isIslandStation?.(station)).map(([id]) => id));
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
          const passage = network.stations[from.id].transferPaths?.find(p => p.basis === "conceptual-passage" &&
            p.lines?.includes(from.lineId) && p.lines.includes(to.lineId) && Number.isFinite(p.horizontalM) && p.horizontalM > 0);
          const passageKm = passage ? passage.horizontalM / 1000 : null;
          const km = passageKm ?? Math.hypot(horizontalKm, (levelDifferenceM ?? 0) / 1000);
          const edge = { km, horizontalKm, passageKm, levelDifferenceM, units: Math.ceil(km * 1e9), transfer: true };
          from.adjacent.push({ ...edge, to: boarded[j] });
          to.adjacent.push({ ...edge, to: boarded[i] });
        }
      }
    }

    function search(startId, endId, preference) {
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
    function find(startId, endId, preference = "distance") {
      const route = search(startId, endId, preference);
      if (preference !== "balanced" || !route?.transferCount ||
          !island.has(startId) || !island.has(endId)) return route;

      const simpler = search(startId, endId, "transfers");
      // Compare physical rail plus transfer-walk distance in both directions.
      // The relative cap protects short trips; the absolute cap protects longer ones.
      const extraKm = simpler.totalKm - route.totalKm;
      if (simpler.transferCount < route.transferCount &&
          extraKm <= Math.min(4, route.totalKm * 0.35) + 1e-9)
        return {...simpler, preference};
      return route;
    }

    function fromLegs(legs, preference) {
      const path = [];
      let previous;
      for (const {lineId, from, to} of legs) {
        let current = atStation.get(from)?.get(lineId);
        const stations = services.get(lineId)?.stations;
        if (!current || !stations || !stations.includes(to) || from === to) return null;
        if (previous) {
          const edge = previous.adjacent.find(e => e.transfer && e.to.lineId === lineId);
          if (previous.id !== from || !edge) return null;
          path.push({from: previous, to: current, edge});
        }
        const end = stations.indexOf(to), start = stations.indexOf(from);
        // A loop repeats its first stop at the end and can be ridden either way round.
        const loop = services.get(lineId).loop;
        const ride = step => {
          const rides = [];
          const size = loop ? stations.length - 1 : stations.length;
          for (let i = start, here = current; i !== end;) {
            i = loop ? (i + step + size) % size : i + step;
            const edge = here.adjacent.find(e => !e.transfer && e.to.id === stations[i]);
            if (!edge) return null;
            rides.push({from: here, to: edge.to, edge});
            here = edge.to;
          }
          return rides;
        };
        const length = rides => rides.reduce((sum, r) => sum + r.edge.km, 0);
        const options = (loop ? [1, -1] : [Math.sign(end - start)]).map(ride).filter(Boolean);
        if (!options.length) return null;
        const rides = options.sort((a, b) => length(a) - length(b))[0];
        path.push(...rides);
        current = rides.at(-1).to;
        previous = current;
      }
      return describePath(path, preference);
    }
    return { find, fromLegs };
  }
  return { create, transferPenaltyKm };
})();

// Costs and dated train calls are exported directly from the published operating study.
window.MetroTimes = (() => {
  function prefix(values) {
    const sums = [0];
    for (const value of values) sums.push(sums.at(-1) + value);
    return sums;
  }

  function create(network, study, planner) {
    const stations = new Map();
    const lines = new Map();
    for (const service of network.lines) {
      const id = service.id;
      const line = study.lines[id];
      if (!line || line.stations.length !== service.stations.length ||
          !line.stations.every((s,i) => s === service.stations[i]))
        throw new Error("Operating study and route map differ at " + id);
      const stops = (service.loop ? line.stations.slice(0, -1) : line.stations).map((station, index) => {
        if (!stations.has(station)) stations.set(station, []);
        const stop = {station, lineId: id, index};
        stations.get(station).push(stop);
        return stop;
      });
      const trains = (line.trains || []).map(train => {
        const calls = new Map(train.stops.map(([station, arrival, departure], index) =>
          [station, {arrival, departure, index}]));
        const dwell = prefix(train.stops.map(([,a,d]) => a !== null && d !== null ? d-a : 0));
        return {number: train.number, calls, dwell};
      });
      const headwaysFor = times => new Map(Object.entries(times || {}).map(([time, minutes]) =>
        [Number(time.slice(0,2))*60+Number(time.slice(3)), minutes]));
      const bands = (line.frequencyBands || []).map(band => {
        const ends = band.between.map(s => line.stations.indexOf(s));
        if (ends.includes(-1) || ends[0] === ends[1]) throw new Error("Invalid service interval on " + id);
        return {first: Math.min(...ends), last: Math.max(...ends),
          headway: band.headway, headways: headwaysFor(band.headwaysByReferenceTime)};
      });
      lines.set(id, {stops, trains, loop: service.loop, run: prefix(line.run || []), dwell: prefix(line.dwell || []),
        headway: line.headway, headways: headwaysFor(line.headwaysByReferenceTime), bands});
    }

    function ride(from, to, ready, scenario) {
      const line = lines.get(from.lineId);
      if (!line.trains.length) {
        const [i,j] = [Math.min(from.index,to.index), Math.max(from.index,to.index)];
        let headway = line.headways.get(scenario) ?? line.headway;
        // Bands give the combined interval including through trains. A ride across
        // a turnback needs a train that serves both ends, with one initial wait.
        for (const band of line.bands)
          if (i >= band.first && j <= band.last)
            headway = Math.min(headway, band.headways.get(scenario) ?? band.headway);
        let run = line.run[j]-line.run[i], dwell = line.dwell[j]-line.dwell[i+1];
        if (line.loop) {
          const around = line.run.at(-1) - run;
          if (around < run) {
            run = around;
            dwell = line.dwell[line.stops.length] - (line.dwell[j+1]-line.dwell[i]);
          }
        }
        return {run, dwell, wait: headway/2, headway};
      }
      let best = null;
      for (const train of line.trains) {
        const a = train.calls.get(from.station), b = train.calls.get(to.station);
        if (!a || !b || a.index >= b.index || a.departure === null || b.arrival === null ||
            a.departure + 1e-9 < ready || (best && b.arrival >= best.arrival)) continue;
        const dwell = train.dwell[b.index] - train.dwell[a.index+1];
        best = {wait: a.departure-ready, run: b.arrival-a.departure-dwell, dwell,
          train: train.number, departure: a.departure, arrival: b.arrival};
      }
      return best;
    }

    function transfer(station, fromLine, toLine) {
      if (!fromLine) return 0;
      return study.transfers[station]?.[fromLine + "/" + toLine] ?? Infinity;
    }

    function estimate(route, start = 420) {
      let clock = start, last = null;
      const total = {start, run: 0, dwell: 0, wait: 0, walk: 0, legs: [], date: study.date};
      for (const leg of route.legs) {
        const stops = lines.get(leg.lineId)?.stops;
        if (!stops) return null;
        const from = stops.find(s => s.station === leg.from), to = stops.find(s => s.station === leg.to);
        if (!from || !to) return null;
        const walk = transfer(leg.from, last, leg.lineId);
        if (!Number.isFinite(walk)) return null;
        const cost = ride(from, to, clock+walk, start);
        if (!cost) return null;
        total.legs.push({...cost, walk});
        total.walk += walk;
        total.run += cost.run;
        total.wait += cost.wait;
        total.dwell += cost.dwell;
        clock += walk + cost.wait + cost.run + cost.dwell;
        last = leg.lineId;
      }
      return {...total, minutes: clock-start};
    }

    function find(startId, endId, start = 420) {
      if (!stations.has(startId) || !stations.has(endId) || startId === endId) return null;
      // Alighting states connect to all reachable stops on the next service. Staying
      // on board to a later stop was already considered at the previous boarding.
      const origin = {station: startId, lineId: null};
      const labels = new Map([[origin,{arrival:start}]]);
      const queue = new Set([origin]);
      while (queue.size) {
        let here;
        for (const candidate of queue)
          if (!here || labels.get(candidate).arrival < labels.get(here).arrival) here = candidate;
        queue.delete(here);
        if (here.station === endId) {
          const legs = [];
          for (let dest = here; dest !== origin;) {
            const prev = labels.get(dest).previous;
            legs.push({lineId:dest.lineId, from:prev.station, to:dest.station});
            dest = prev;
          }
          const route = planner.fromLegs(legs.reverse(), "time");
          if (route) route.timing = estimate(route, start);
          return route;
        }
        const arrival = labels.get(here).arrival;
        for (const from of stations.get(here.station)) {
          if (here.lineId === from.lineId) continue;
          const ready = arrival + transfer(here.station, here.lineId, from.lineId);
          if (!Number.isFinite(ready)) continue;
          for (const to of lines.get(from.lineId).stops) {
            if (from === to) continue;
            const cost = ride(from, to, ready, start);
            if (!cost) continue;
            const next = ready + cost.wait + cost.run + cost.dwell;
            if (next >= (labels.get(to)?.arrival ?? Infinity)-1e-9) continue;
            labels.set(to, {arrival:next, previous:here});
            queue.add(to);
          }
        }
      }
      return null;
    }
    return {find, estimate};
  }
  return {create};
})();
