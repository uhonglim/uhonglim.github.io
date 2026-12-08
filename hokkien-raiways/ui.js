"use strict";

(() => {
  const byId = (id) => document.getElementById(id);
  const search = byId("search");
  const content = byId("side-content");
  const sheet = byId("sidebar");
  const info = byId("info");
  const stage = byId("map-stage");
  const status = byId("map-status");
  const mobile = window.matchMedia("(max-width:680px)");

  let network;
  let networkRevision;
  let catalog = {};
  const stopKeys = new Map();
  const primaryStopKeys = new Map();
  const sameNames = new Set();
  let map;
  let interchangeRequest;
  let view = { type: "map" };
  let serving = new Map();
  let lineById = new Map();
  let legacyLineIds = new Map();
  let orderedLines = [];
  const series = {
    J: { titles: ["国铁环线", "National Railway loop"] },
    A: { city: "厦门" }, C: { city: "漳州" }, T: { city: "泉州" },
    K: { service: "crossCity" }, I: { service: "intercity" },
  };
  const prefixOrder = Object.keys(series);
  function seriesLabel(prefix) {
    const group = series[prefix];
    if (group.titles) return group.titles;
    if (group.city) return [group.city + "市铁", areaEn(group.city) + " city rail"];
    return [serviceNames[group.service], serviceEnglish[group.service]];
  }
  const codeCollator = new Intl.Collator("en", {numeric: true, sensitivity: "base"});
  function compareLineIds(left, right) {
    const a = prefixOrder.indexOf(left[0]), b = prefixOrder.indexOf(right[0]);
    return (a < 0 ? prefixOrder.length : a) - (b < 0 ? prefixOrder.length : b) ||
      codeCollator.compare(left, right);
  }
  let orderedStops = [];
  let requestVersion = 0;
  let labelMode = "auto";
  const regions = [...byId("region-filter").options].map(
    (option) => option.value,
  );
  let region = "";
  let service = "";
  let lineAreas = new Map();
  const amoyIsland = "厦门本岛";
  const regionalMap = "干线铁路图";
  let islandStops = new Set();
  function cleanArea(value) {
    return typeof value === "string" ? value.trim().replace(/[市县]$/, "") : "";
  }
  function stationArea(id) {
    const station = network.stations[id];
    return cleanArea(station.serviceArea) || (station.region === "金门" ? "泉州" : cleanArea(station.region));
  }
  function lineInArea(line, area) {
    if (area === amoyIsland) return line.stations.some(id => islandStops.has(id));
    if (area === regionalMap) return ["crossCity", "intercity"].includes(serviceOf(line));
    return !area || lineAreas.get(line.id).has(area);
  }
  const serviceNames = { urban: "市内铁路", crossCity: "国铁市域线", intercity: "国铁城际" };
  const serviceEnglish = { urban: "Urban rail", crossCity: "National Railway regional", intercity: "National Railway intercity" };
  function serviceOf(line) {
    return line.operatingClass || (line.system === "intercity" ? "intercity" : line.region === "跨城" ? "crossCity" : "urban");
  }
  function stopsIn(line) {
    const regions = [];
    for (const id of line.stations) {
      const station = network.stations[id];
      const city = stationArea(id);
      const physical = cleanArea(station.region) || city;
      if (physical !== regions.at(-1)?.physical) regions.push({city, physical});
    }
    return [regions.map(({city,physical}) => city === physical ? physical : physical + "（" + city + "）").join(" → "),
      regions.map(({city,physical}) => city === physical ? areaEn(physical) : areaEn(physical) + " (" + areaEn(city) + ")").join(" → ")];
  }
  function stoppingType(line) {
    if (serviceOf(line) === "intercity") return "城际铁路";
    return /regional|commuter|suburban|市域/.test(line.serviceType || "")
      ? "市域各停"
      : "地铁";
  }
  function publicId(line) {
    return line.familyId || line.id;
  }
  function publicName(line) {
    return catalog.lines?.[line.id]?.zh || line.familyName || line.name;
  }
  const typeEnglish = {
    地铁: "Metro",
    市域各停: "All-stations regional rail",
    城际铁路: "Intercity",
  };
  function stationEn(id) {
    const name = catalog.stations?.[id];
    return name?.en || name?.fullRoman || "";
  }
  function lineEn(line) {
    const entry = catalog.lines?.[line.id] || {};
    return entry.en || entry.familyEn || entry.fullRoman || "";
  }
  function branchEn(line) {
    return catalog.lines?.[line.id]?.branchEn || "";
  }
  function areaEn(area) {
    if (!area) return "Entire network";
    if (area === amoyIsland) return "Amoy Island";
    if (area === regionalMap) return "Regional rail map";
    return (
      catalog.regionDetails?.[area]?.en || catalog.regions?.[area] || ""
    );
  }
  function quantity(count, word) {
    return count + " " + word + (count === 1 ? "" : "s");
  }
  function dual(zh, en) {
    return [zh, en].filter(Boolean).join(" · ");
  }
  function pair(tagName, cssClass, zh, en, lang = "en") {
    const node = element(tagName, cssClass);
    node.append(element("span", "local-name", zh));
    if (en) {
      const translation = element("span", "english-name", en);
      translation.lang = lang;
      node.append(translation);
    }
    return node;
  }
  function labelPair(text, lang = "en") {
    const [zh, ...en] = text.split(" · ");
    return pair("span", "ui-label", zh, en.join(" · "), lang);
  }
  function alignLabels(root, selectors) {
    for (const control of root.querySelectorAll(selectors)) {
      if (control.childElementCount) continue;
      const value = control.textContent.trim();
      if (/^.*[\u3400-\u9fff].*? · [a-z]/i.test(value))
        control.replaceChildren(labelPair(value));
    }
  }
  // Districts containing the four same-name stations in the study's districts.geojson.
  const districtPlaceIds = {
    p07: "n244085112",  // 吕厝，湖里区
    xm17: "n244082058", // 吕厝，同安区
    p45: "n244085150",  // 东宅，集美区
    twe2: "n244085112", // 东宅，湖里区
  };
  function stationContext(id) {
    const district = catalog.places?.[districtPlaceIds[id]];
    const area = stationArea(id);
    const locality = district ? dual(district.zh, district.en) : dual(area, areaEn(area));
    const codes = [...families(serving.get(id)).keys()].join("/");
    return (district ? [locality, codes] : [locality, codes, id.toUpperCase()])
      .filter(Boolean).join(" · ");
  }
  function stationPair(id, tagName = "span", cssClass = "") {
    return pair(
      tagName,
      cssClass,
      network.stations[id].name,
      stationEn(id),
      catalog.stations?.[id]?.labelLang || "en",
    );
  }
  function linePair(line, tagName = "strong") {
    return pair(
      tagName,
      "",
      publicName(line),
      lineEn(line),
      catalog.lines?.[line.id]?.labelLang || "en",
    );
  }
  function branchGuidance(line) {
    if (!line.familyId) return "";
    const junction = network.stations[line.familyJunctionStation];
    if (!junction) return line.familyNote || "";
    const branches = network.lines.filter(
      (other) => publicId(other) === publicId(line),
    );
    const directions = [
      ...new Set(
        branches
          .map((other) => (other.branchName || "").replace(/方向$/, ""))
          .filter(Boolean),
      ),
    ];
    const fork = junction.name + "分岔";
    if (directions.length < 2) return line.familyNote || "";
    const enBranches = branches
      .map((other) => branchEn(other) || stationEn(other.stations.at(-1)))
      .filter(Boolean);
    const enJunction = stationEn(line.familyJunctionStation);
    return dual(
      fork + "，分别前往" + directions.join("和") + "。",
      enJunction && enBranches.length > 1
        ? "Branches at " + enJunction + " — " + enBranches.join(" / ")
        : "",
    );
  }
  function families(lines) {
    const groups = new Map();
    for (const line of lines) {
      const id = publicId(line);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(line);
    }
    return groups;
  }
  function stationRole(id) {
    const role = network.stations[id].role;
    if (role === "interchange" || role === "shared" || role === "local")
      return role;
    return serving.get(id).length > 1 ? "interchange" : "local";
  }
  let noticeTimer;

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function hash(type, id) {
    return "#" + type + (id === undefined ? "" : "/" + encodeURIComponent(id));
  }

  function regionalFeature(type, id, kind) {
    const lines = type === "line" ? [lineById.get(id)] : type === "station" ? serving.get(id) : [];
    return lines?.some(line => line && lineInArea(line, regionalMap) && (!kind || kind === serviceOf(line)));
  }

  function featureHash(type, id) {
    if (region === regionalMap && regionalFeature(type, id, service)) {
      return directoryHash("map", region, service) + "/" + type + "/" + encodeURIComponent(id);
    }
    return hash(type, id);
  }

  function routeLink(type, id, className) {
    const link = element("a", className);
    link.href = featureHash(type, id);
    return link;
  }

  function readHash() {
    let parts;
    try {
      parts = location.hash.slice(1).split("/").map(decodeURIComponent);
    } catch {
      return {
        type: "map",
        obsolete: /^#(?:station|line)\//.test(location.hash),
      };
    }
    const [type, requested, kind = ""] = parts;
    let id = requested;
    if (type === "line" && parts.length === 2) {
      const code = requested.trim().toUpperCase();
      id = lineById.has(code) ? code : legacyLineIds.get(code) || code;
      if (requested !== id && lineById.has(id))
        history.replaceState(history.state, "", hash("line", id));
    }
    if (type === "country" && parts.length === 1)
      return { type: "map", country: true };
    if (type === "rail") {
      const segments = parts.slice(1);
      const scope = ["crossCity", "intercity"].includes(segments[0]) ? segments.shift() : "";
      const [feature, featureId, detail] = segments;
      const context = {region: regionalMap, service: scope};
      if (!segments.length) return {type: "map", ...context};
      if (feature === "stops" && segments.length === 1) return {type: "stops", ...context};
      if (regionalFeature(feature, featureId, scope) &&
          (segments.length === 2 || (feature === "station" && segments.length === 3 && detail === "transfer"))) {
        return {type: feature, id: featureId, ...context, showTransfer: detail === "transfer" && stationRole(featureId) === "interchange"};
      }
      history.replaceState(history.state, "", directoryHash("map", regionalMap, scope));
      return {type: "map", ...context};
    }
    if (type === "island" && parts.length <= 3) {
      const stops = id === "stops";
      const scope = (stops ? kind : id) || "";
      if ((stops || parts.length <= 2) && (!scope || Object.hasOwn(serviceNames, scope)))
        return {type: stops ? "stops" : "map", region: amoyIsland, service: scope};
    }
    if ((type === "region" || type === "stops") && parts.length <= 3) {
      const oldCrossCity = id === "跨城";
      const area = oldCrossCity || !id || id === "全网" ? "" : id === "金门" ? "泉州" : id;
      const selected = oldCrossCity && kind !== "intercity" ? "crossCity" : kind === "metropolitan" ? "urban" : kind;
      if (area === regionalMap) {
        const scope = ["crossCity", "intercity"].includes(selected) ? selected : "";
        history.replaceState(history.state, "", directoryHash(type, area, scope));
        return {type: type === "stops" ? "stops" : "map", region: area, service: scope};
      }
      if (regions.includes(area) && (!selected || Object.hasOwn(serviceNames, selected))) {
        if (oldCrossCity || id === "金门" || kind !== selected)
          history.replaceState(history.state, "", directoryHash(type, area, selected));
        return {type: type === "stops" ? "stops" : "map", region: area, service: selected};
      }
    }
    if (parts.length === 2 && type === "line" && lineById.has(id)) {
      const line = lineById.get(id);
      const servedCities = [...lineAreas.get(id)];
      return {type, id,
        region: region && region !== regionalMap && lineInArea(line, region) ? region : servedCities.length === 1 ? servedCities[0] : "",
        service: serviceOf(line) === service ? service : "",
      };
    }
    if (type === "station" && serving.has(id) &&
      (parts.length === 2 || (parts.length === 3 && kind === "transfer"))) {
      return {type, id, showTransfer: kind === "transfer" && stationRole(id) === "interchange",
        region: region === amoyIsland && islandStops.has(id) ? amoyIsland : stationArea(id),
        service: serving.get(id).some(line => serviceOf(line) === service) ? service : "",
      };
    }
    if (type === "station" || type === "line")
      return { type: "map", obsolete: true };
    return { type: type === "stops" ? "stops" : "map" };
  }

  function directoryHash(type, area, kind) {
    if (area === regionalMap)
      return "#rail" + (kind ? "/" + kind : "") + (type === "stops" ? "/stops" : "");
    if (area === amoyIsland)
      return "#island" + (type === "stops" ? "/stops" : "") + (kind ? "/" + kind : "");
    if (!area && !kind) return hash(type === "stops" ? "stops" : "map");
    return (
      hash(type === "stops" ? "stops" : "region", area || "全网") +
      (kind ? "/" + kind : "")
    );
  }

  function navigate(type, id) {
    navigateHash(featureHash(type, id));
  }
  function navigateHash(next) {
    if (location.hash === next) applyLocation(true);
    else location.hash = next;
  }

  function paintLine(node, line) {
    const raw = line.familyColor || line.color;
    const color = /^#[a-f0-9]{6}$/i.test(raw) ? raw : "#dadbd5";
    node.style.setProperty("--route-color", color);
    const rgb = [1, 3, 5].map(
      (index) => parseInt(color.slice(index, index + 2), 16) / 255,
    );
    const [r, g, b] = rgb.map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
    node.style.setProperty(
      "--tag-ink",
      r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.24 ? "#101316" : "#fff",
    );
  }

  function tag(line) {
    const node = element("span", "line-tag", publicId(line));
    paintLine(node, line);
    node.title = dual(publicName(line), lineEn(line));
    return node;
  }

  function tags(lines) {
    const group = element("span", "micro-tags");
    for (const routes of families(lines).values()) group.append(tag(routes[0]));
    return group;
  }

  function endpointPair(line, tagName = "small", stops = line.stations) {
    const endpoints = element(tagName, "endpoints");
    if (line.loop) {
      endpoints.append(pair("span", "", "环状运行 · 顺时针与逆时针", "Loop · both directions"));
      return endpoints;
    }
    const arrow = element("span", "end-arrow", "→");
    arrow.setAttribute("aria-hidden", "true");
    endpoints.append(
      stationPair(stops[0]),
      arrow,
      stationPair(stops.at(-1)),
    );
    return endpoints;
  }

  function routeRow(line, showService = true) {
    const row = routeLink("line", line.id, "route-row");
    row.dataset.lineId = line.id;
    const copy = element("span", "row-copy");
    const islandDirectory = region === amoyIsland && (view.type === "map" || view.type === "stops");
    const stops = islandDirectory ? line.stations.filter(id => islandStops.has(id)) : line.stations;
    copy.append(linePair(line));
    if (islandDirectory && stops.length === 1) {
      copy.append(pair("small", "island-gateway", "岛内上车站 · " + network.stations[stops[0]].name,
        "Island boarding station · " + stationEn(stops[0])));
    } else {
      copy.append(endpointPair(line, "small", stops));
    }
    row.append(tag(line), copy);
    if (showService)
      row.append(
        pair(
          "small",
          "service-chip",
          line.loop ? "国铁环线" : serviceNames[serviceOf(line)],
          line.loop ? "National Railway loop" : serviceEnglish[serviceOf(line)],
        ),
      );
    return row;
  }

  function familyRows(lines, showSystem = true) {
    const fragment = document.createDocumentFragment();
    for (const [family, routes] of families(lines)) {
      if (routes.length === 1 && !routes[0].branchName) {
        fragment.append(routeRow(routes[0], showSystem));
        continue;
      }
      const group = element("section", "route-family");
      group.dataset.family = family;
      const header = element("div", "family-title");
      header.append(tag(routes[0]), linePair(routes[0]));
      if (showSystem)
        header.append(
          pair(
            "small",
            "service-chip",
            serviceNames[serviceOf(routes[0])],
            serviceEnglish[serviceOf(routes[0])],
          ),
        );
      group.append(header);
      const guidance = branchGuidance(routes[0]);
      if (guidance) group.append(element("p", "family-guidance", guidance));
      for (const line of routes) {
        const row = routeLink("line", line.id, "branch-row");
        row.dataset.lineId = line.id;
        row.append(
          pair(
            "span",
            "",
            line.branchName ||
              network.stations[line.stations.at(-1)].name + "方向",
            branchEn(line) || stationEn(line.stations.at(-1)),
          ),
          endpointPair(line),
        );
        group.append(row);
      }
      fragment.append(group);
    }
    return fragment;
  }
  function matchesFilters(line) {
    return (
      lineInArea(line, region) && (!service || serviceOf(line) === service)
    );
  }
  function visibleLines() {
    return orderedLines.filter(matchesFilters);
  }
  function visibleStops() {
    return !region && !service
      ? orderedStops
      : orderedStops.filter(
          (id) =>
            (!region || region === regionalMap || (region === amoyIsland ? islandStops.has(id) : stationArea(id) === region)) &&
            serving.get(id).some(matchesFilters),
        );
  }
  function routeDirectory() {
    const fragment = document.createDocumentFragment();
    const lines = visibleLines();
    if (!lines.length)
      fragment.append(
        element(
          "p",
          "empty",
          "此地区暂无匹配线路。 No matching lines in this area.",
        ),
      );
    if (region === amoyIsland) {
      const sections = [
        [lines.filter(line => line.operator === "国铁"), "国铁", "National Railway"],
        [lines.filter(line => line.operator !== "国铁"), "市铁", "City Railway"],
      ];
      for (const [rows, zh, en] of sections) {
        if (!rows.length) continue;
        const heading = element("h2", "service-heading");
        heading.append(pair("span", "heading-pair", zh, en));
        fragment.append(heading, familyRows(rows, false));
      }
    } else {
      const groups = new Map();
      for (const line of lines) {
        const prefix = Object.hasOwn(series, line.id[0]) ? line.id[0] : "";
        if (!groups.has(prefix)) groups.set(prefix, []);
        groups.get(prefix).push(line);
      }
      for (const [prefix, group] of groups) {
        const titles = prefix ? seriesLabel(prefix) : ["运营线路", "Lines"];
        const heading = element("h2", "service-heading");
        heading.append(
          pair("span", "heading-pair",
            prefix ? prefix + " · " + titles[0] : titles[0],
            prefix ? prefix + " · " + titles[1] : titles[1]),
          pair("small", "", families(group).size + " 条线路", quantity(families(group).size, "line")),
        );
        fragment.append(heading, familyRows(group));
      }
    }
    // orderedStops already uses Chinese name order, which resolves equal line counts.
    const hubs = visibleStops()
      .filter((id) => stationRole(id) === "interchange")
      .sort((a, b) => (region === regionalMap ? serving.get(b).filter(matchesFilters).length - serving.get(a).filter(matchesFilters).length : 0) ||
        serving.get(b).length - serving.get(a).length)
      .slice(0, 4);
    if (hubs.length) {
      const group = element("section", "transfer-hubs");
      const title = element("h2", "service-heading", "换乘站 · Interchanges");
      title.id = "hubs-heading";
      group.setAttribute("aria-labelledby", title.id);
      group.append(title);
      for (const id of hubs) group.append(stationRow(id));
      fragment.append(group);
    }
    return fragment;
  }

  function stationRow(id) {
    const row = routeLink("station", id, "stop-result");
    const point = element(
      "i",
      stationRole(id) === "interchange"
        ? "stop-symbol transfer"
        : "stop-symbol",
    );
    point.setAttribute("aria-hidden", "true");
    const label = stationPair(id, "strong");
    if (sameNames.has(id))
      label.append(element("small", "name-context", stationContext(id)));
    row.append(point, label, tags(serving.get(id)));
    return row;
  }

  function detailBack(type, label) {
    if (region === regionalMap) {
      type = "map";
      label = dual(regionalMap, areaEn(regionalMap));
    }
    const back = element("a", "back");
    back.href = directoryHash(type, region, service);
    back.append(element("span", "back-arrow", "←"), labelPair(label));
    return back;
  }

  function patternEn(line, pattern) {
    const recorded = catalog.lines?.[line.id]?.servicePatternEn;
    if (recorded) return recorded;
    const vocabulary = {
      独立交路: "Dedicated line",
      各站停车: "All stops",
      跨海各站停车: "All stops across the bay",
      区域快速: "Regional express",
      沿海九站: "Nine coastal stops",
      既有图定客车: "Scheduled passenger trains",
      按车次乘车: "Board the designated train",
    };
    return pattern
      .split(/\s*·\s*/)
      .map((term) => {
        if (vocabulary[term]) return vocabulary[term];
        const reverse = term.match(/^(.+?)同车换端$/);
        if (reverse) {
          const station = line.stations.find(
            (id) => network.stations[id].name === reverse[1],
          );
          if (stationEn(station))
            return (
              "Remain on board as the train reverses at " + stationEn(station)
            );
          return "Remain on board while the train reverses";
        }
        return "";
      })
      .filter(Boolean)
      .join(" · ");
  }

  function scheduleEn(line, schedule) {
    const recorded = catalog.lines?.[line.id]?.scheduleEn;
    if (recorded) return recorded;
    const sample = schedule.match(/^按图定车次，示例日每方向(\d+)班$/);
    return sample
      ? sample[1] + " scheduled trains per direction on the sample day"
      : "";
  }
  function lineDetail(line) {
    const block = element("section", "detail-wrap");
    paintLine(block, line);
    const heading = element("div", "large-title");
    heading.append(tag(line), linePair(line, "h2"));
    const stopsOnLine = new Set(line.stations);
    const metrics = element("dl", "line-metrics");
    const addMetric = (label, value) => {
      const entry = element("div");
      const term = element("dt");
      term.append(labelPair(label));
      entry.append(term, element("dd", "", value));
      metrics.append(entry);
    };
    if (Number.isFinite(line.serviceLengthKm) && line.serviceLengthKm > 0)
      addMetric(
        "客运里程 · Passenger service length",
        line.serviceLengthKm.toLocaleString("zh-CN", {
          maximumFractionDigits: 1,
        }) + " km",
      );
    addMetric("沿线车站 · Stops", stopsOnLine.size);
    if (
      Number.isFinite(line.trunkPeakHeadwayMinutes) &&
      line.trunkPeakHeadwayMinutes > 0
    )
      addMetric(
        "共线段高峰班距 · Shared peak headway",
        line.trunkPeakHeadwayMinutes + " min",
      );
    const peakLabel = line.peakHeadwayLabel || line.branchScheduleLabel;
    if (line.frequencyBands?.length && line.serviceScheduleLabel) {
      addMetric("行车安排 · Service", dual(line.serviceScheduleLabel, scheduleEn(line, line.serviceScheduleLabel)));
    } else if (typeof peakLabel === "string" && peakLabel.trim()) {
      addMetric(
        line.branchName
          ? "本支高峰安排 · Branch service"
          : "高峰安排 · Peak service",
        peakLabel.trim(),
      );
    } else if (
      Number.isFinite(line.peakHeadwayMinutes) &&
      line.peakHeadwayMinutes > 0
    ) {
      addMetric(
        line.branchName
          ? "本支高峰班距 · Branch headway"
          : "高峰班距 · Peak headway",
        line.peakHeadwayMinutes + " min",
      );
    } else if (
      typeof line.serviceScheduleLabel === "string" &&
      line.serviceScheduleLabel.trim()
    ) {
      addMetric(
        "行车安排 · Service",
        dual(
          line.serviceScheduleLabel.trim(),
          scheduleEn(line, line.serviceScheduleLabel),
        ),
      );
    }
    block.append(
      detailBack(
        "map",
        region
          ? dual(region + "线路", areaEn(region) + " lines")
          : "全部线路 · All lines",
      ),
      heading,
      endpointPair(line, "p"),
      metrics,
    );
    if (line.branchName)
      heading.after(pair("p", "detail-meta", line.branchName, branchEn(line)));
    const guidance = branchGuidance(line);
    if (guidance) block.append(element("p", "branch-guidance", guidance));
    const facts = element("dl", "service-facts");
    facts.append(
      element("dt", "", "服务类型 · Service type"),
      pair("dd", "", serviceNames[serviceOf(line)], serviceEnglish[serviceOf(line)]),
      element("dt", "", "停靠地区 · Areas served"),
      pair("dd", "", ...stopsIn(line)),
    );
    facts.append(
      element("dt", "", "交路 · Service"),
      element(
        "dd",
        "",
        [
          dual(line.branchName, branchEn(line)) || line.id,
          dual(stoppingType(line), typeEnglish[stoppingType(line)]),
        ].join(" · "),
      ),
    );
    const pattern =
      typeof line.servicePattern === "string"
        ? line.servicePattern
        : [line.servicePattern?.name, line.servicePattern?.description]
            .filter(Boolean)
            .join(" · ");
    if (pattern)
      facts.append(
        element("dt", "", "运行方式 · Pattern"),
        pair("dd", "", pattern, patternEn(line, pattern)),
      );
    if (line.infrastructureNote)
      facts.append(
        element("dt", "", "设施 · Track"),
        pair(
          "dd",
          "",
          line.infrastructureNote,
          catalog.lines?.[line.id]?.infrastructureNoteEn,
        ),
      );
    block.append(facts);
    const study = element("a", "rationale-link");
    study.append(labelPair("查看线路研究 · Line study"));
    study.href = "./research.html#line-" + encodeURIComponent(line.id);
    block.append(study);
    const evidence = nameEvidence(line.id, "line");
    if (evidence) block.append(evidence);
    const stops = element("ol", "stop-sequence");
    for (const id of line.stations) {
      const alternatives = serving
        .get(id)
        .filter((other) => publicId(other) !== publicId(line));
      const item = element("li");
      const link = routeLink("station", id);
      const symbol = element(
        "i",
        "seq-point" + (stationRole(id) === "interchange" ? " transfer" : ""),
      );
      symbol.setAttribute("aria-hidden", "true");
      link.append(
        symbol,
        stationPair(id, "span", "seq-name"),
        tags(alternatives),
      );
      item.append(link);
      stops.append(item);
    }
    block.append(stops);
    return block;
  }

  function stationDetail(id) {
    const lines = serving.get(id);
    const block = element("section", "detail-wrap");
    block.append(
      detailBack(
        "stops",
        region
          ? dual(region + "站点", areaEn(region) + " stations")
          : "全部站点 · All stations",
      ),
      stationPair(id, "h2", "station-title"),
    );
    if (sameNames.has(id)) {
      block.querySelector("h2").after(element("p", "name-context", stationContext(id)));
    } else {
      const physical = cleanArea(network.stations[id].region);
      const city = stationArea(id);
      if (physical && physical !== city)
        block.append(pair("p", "name-context", city + " · " + physical,
          areaEn(city) + " · " + areaEn(physical)));
    }
    const depart = element("button", "from-station");
    depart.append(labelPair("从本站出发 · Plan from here"));
    depart.type = "button";
    depart.addEventListener("click", () => openTrip(id));
    const kind = stationRole(id);
    const heading = pair(
      "h3",
      "",
      kind === "interchange" ? "可换乘线路" : "停靠线路",
      kind === "interchange"
        ? "Connecting lines"
        : families(lines).size === 1
          ? "Serving line"
          : "Serving lines",
    );
    const list = element("div", "near-lines");
    list.append(familyRows(lines));
    block.append(heading, list, depart);
    if (stationRole(id) === "interchange") block.append(interchangeDesign(id));
    const station = network.stations[id];
    const entrances = window.MetroMap?.proposedEntrances?.(station) || [];
    if (entrances.length) {
      const section = element("section", "proposed-access");
      section.append(pair("h3", "", "街道与站厅连接方案", "Street access to the proposed concourse"));
      const plan = station.accessPlan || {};
      for (const [kind, metres, zh, en] of [
        ["concept", plan.newPassageM, "拟建站厅联系廊", "Proposed concourse link"],
        ["existing", plan.existingUnderpassM, "既有人行地道", "Existing public underpass"],
      ]) {
        if (Number.isFinite(metres))
          section.append(pair("p", "access-key " + kind, zh + " · " + metres + " m", en + " · " + metres + " m"));
      }
      if (station.accessPaths?.some(path => path.kind === "stairs" && path.status === "existing"))
        section.append(pair("h4", "access-subheading", "既有楼梯地面口", "Existing street stairways"));
      for (const entrance of entrances) {
        const item = element("div", "access-exit");
        item.dataset.entrance = entrance.id;
        item.append(pair("h4", "access-name", entrance.nameZh, entrance.nameEn));
        const measures = [
          [entrance.centerDistanceM, "距站心直线", "Straight line"],
          [entrance.horizontalRouteM, "沿通道水平", "Horizontal path"],
          [entrance.modeledCenterToStreetM, "模型等效步距", "Modelled walk"],
        ].filter(([m]) => Number.isFinite(m));
        if (measures.length)
          item.append(pair("p", "access-measures", measures.map(([m,zh]) => zh + " " + m + " m").join(" · "),
            measures.map(([m,,en]) => en + " " + m + " m").join(" · ")));
        section.append(item);
      }
      if (plan.noteZh && plan.noteEn)
        section.append(pair("p", "", plan.noteZh, plan.noteEn));
      block.append(section);
    }
    const evidence = nameEvidence(id);
    if (evidence) block.append(evidence);
    return block;
  }
  function interchangeDesign(id) {
    const details = element("details", "name-evidence interchange-design");
    const summary = element("summary", "", "换乘设计目标 · Transfer design");
    details.append(summary);
    const body = element("div", "interchange-body");
    details.append(body);
    let requested = false;
    async function populate() {
      if (!details.open || requested) return;
      requested = true;
      body.textContent = "正在载入 · Loading…";
      try {
        interchangeRequest ||= loadJson("./assets/interchanges.json?v=7abcde720ab7").catch(
          (error) => {
            interchangeRequest = null;
            throw error;
          },
        );
        const data = await interchangeRequest;
        const pairs = data.stations?.[id]?.pairs || [];
        body.replaceChildren();
        if (!pairs.length) {
          body.textContent =
            "暂无该站的通道设计数据。 No transfer layout on file.";
          return;
        }
        body.append(
          element(
            "p",
            "",
            "下列为车厢中部之间的水平步行设计目标。实际通道尚未测量，楼梯、电梯与候梯时间另计。 Proposed horizontal walking ranges between the middle of each train. Passageways are unmeasured. Vertical travel and lift waits are additional.",
          ),
        );
        const range = (values) =>
          Array.isArray(values) &&
          values.length === 2 &&
          values.every(Number.isFinite)
            ? values.join("–") + " m"
            : "";
        for (const pair of pairs) {
          const entry = element("section", "transfer-design-pair");
          const heading = element("h3");
          for (const code of pair.lines || []) {
            const line = lineById.get(code);
            if (!line) continue;
            const link = routeLink("line", code);
            link.append(tag(line));
            link.title = dual(publicName(line), lineEn(line));
            if (heading.children.length) heading.append(" ↔ ");
            heading.append(link);
          }
          entry.append(heading);
          const layoutLabel = dual(pair.layoutZh || "", pair.layoutEn || "");
          if (layoutLabel) entry.append(element("p", "", layoutLabel));
          const levelGap = pair.selectedLayoutEvidence?.railLevelDifferenceM;
          if (Number.isFinite(levelGap))
            entry.append(
              element(
                "p",
                "",
                "设计轨面高差 · Proposed rail-level difference  " +
                  levelGap +
                  " m",
              ),
            );
          const regular = range(pair.goalM),
            accessible = range(pair.stepFreeGoalM);
          if (regular)
            entry.append(
              element("p", "", "换乘目标 · Transfer target  " + regular),
            );
          if (accessible)
            entry.append(
              element("p", "", "无障碍目标 · Step-free target  " + accessible),
            );
          if (!regular && !accessible)
            entry.append(element("p", "", "目标未定 · No design target"));
          if (typeof pair.note === "string")
            entry.append(element("p", "", pair.note));
          body.append(entry);
        }
      } catch {
        requested = false;
        body.textContent =
          "换乘设计暂未载入，收起后可重试。 Transfer design unavailable. Close and reopen to retry.";
      }
    }
    details.addEventListener("toggle", populate);
    if (view.showTransfer && view.id === id) {
      details.open = true;
      populate();
    }
    return details;
  }
  function nameEvidence(id, type = "station") {
    const entry = type === "line" ? catalog.lines?.[id] : catalog.stations?.[id];
    if (!entry) return null;
    const details = element("details", "name-evidence name-notes");
    details.append(element("summary", "", "名称与来源 · Name and sources"));
    const list = element("dl");
    const valueText = (value) =>
      Array.isArray(value) ? value.join(" · ") : value;
    const kinds = {
      attested: "有文献读音 · Documented reading",
      english: "英文导览 · Wayfinding English",
      provisional: "厦门读音待核 · Amoy reading unconfirmed",
    };
    const basis = {
      "designed-reading": "本架空地图拟读 · Designed reading for this network",
      "local-reading": "当地读法 · Local reading",
      "historical-name": "历史地名 · Historical name",
      "attested-Amoy": "厦门话 · Amoy Hokkien",
      "official-English": "文献英文名 · Published English",
      "semantic-English": "语义英译 · English translation",
    };
    for (const [label, raw] of [
      ["读音依据 · Pronunciation basis", basis[entry.basis] || kinds[entry.kind]],
      ["全名罗马字 · Full romanization", entry.fullRoman],
      [
        "注音范围 · Transcription applies to",
        (entry.ipa || entry.tones) && entry.pronunciationScope
          ? dual(
              entry.pronunciationScope,
              entry.segments?.find(
                (part) => part.zh === entry.pronunciationScope,
              )?.roman,
            )
          : "",
      ],
      ["宽式音标 · IPA", entry.ipa],
      ["本调 · Citation tones", entry.tones],
      [
        "全名本调 · Full citation tones",
        entry.fullRomanTones || entry.fullTones,
      ],
      [
        "文献异名 · Documented aliases",
        (entry.officialAliases || []).filter((alias) => !/xiamen/i.test(alias)),
      ],
    ]) {
      const value = valueText(raw);
      if (typeof value === "string" && value)
        list.append(element("dt", "", label), element("dd", "", value));
    }
    if (list.children.length) details.append(list);
    if (entry.displayParts?.length > 1) {
      const parts = element("ul", "name-parts");
      parts.setAttribute("aria-label", "导览名对照 / Wayfinding name elements");
      for (const part of entry.displayParts) {
        const isReading = part.role === "name" && part.en !== "Amoy" &&
          entry.segments?.some((segment) => segment.roman === part.en);
        const lang = isReading ? "nan-Latn" : "en";
        parts.append(pair("li", "", part.zh, part.en, lang));
      }
      details.append(parts);
    }
    if (typeof entry.note === "string" && entry.note)
      details.append(element("p", "", entry.note));
    const sources = element("ul");
    for (const item of entry.sources || []) {
      const record =
        (typeof item === "string" ? catalog.sources?.[item] : item) || item;
      const url =
        typeof record === "string" ? record : record.url || record.href || "";
      const title =
        typeof record === "object"
          ? record.title || record.label || record.name || url
          : record;
      if (!title) continue;
      const li = element("li");
      if (/^https?:\/\//i.test(url)) {
        const sourceLabel =
          title === url
            ? "来源 " +
              (sources.children.length + 1) +
              " · " +
              new URL(url).hostname.replace(/^www\./, "")
            : title;
        const link = element("a", "", sourceLabel);
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener";
        li.append(link);
      } else li.textContent = title;
      sources.append(li);
    }
    if (sources.children.length) details.append(sources);
    const glossary = element(
      "a",
      "name-index-link",
      "查询名称册 · Name directory",
    );
    glossary.href = "./names.html#" + type + "/" + encodeURIComponent(id);
    details.append(glossary);
    return details;
  }

  // Keep English words (e.g. School), consonants and terminal numbers literal.
  // Earlier Hokkien vowels are indexed via the recorded legacy names, alongside POJ aliases.
  function normalize(value) {
    return String(value || "")
      .replace(/ⁿ/g, "nn")
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[\u0300\u0301\u0302\u0304\u0306\u0308\u030b\u030c\u030d]/g, "")
      .replace(/o\u0358/g, "oo")
      .replace(/[aeiou\u0303]+/g, (vowels) =>
        vowels.includes("\u0303")
          ? vowels.replace(/\u0303/g, "") + "nn"
          : vowels,
      )
      .replace(/[\s\p{P}·]+/gu, "");
  }
  function searchRank(keys, query) {
    let rank = 3;
    for (const key of keys) {
      if (key === query) return 0;
      // Preserve a genuine ng ending and the nasal marker in recorded legacy spellings.
      for (
        let start = key.indexOf(query);
        start >= 0;
        start = key.indexOf(query, start + 1)
      ) {
        const after = key[start + query.length];
        if (
          (query.endsWith("n") &&
            !query.endsWith("nn") &&
            (after === "n" || after === "g")) ||
          (query.startsWith("n") && key[start - 1] === "n")
        )
          continue;
        rank = Math.min(rank, start ? 2 : 1);
      }
    }
    return rank;
  }
  function nameRank(primary, allForms, query) {
    // An exact match, prefix or substring of the current name wins ties against aliases.
    return Math.min(searchRank(primary, query), searchRank(allForms, query) + 0.25);
  }
  const terminalQuery = /^(?:t|terminal)[1-9]\d*$/;
  function stopRank(id, query) {
    const primary = primaryStopKeys.get(id);
    if (terminalQuery.test(query)) return primary.includes(query) ? 0 : 3;
    const rank = nameRank(primary, stopKeys.get(id), query);
    if (rank < 3) return rank;
    const station = network.stations[id];
    const areas = [stationArea(id), cleanArea(station.region)];
    return areas.some(area => [normalize(area), normalize(areaEn(area))].includes(query)) ? 2.9 : 3;
  }
  function searchResults(query) {
    const fragment = document.createDocumentFragment();
    const lines = visibleLines().map((line) => {
      const entry = catalog.lines?.[line.id] || {};
      const primary = [line.id, line.name, publicId(line), publicName(line),
        line.branchName, entry.en, entry.fullRoman, entry.familyEn, entry.branchEn,
        line.id + "线", line.id + "号线"].filter(Boolean).map(normalize);
      const codes = [line.id, line.legacyId, ...(line.legacyCodes || [])].filter(Boolean);
      const aliases = [...codes, line.legacyName, ...(entry.aliases || []),
        ...(entry.officialAliases || []), ...(entry.legacyAliases || [])];
      for (const code of codes) {
        aliases.push(code + "线", code + "号线", "Line " + code);
      }
      return { line, rank: nameRank(primary, aliases.filter(Boolean).map(normalize), query) };
    }).filter((result) => result.rank < 3)
      .sort((a, b) => a.rank - b.rank)
      .map((result) => result.line);
    const stops = visibleStops()
      .map((id) => ({ id, rank: stopRank(id, query) }))
      .filter((stop) => stop.rank < 3)
      .sort((a, b) => a.rank - b.rank)
      .map((stop) => stop.id);
    if (lines.length) {
      fragment.append(
        pair(
          "h2",
          "group-label",
          "线路 · " + families(lines).size,
          "Lines · " + families(lines).size,
        ),
      );
      fragment.append(familyRows(lines));
    }
    if (stops.length) {
      fragment.append(
        pair(
          "h2",
          "group-label",
          "站点 · " + stops.length,
          "Stations · " + stops.length,
        ),
      );
      for (const id of stops) fragment.append(stationRow(id));
    }
    if (!lines.length && !stops.length)
      fragment.append(
        element(
          "p",
          "empty",
          "没有匹配的线路或站点。 No matching stations or lines.",
        ),
      );
    const total = families(lines).size + stops.length;
    return { fragment, count: dual(total + " 项", quantity(total, "result")) };
  }

  function renderPanel() {
    if (!network) return;
    const query = normalize(search.value);
    const fragment = document.createDocumentFragment();
    let heading = "运营线路 · Lines";
    let count = "";
    if (query) {
      const results = searchResults(query);
      fragment.append(results.fragment);
      heading = "搜索结果 · Results";
      count = results.count;
    } else if (view.type === "line") {
      fragment.append(lineDetail(lineById.get(view.id)));
      heading = "线路详情 · Line details";
    } else if (view.type === "station") {
      fragment.append(stationDetail(view.id));
      heading = "站点详情 · Station details";
    } else if (view.type === "stops") {
      const stops = visibleStops();
      if (!stops.length)
        fragment.append(
          element(
            "p",
            "empty",
            "此地区暂无匹配车站。 No matching stations in this area.",
          ),
        );
      for (const id of stops) fragment.append(stationRow(id));
      heading = "站点目录 · Stations";
      count = dual(stops.length + " 站", quantity(stops.length, "station"));
    } else {
      fragment.append(routeDirectory());
      if (region === amoyIsland) heading = "厦门本岛 · Amoy Island";
      if (region === regionalMap) heading = dual(regionalMap, areaEn(region));
      const total = families(visibleLines()).size;
      count = dual(total + " 条线路", quantity(total, "line"));
    }
    byId("side-heading").replaceChildren(labelPair(heading));
    byId("side-count").replaceChildren(...(count ? [labelPair(count)] : []));
    const mobileTitle =
      view.type === "line"
        ? [
            dual(
              publicName(lineById.get(view.id)),
              lineEn(lineById.get(view.id)),
            ),
            lineById.get(view.id).branchName,
          ]
            .filter(Boolean)
            .join(" · ")
        : view.type === "station"
          ? dual(network.stations[view.id].name, stationEn(view.id))
          : heading;
    let handleText = mobileTitle;
    if (query) handleText = "搜索结果 · Results";
    else if (view.type === "map" && region !== regionalMap) {
      handleText = region ? dual(region + "线路与车站", areaEn(region) + " directory") : "浏览线路与车站 · Directory";
    }
    const selectedRecord = view.type === "station"
      ? catalog.stations?.[view.id]
      : catalog.lines?.[view.id];
    byId("sheet-title").replaceChildren(
      labelPair(handleText, query ? "en" : selectedRecord?.labelLang),
    );
    byId("sheet-toggle").title = handleText;
    alignLabels(
      fragment,
      ".service-heading, .service-facts dt, .name-notes dt, details summary, .name-index-link",
    );
    content.replaceChildren(fragment);
    content.scrollTop = 0;
    content.setAttribute("aria-busy", "false");
    const isStation = view.type === "stops" || view.type === "station";
    [byId("nav-map"), byId("nav-stops")].forEach((button, index) => {
      if (Number(isStation) === index)
        button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
  }

  function setSheet(open) {
    sheet.classList.toggle("open", open);
    byId("sheet-toggle").setAttribute("aria-expanded", String(open));
    requestAnimationFrame(() => map?.refresh());
  }

  // Amoy Island opens on the schematic; the geographic map is one click away.
  let geographic = false;
  let diagramRequest;
  function showDiagram() {
    const available = region === amoyIsland && view.type === "map";
    const shown = available && !geographic;
    const toggle = byId("diagram-toggle"), diagram = byId("diagram");
    toggle.hidden = !available;
    toggle.textContent = shown ? "地理地图" : "线路图";
    diagram.hidden = !shown;
    toggle.closest(".map-shell").classList.toggle("schematic", shown);
    if (!shown || diagramRequest) return;
    diagramRequest = fetch("./assets/island-diagram.svg").then(response => {
      if (!response.ok) throw new Error(response.status);
      return response.text();
    }).then(svg => { diagram.innerHTML = svg; }).catch(() => {
      diagramRequest = null;
      geographic = true;
      showDiagram();
    });
  }
  byId("diagram-toggle").addEventListener("click", () => {
    geographic = !geographic;
    showDiagram();
    map?.refresh();
  });

  function applyLocation(openSheet = true) {
    if (!network) return;
    view = readHash();
    region = view.region || "";
    service = view.service || "";
    showDiagram();
    byId("region-filter").value = region;
    const urbanOption = byId("service-filter").querySelector('[value="urban"]');
    urbanOption.disabled = urbanOption.hidden = region === regionalMap;
    byId("service-filter").value = service;
    byId("area-readout").replaceChildren(
      pair("span", "", region || "全网", areaEn(region),
        catalog.regionDetails?.[region]?.labelLang),
    );
    byId("system-readout").replaceChildren(
      pair(
        "span",
        "",
        serviceNames[service] || "全部类型",
        serviceEnglish[service] || "All types",
      ),
    );
    byId("map-country").setAttribute(
      "aria-pressed",
      String(Boolean(view.country)),
    );
    for (const button of byId("region-tabs").children) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.region === region),
      );
    }
    const rides = visibleLines();
    const countLines = families(rides).size,
      countStops = visibleStops().length;
    byId("net-stats").replaceChildren(
      pair(
        "span",
        "",
        countLines + " 条线路 · " + countStops + " 站",
        quantity(countLines, "line") + " · " + quantity(countStops, "station"),
      ),
    );
    if (countLines !== rides.length)
      byId("net-stats").append(
        pair(
          "span",
          "",
          rides.length + " 种交路",
          quantity(rides.length, "service"),
        ),
      );
    if (map) {
      clearTimeout(noticeTimer);
      status.hidden = true;
      if (view.obsolete) {
        history.replaceState(
          history.state,
          "",
          location.pathname + location.search,
        );
        status.textContent =
          "原链接已更新，现显示全网。 This link has changed. Showing the whole network.";
        status.hidden = false;
        noticeTimer = setTimeout(() => {
          status.hidden = true;
        }, 5500);
      }
    }
    search.value = "";
    if (mobile.matches && openSheet) {
      if (view.country) setSheet(false);
      else if (view.type !== "map") setSheet(true);
      else if (region === amoyIsland || region === regionalMap) setSheet(false);
      else if (!region) setSheet(true);
    }
    renderPanel();
    const version = ++requestVersion;
    requestAnimationFrame(() => {
      if (!map || version !== requestVersion) return;
      map.refresh();
      const ids =
        region || service ? visibleLines().map((line) => line.id) : null;
      const mode = region === regionalMap ? "rail" : region === amoyIsland ? "island" : "";
      if (view.type === "line") {
        map.selectServices?.(ids, false, null, mode === "rail" ? mode : "");
        map.selectStation(null, false);
        map.selectLine(view.id, true);
      } else if (view.type === "station") {
        map.selectServices?.(ids, false, null, mode === "rail" ? mode : "");
        map.selectLine(null, false);
        map.selectStation(view.id, true);
      } else if (view.country && map.fitCountry) {
        map.fitCountry();
      } else if (ids && map.selectServices) {
        map.selectServices(
          ids,
          true,
          region && !mode ? visibleStops() : null,
          mode,
        );
      } else {
        map.reset();
      }
    });
  }

  function selectRegion(value) {
    navigateHash(value === regionalMap ? "#rail" : directoryHash(view.type, value, service));
  }
  byId("service-filter").addEventListener("change", (event) =>
    navigateHash(directoryHash(view.type, region, event.target.value)),
  );
  byId("map-country").addEventListener("click", () => navigate("country"));
  byId("region-filter").addEventListener("change", (event) =>
    selectRegion(event.target.value),
  );
  for (const value of regions) {
    const button = element("button", "", value || "全网");
    button.type = "button";
    button.dataset.region = value;
    button.setAttribute("aria-pressed", String(!value));
    button.addEventListener("click", () => selectRegion(value));
    byId("region-tabs").append(button);
  }

  byId("nav-map").addEventListener("click", () =>
    navigateHash(directoryHash("map", region, service)),
  );
  byId("nav-stops").addEventListener("click", () =>
    navigateHash(directoryHash("stops", region, service)),
  );
  byId("map-reset").addEventListener("click", () => navigate("map"));
  byId("zoom-in").addEventListener("click", () => map?.zoomBy(1.5));
  byId("zoom-out").addEventListener("click", () => map?.zoomBy(1 / 1.5));
  byId("sheet-toggle").addEventListener("click", () =>
    setSheet(!sheet.classList.contains("open")),
  );
  byId("label-mode").addEventListener("change", (event) => {
    labelMode = event.target.value;
    byId("label-readout").replaceChildren(
      labelPair(event.target.selectedOptions[0].textContent),
    );
    map?.setLabels(labelMode);
  });
  byId("nav-info").addEventListener("click", () => info.showModal());
  byId("info-close").addEventListener("click", () => info.close());
  info.addEventListener("click", (event) => {
    const rect = info.getBoundingClientRect();
    if (
      event.target === info &&
      (event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom)
    )
      info.close();
  });

  const trip = byId("trip");
  const tripFrom = byId("trip-from");
  const tripTo = byId("trip-to");
  const tripResult = byId("trip-result");
  const tripPreferences = {
    balanced: ["推荐路线", "Recommended"],
    distance: ["距离最短", "Shortest distance"],
    transfers: ["换乘最少", "Fewest transfers"],
    time: ["预计用时较短", "Faster (estimated)"],
  };
  if (window.MetroPlanner)
    for (const label of trip.querySelectorAll("[data-transfer-penalty]"))
      label.textContent = window.MetroPlanner.transferPenaltyKm;
  const stationLabels = new Map();
  const stationInputs = new Map();
  let planner;
  let timingRequest;
  let journeyRequest = 0;

  function showTripPreference(value) {
    byId("trip-form").elements.preference.value = value;
    byId("trip-time-scenario").hidden = value !== "time";
  }

  function prepareTrip() {
    const options = document.createDocumentFragment();
    const distinct = new Map();
    for (const id of orderedStops) {
      const entry = catalog.stations?.[id] || {};
      const names = [network.stations[id].name, entry.fullRoman, entry.en]
        .filter(Boolean)
        .map(normalize);
      for (const name of new Set(names)) {
        if (!distinct.has(name)) distinct.set(name, []);
        distinct.get(name).push(id);
      }
    }
    for (const matches of distinct.values())
      if (matches.length > 1) for (const id of matches) sameNames.add(id);
    for (const id of orderedStops) {
      const entry = catalog.stations?.[id] || {};
      const station = network.stations[id];
      const name = dual(station.name, stationEn(id));
      const label = sameNames.has(id)
        ? name + " (" + stationContext(id) + ")"
        : name;
      stationLabels.set(id, label);
      const terminalCodes = station.name.includes("机场")
        ? [...station.name.matchAll(/T([1-9]\d*)\b/gi)].flatMap(([, number]) =>
          ["T" + number, "Terminal " + number])
        : [];
      const primary = [id, station.name, entry.en, entry.fullRoman, label, ...terminalCodes]
        .filter(Boolean).map(normalize);
      const keys = [...primary, ...(entry.aliases || []).map(normalize),
        ...(entry.officialAliases || []).map(normalize),
        ...(entry.legacyAliases || []).map(normalize)];
      primaryStopKeys.set(id, primary);
      if (sameNames.has(id)) {
        const district = catalog.places?.[districtPlaceIds[id]];
        const servingCodes = serving.get(id).flatMap((line) => [publicId(line), line.legacyId, ...(line.legacyCodes || [])]);
        const qualifiers = new Set([district?.zh, district?.en, district?.fullRoman,
          ...(district?.legacyAliases || []), ...servingCodes].filter(Boolean));
        const forms = new Set([station.name, entry.en, entry.fullRoman,
          ...(entry.legacyAliases || [])].filter(Boolean));
        for (const qualifier of qualifiers) {
          for (const form of forms) keys.push(normalize(form + " " + qualifier));
        }
      }
      // Terminal abbreviations retain their identifying number, including T3 and T4.
      if (entry.en && /\bT\d+\b/i.test(entry.en))
        keys.push(normalize(entry.en.replace(/\bT(\d+)\b/gi, "Terminal $1")));
      else if (entry.en && /\bterminal\s*\d/i.test(entry.en))
        keys.push(normalize(entry.en.replace(/\bterminal\s*(\d+)/gi, "T$1")));
      // Store documented tone-number spellings, including forms with an English facility suffix.
      const readings = [entry.tones, entry.fullRomanTones, entry.fullTones, entry.designedTones];
      for (const reading of readings.flat().filter(Boolean)) {
        const marked = normalize(reading);
        if (!marked) continue;
        keys.push(marked);
        const plain = normalize(String(reading).replace(
          /([a-z]+)([1-8])(?=[^a-z0-9]|$)/gi,
          (part, syllable) => syllable.toLowerCase() === "t" ? part : syllable,
        ));
        for (const name of new Set([entry.fullRoman, entry.en])) {
          const en = normalize(name);
          if (plain && en.includes(plain)) keys.push(en.replace(plain, marked));
        }
      }
      stopKeys.set(id, [...new Set(keys)]);
      for (const key of new Set(keys)) {
        if (!stationInputs.has(key)) stationInputs.set(key, []);
        stationInputs.get(key).push(id);
      }
      const option = element("option");
      option.value = label;
      options.append(option);
    }
    byId("trip-stations").replaceChildren(options);
  }

  function refreshSuggestions(input) {
    const query = normalize(input.value);
    const options = byId("trip-stations");
    const fragment = document.createDocumentFragment();
    const ranked = orderedStops
      .map((id) => ({
        id,
        rank: query ? stopRank(id, query) : 0,
      }))
      .filter((record) => record.rank < 3)
      .sort((a, b) => a.rank - b.rank);
    for (const { id } of ranked) {
      const option = element("option");
      option.value = stationLabels.get(id);
      // Native autocomplete also matches option labels, so a documented alias can select the canonical name.
      if (
        query &&
        !option.value.toLowerCase().includes(input.value.trim().toLowerCase())
      )
        option.label = input.value.trim() + " · " + option.value;
      fragment.append(option);
    }
    options.replaceChildren(fragment);
  }
  for (const input of [tripFrom, tripTo]) {
    input.addEventListener("input", () => refreshSuggestions(input));
    input.addEventListener("focus", () => refreshSuggestions(input));
  }
  function openTrip(startId) {
    if (startId && stationLabels.has(startId)) {
      tripFrom.value = stationLabels.get(startId);
      if (tripFrom.value === tripTo.value) tripTo.value = "";
      tripResult.replaceChildren();
    }
    if (!trip.open) trip.showModal();
    if (startId) tripTo.focus();
  }

  function openLinkedTrip() {
    const [page, from, to, preference, ...extra] = location.hash.slice(1).split("/");
    if (page !== "trip") return false;
    journeyRequest++;
    openTrip();
    if (!from && to === undefined) return true;
    let start, end;
    try {
      start = stationLabels.get(decodeURIComponent(from || ""));
      end = stationLabels.get(decodeURIComponent(to || ""));
    } catch { /* Invalid or outdated station links can still be edited in the form. */ }
    tripFrom.value = start || "";
    tripTo.value = end || "";
    const hour = extra[0] || "7";
    const validTime = preference === "time" && extra.length === 1 && ["7","12","16","18"].includes(hour);
    if (!start || !end || (extra.length && !validTime) || (preference && !Object.hasOwn(tripPreferences, preference))) {
      tripMessage("这个行程链接不完整，请重新选择车站或路径偏好。 This journey link is invalid. Choose stations and a route preference.");
      return true;
    }
    showTripPreference(preference || "balanced");
    byId("trip-form").elements.scenario.value = hour;
    byId("trip-form").requestSubmit();
    return true;
  }

  function resolveStation(input) {
    const value = normalize(input.value);
    if (!value)
      return {
        message:
          input === tripFrom
            ? "请输入起点站名。 Enter a departure station."
            : "请输入终点站名。 Enter a destination station.",
      };
    const exact = terminalQuery.test(value)
      ? orderedStops.filter((id) => stopRank(id, value) === 0)
      : stationInputs.get(value);
    if (exact?.length === 1) return { id: exact[0] };
    const matches =
      exact ||
      orderedStops.filter((id) => searchRank(stopKeys.get(id), value) < 3);
    if (matches.length === 1) return { id: matches[0] };
    return {
      message: matches.length
        ? "有多个相近站名，请选择完整站名。 Choose a specific station from the suggestions."
        : "找不到该站。 Check the station name or ID.",
    };
  }

  function tripMessage(message) {
    tripResult.replaceChildren(element("p", "trip-message", message));
  }

  function tripStationLink(id) {
    const link = routeLink("station", id);
    link.append(stationPair(id));
    return link;
  }

  function renderTrip(route, routes) {
    const summary = pair(
      "h3",
      "trip-summary",
      route.stopCount + " 站 · " + route.transfers.length + " 次换乘",
      quantity(route.stopCount, "stop") +
        " · " +
        quantity(route.transfers.length, "transfer"),
    );
    const distance = element("dl", "journey-distances");
    function metric(zh, en, value) {
      const cell = element("div");
      cell.append(pair("dt", "", zh, en), element("dd", "", value));
      distance.append(cell);
    }
    const walkKm = route.walkKm || 0;
    const designedPassage = route.walkBasis === "includes-designed-passage";
    metric("车内里程", "Rail distance", route.km.toFixed(2) + " km");
    metric(
      designedPassage ? "换乘通行距离（含设计值）¹" : route.transfers.length ? "站台直线距离下限¹" : "站台换乘距离",
      designedPassage ? "Interchange distance (includes design lengths)¹" : route.transfers.length
        ? "Straight-line platform distance (lower bound)¹"
        : "Platform-transfer distance",
      route.transfers.length && walkKm === 0
        ? "未测 / Unmeasured"
        : Math.round(walkKm * 1000) + " m",
    );
    metric(
      "图上总距离",
      "Total on map",
      (route.totalKm ?? route.km + walkKm).toFixed(2) + " km",
    );
    const list = element("ol", "trip-legs");
    for (let i = 0; i < route.legs.length; i++) {
      const leg = route.legs[i];
      const line = lineById.get(leg.lineId);
      const item = element("li");
      paintLine(item, line);
      const heading = routeLink("line", line.id, "trip-line");
      const forward = line.loop
        ? line.stations[line.stations.indexOf(leg.from) + 1] === leg.stops[1]
        : line.stations.indexOf(leg.to) >= line.stations.indexOf(leg.from);
      const terminalId = forward ? line.stations.at(-1) : line.stations[0];
      heading.append(
        tag(line),
        linePair(line),
        pair(
          "small",
          "service-chip",
          stoppingType(line),
          typeEnglish[stoppingType(line)],
        ),
      );
      // A passenger travelling inside the frequent section can board either destination.
      const termini = new Set([terminalId]);
      const boardIndex = line.stations.indexOf(leg.from);
      const alightIndex = line.stations.indexOf(leg.to);
      for (const band of line.frequencyBands || []) {
        const limits = band.between.map(id => line.stations.indexOf(id)).sort((a, b) => a - b);
        if (Math.min(boardIndex, alightIndex) >= limits[0] && Math.max(boardIndex, alightIndex) <= limits[1])
          termini.add(line.stations[forward ? limits[1] : limits[0]]);
      }
      const destination = [...termini].map(stationEn).join(" / ");
      const destinationZh = [...termini].map(id => network.stations[id].name).join("、");
      const nextStop = leg.stops[1];
      const nextIsUseful = nextStop && (line.loop || (nextStop !== terminalId && stationRole(leg.from) === "interchange"));
      const direction = pair(
        "p",
        "trip-leg-detail",
        (line.loop ? (forward ? "顺时针" : "逆时针") : termini.size > 1 ? "可乘终到" + destinationZh + "的列车" : destinationZh + "方向") + (nextIsUseful ? " · 下一站 " + network.stations[nextStop].name : ""),
        (line.loop ? (forward ? "Clockwise" : "Anticlockwise") : (termini.size > 1 ? "Board for " : "Towards ") + destination) + (nextIsUseful ? " · Next stop " + stationEn(nextStop) : ""),
      );
      const board = element("p", "trip-leg-stations");
      board.append(
        tripStationLink(leg.from),
        document.createTextNode(" → "),
        tripStationLink(leg.to),
      );
      const detail = element(
        "p",
        "trip-leg-detail",
        leg.stops.length -
          1 +
          " 站 / " +
          quantity(leg.stops.length - 1, "stop") +
          " · " +
          leg.km.toFixed(2) +
          " km",
      );
      item.append(heading, direction, board, detail);
      const timed = route.preference === "time" && route.timing?.legs[i];
      if (timed) {
        const mins = Math.round(timed.wait * 10) / 10;
        const clock = t => String(Math.floor(t/60)).padStart(2,"0") + ":" + String(t%60).padStart(2,"0");
        const sample = timed.train && timed.train + " " + clock(timed.departure) + "–" + clock(timed.arrival);
        const zh = timed.train ? "样本班次 " + sample + " · 候车 " + mins + " 分钟"
          : "规划班距 " + timed.headway + " 分钟 · 平均候车 " + mins + " 分钟";
        const en = timed.train ? "Sample train " + sample + " · " + mins + " min wait"
          : timed.headway + " min planned headway · " + mins + " min average wait";
        item.append(pair("p", "trip-leg-detail", zh, en));
      }
      const branchNote = branchGuidance(line);
      if (branchNote && leg.stops.includes(line.familyJunctionStation)) {
        item.append(element("p", "trip-leg-detail", branchNote));
      }
      const schedule =
        line.branchScheduleLabel ||
        line.peakHeadwayLabel ||
        line.serviceScheduleLabel;
      if (typeof schedule === "string" && schedule.trim()) {
        item.append(
          pair(
            "p",
            "trip-leg-detail",
            schedule.trim(),
            scheduleEn(line, schedule),
          ),
        );
      }
      if (i < route.legs.length - 1) {
        const interchange = element("p", "trip-transfer");
        interchange.append("换乘 · Change at ", tripStationLink(leg.to));
        const walk = route.transferWalks?.[i];
        if (walk?.basis === "conceptual-passage")
          interchange.append(" · 拟建通道水平长度 / Proposed horizontal passage " + Math.round(walk.passageKm*1000) +
            " m · 站台直线间距 / Direct platform separation " + Math.round(walk.horizontalKm*1000) + " m");
        else if (walk?.km > 0)
          interchange.append(
            " · 站台直线间距约 / platform separation ≈ " +
              Math.round(walk.km * 1000) +
              " m",
          );
        if (
          Number.isFinite(walk?.levelDifferenceM) &&
          walk.levelDifferenceM > 0
        )
          interchange.append(
            "（含高差 / level difference " + walk.levelDifferenceM + " m）",
          );
        item.append(interchange);
        if (stationRole(leg.to) === "interchange") {
          const design = routeLink("station", leg.to, "transfer-design-link");
          design.hash += "/transfer";
          design.textContent = "查看换乘设计 · Transfer design";
          item.append(design);
        }
      }
      list.append(item);
    }
    tripResult.replaceChildren(summary, list, distance);
    if (route.preference === "time" && route.timing) {
      const t = route.timing;
      const min = value => String(Math.round(value*10)/10);
      tripResult.append(pair("h4", "trip-estimate", "预计约 " + Math.round(t.minutes) + " 分钟",
        "About " + Math.round(t.minutes) + " minutes"));
      tripResult.append(pair("p", "trip-leg-detail",
        "运行 " + min(t.run) + " · 中途停站 " + min(t.dwell) + " · 候车 " + min(t.wait) + " · 换乘通行 " + min(t.walk) + " 分钟",
        "Running " + min(t.run) + " · Dwell " + min(t.dwell) + " · Waiting " + min(t.wait) + " · Interchange " + min(t.walk) + " min"));
      const used = new Set(route.legs.map(leg => leg.lineId));
      const notes = [];
      if ([...used].some(code => code !== "I2"))
        notes.push(["候车按能直达本段终点的列车班距折半估算。各班距为规划情景。",
          "Expected waiting is half the planned interval for trains serving both ends of each leg."]);
      for (const code of used) {
        const line = lineById.get(code);
        if ((line.frequencyBands?.length || code === "I4") && line.serviceScheduleLabel) {
          notes.push([code + " " + line.serviceScheduleLabel + "。", code + " " + scheduleEn(line, line.serviceScheduleLabel) + "."]);
        }
      }
      if (used.has("I2")) notes.push(["I2 按 " + t.date + " 当日逐班到发时刻计算候车。",
        "I2 waits follow individual train times in the " + t.date + " sample timetable."]);
      if (route.transferCount) notes.push(["换乘通行含步行和换层余量。", "Interchange time allows for walking and changing levels."]);
      tripResult.append(pair("p", "trip-caveat", notes.map(n=>n[0]).join(""), notes.map(n=>n[1]).join(" ")));
    }
    const displayed = [route];
    for (const [preference, alternative] of Object.entries(routes)) {
      if (!alternative || displayed.some(other =>
        other.transferCount === alternative.transferCount &&
        Math.abs(other.totalKm - alternative.totalKm) < 0.005 &&
        Math.abs((other.timing?.minutes || 0) - (alternative.timing?.minutes || 0)) < 0.1)) continue;
      displayed.push(alternative);
      const [zh, en] = tripPreferences[preference];
      const km = (Math.round(alternative.totalKm * 100) - Math.round(route.totalKm * 100)) / 100;
      const changes = alternative.transferCount - route.transferCount;
      const distanceDelta = Math.abs(km).toFixed(2) + " km";
      const transferDelta = Math.abs(changes);
      const kmZh = Math.abs(km) < 0.005 ? "里程相同" : (km < 0 ? "少 " : "多 ") + distanceDelta;
      const kmEn = Math.abs(km) < 0.005 ? "same distance" : distanceDelta + (km < 0 ? " shorter" : " longer");
      const changesZh = changes ? (changes < 0 ? "少换 " : "多换 ") + transferDelta + " 次" : "换乘相同";
      const changesEn = changes ? transferDelta + (changes < 0 ? " fewer" : " more") +
        (transferDelta === 1 ? " transfer" : " transfers") : "same transfers";
      const timeZh = alternative.timing ? "约 " + Math.round(alternative.timing.minutes) + " 分钟" :
        route.timing ? "该时段当日无班次" : "";
      const timeEn = alternative.timing ? "about " + Math.round(alternative.timing.minutes) + " min" :
        route.timing ? "no same-day service" : "";
      const comparison = pair("button", "trip-alternative",
        [zh, kmZh, changesZh, timeZh].filter(Boolean).join(" · "), [en, kmEn, changesEn, timeEn].filter(Boolean).join(" · "));
      comparison.type = "button";
      comparison.addEventListener("click", () => {
        showTripPreference(preference);
        renderTrip(alternative, routes);
        tripResult.querySelector(".trip-summary").focus({ preventScroll: true });
      });
      tripResult.append(comparison);
    }
    summary.tabIndex = -1;
    if (route.transfers.length)
      tripResult.append(
        element(
          "p",
          "trip-caveat",
          designedPassage ?
            "¹ 拟建通道按设计水平长度计，上下楼距离待核。其他换乘采用站台直线距离下限。 Proposed passages use design horizontal lengths. Vertical travel awaits verification. Other transfers use straight-line platform separation." :
            "¹ 站台距离取直线下限，有设计站层数据时计入高差。站内通道未测，实际步行可能更长。 Platform separation is a straight-line lower bound, including the designed level difference where available. Walking routes are unmeasured and may be longer.",
        ),
      );
    const permalink = element("a", "trip-permalink");
    const ends = [route.legs[0].from, route.legs.at(-1).to].map(encodeURIComponent);
    permalink.href = "#trip/" + ends.join("/") + (route.preference === "balanced" ? "" : "/" + route.preference);
    if (route.preference === "time" && route.timing.start !== 420) permalink.href += "/" + (route.timing.start / 60);
    permalink.append(labelPair("此行程链接 · Journey permalink"));
    tripResult.append(permalink);
    if (window.matchMedia("(max-width: 640px)").matches) {
      requestAnimationFrame(() => {
        if (!trip.open || !summary.isConnected) return;
        const board = list.querySelector(".trip-leg-stations");
        const overflow = board.getBoundingClientRect().bottom - trip.getBoundingClientRect().bottom + 22;
        if (overflow > 0) trip.scrollTop += overflow;
      });
    }
    if (location.hash.startsWith("#trip/"))
      history.replaceState(history.state, "", permalink.href);
    if (route.approximate)
      tripResult.append(
        element(
          "p",
          "trip-caveat",
          "部分区间按相邻车站位置估算。 Some rail distances are estimated from station locations.",
        ),
      );
  }

  byId("nav-trip").addEventListener("click", () => openTrip());
  byId("trip-close").addEventListener("click", () => trip.close());
  trip.addEventListener("close", () => {
    journeyRequest++;
    if (location.hash === "#trip" || location.hash.startsWith("#trip/"))
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search + "#map",
      );
  });
  trip.addEventListener("click", (event) => {
    if (event.target !== trip) return;
    const rect = trip.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      trip.close();
  });
  tripResult.addEventListener("click", (event) => {
    const link = event.target.closest("a");
    if (
      link && !link.hash.startsWith("#trip/") &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      trip.close();
      if (link.hash === location.hash) applyLocation();
    }
  });
  byId("trip-swap").addEventListener("click", () => {
    journeyRequest++;
    [tripFrom.value, tripTo.value] = [tripTo.value, tripFrom.value];
    tripResult.replaceChildren();
  });
  byId("trip-form").addEventListener("input", (event) => {
    journeyRequest++;
    if (!["preference","scenario"].includes(event.target.name)) tripResult.replaceChildren();
  });
  byId("trip-form").addEventListener("change", (event) => {
    if (!["preference","scenario"].includes(event.target.name)) return;
    showTripPreference(event.currentTarget.elements.preference.value);
    if (tripFrom.value && tripTo.value && tripResult.childElementCount) event.currentTarget.requestSubmit();
  });
  byId("trip-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const request = ++journeyRequest;
    const form = event.currentTarget;
    if (!network || !window.MetroPlanner) {
      tripMessage("线网数据载入中。 The network is loading.");
      return;
    }
    const from = resolveStation(tripFrom),
      to = resolveStation(tripTo);
    if (from.message || to.message) {
      tripMessage(from.message || to.message);
      (from.message ? tripFrom : tripTo).focus();
      return;
    }
    tripFrom.value = stationLabels.get(from.id);
    tripTo.value = stationLabels.get(to.id);
    if (from.id === to.id) {
      tripMessage(
        "起点与终点为同一站，无需乘车。 You are already at your destination.",
      );
      return;
    }
    planner ||= window.MetroPlanner.create(network, {isIslandStation: window.MetroMap.onAmoyIsland});
    const routes = Object.fromEntries(["balanced","distance","transfers"].map(preference =>
      [preference, planner.find(from.id, to.id, preference)]));
    const preference = form.elements.preference.value || "balanced";
    if (preference === "time") {
      const hour = Number(form.elements.scenario.value);
      tripMessage("正在计算预计用时。 Estimating journey time…");
      try {
        timingRequest ||= networkRevision.then(async revision => {
          const modelUrl = new URL("./assets/journey-times.json?v=7abcde720ab7", document.baseURI);
          if (revision) modelUrl.searchParams.set("network", revision.slice(0,16));
          const study = await loadJson(modelUrl.href);
          if (revision && study.networkSha256 !== revision) throw new Error("Operating study version mismatch");
          return window.MetroTimes.create(network, study, planner);
        }).catch(error => { timingRequest = null; throw error; });
        const timed = await timingRequest;
        if (journeyRequest !== request) return;
        routes.time = timed.find(from.id, to.id, hour * 60);
        for (const route of [routes.balanced, routes.distance, routes.transfers])
          if (route) route.timing = timed.estimate(route, hour * 60);
      } catch {
        if (journeyRequest === request)
          tripMessage("时分模型暂未载入，请重试或选择距离偏好。 Time estimates are unavailable. Retry or choose a distance preference.");
        return;
      }
      if (!routes.time) {
        if (location.hash.startsWith("#trip/"))
          history.replaceState(history.state, "", "#trip/" + [from.id,to.id,"time",hour].map(encodeURIComponent).join("/"));
        tripMessage("按所选出发时间与样本日班次，当日没有可用行程。 No same-day journey is available for this departure in the sample timetable.");
        return;
      }
    }
    const route = routes[preference];
    if (route) renderTrip(route, routes);
    else
      tripMessage(
        "这两个车站之间没有连通的乘车路径。 No connected route between these stations.",
      );
  });

  const fullscreen = byId("fullscreen");
  const docRoot = document.documentElement;
  const requestFullscreen =
    docRoot.requestFullscreen || docRoot.webkitRequestFullscreen;
  function syncFullscreen() {
    const active = Boolean(
      document.fullscreenElement || document.webkitFullscreenElement,
    );
    fullscreen.setAttribute("aria-pressed", String(active));
    fullscreen.title = active
      ? "退出全屏 / Exit full screen"
      : "进入全屏 / Enter full screen";
    fullscreen.setAttribute("aria-label", fullscreen.title);
    requestAnimationFrame(() => map?.refresh());
  }
  if (requestFullscreen) {
    fullscreen.addEventListener("click", async () => {
      try {
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          await (document.exitFullscreen || document.webkitExitFullscreen).call(
            document,
          );
        } else await requestFullscreen.call(docRoot);
      } catch {
        fullscreen.hidden = true;
      }
    });
    document.addEventListener("fullscreenchange", syncFullscreen);
    document.addEventListener("webkitfullscreenchange", syncFullscreen);
    syncFullscreen();
  } else fullscreen.hidden = true;

  window.addEventListener("hashchange", () => {
    applyLocation();
    if (network && !openLinkedTrip() && trip.open) trip.close();
  });
  search.addEventListener("input", renderPanel);
  content.addEventListener("click", (event) => {
    const anchor = event.target.closest("a");
    if (
      anchor &&
      anchor.pathname === location.pathname &&
      anchor.hash === location.hash &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      applyLocation();
    }
  });
  window.addEventListener("keydown", (event) => {
    if (
      event.defaultPrevented ||
      info.open ||
      trip.open ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.isComposing
    )
      return;
    if (event.target.matches?.("input,select,textarea")) {
      if (event.key === "Escape" && event.target === search) {
        event.preventDefault();
        search.value = "";
        renderPanel();
        search.blur();
      }
      return;
    }
    if (event.key === "/") {
      event.preventDefault();
      if (mobile.matches) setSheet(true);
      search.focus();
    } else if (event.key === "0") navigate("map");
    else if (event.key === "+" || event.key === "=") map?.zoomBy(1.5);
    else if (event.key === "-") map?.zoomBy(1 / 1.5);
    else if (event.key === "Escape") {
      if (mobile.matches && sheet.classList.contains("open")) setSheet(false);
      else navigate("map");
    }
  });
  document.querySelector(".brand").addEventListener("click", (event) => {
    if (
      location.hash === "#map" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      navigate("map");
    }
  });
  window.addEventListener("resize", () => map?.refresh());

  async function loadJson(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error(path + " " + response.status);
    if (path === "./assets/network.json?v=7abcde720ab7") {
      const bytes = await response.arrayBuffer();
      networkRevision = window.crypto?.subtle ? window.crypto.subtle.digest("SHA-256", bytes).then(hash =>
        Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2,"0")).join("")).catch(() => "") : Promise.resolve("");
      return JSON.parse(new TextDecoder().decode(bytes));
    }
    return response.json();
  }

  async function start() {
    alignLabels(
      document,
      ".foot-map-info .concept, #nav-info, .trip-preference legend, .key dd, .label-setting label, .info-actions a",
    );
    try {
      [network, catalog] = await Promise.all([
        loadJson("./assets/network.json?v=7abcde720ab7"),
        loadJson("./assets/names.json?v=7abcde720ab7").catch(() => ({})),
      ]);
      byId("catalog-warning").hidden = Boolean(catalog.stations);
      const keyAreas = ["厦门", "漳州", "泉州"].map(areaEn);
      if (keyAreas.every(Boolean)) {
        byId("key-areas").textContent = new Intl.ListFormat("en-GB", {
          style: "long", type: "conjunction",
        }).format(keyAreas);
        byId("key-island").textContent = areaEn("金门");
        byId("key-city").textContent = areaEn("泉州");
      }
      for (const option of byId("region-filter").options) {
        const zh = option.value || "全网",
          en = areaEn(option.value);
        option.textContent = dual(zh, en);
        const button = [...byId("region-tabs").children].find(
          (tab) => tab.dataset.region === option.value,
        );
        button.replaceChildren(
          pair("span", "", zh, en, catalog.regionDetails?.[option.value]?.labelLang),
        );
      }
      // Older links may carry a retired comparison; the current metro network has one entry point.
      const url = new URL(location.href);
      if (url.searchParams.has("plan")) {
        url.searchParams.delete("plan");
        history.replaceState(history.state, "", url);
      }
      orderedLines = [...network.lines].sort((a, b) => compareLineIds(a.id, b.id));
      islandStops = new Set(Object.entries(network.stations)
        .filter(([,station]) => window.MetroMap?.onAmoyIsland?.(station)).map(([id]) => id));
      lineById = new Map(orderedLines.map((line) => [line.id, line]));
      legacyLineIds = new Map(orderedLines.flatMap(line =>
        [line.legacyId, ...(line.legacyCodes || [])].filter(Boolean)
          .map(code => [code.toUpperCase(), line.id])));
      const seriesKey = byId("number-series");
      for (const prefix of prefixOrder) {
        if (!orderedLines.some((line) => line.id[0] === prefix)) continue;
        const item = element("div");
        item.append(element("dt", "", prefix), pair("dd", "", ...seriesLabel(prefix)));
        seriesKey.append(item);
      }
      byId("number-guide").hidden = !seriesKey.children.length;
      byId("platform-legend-row").hidden = !network.lines.some(
        (line) =>
          line.platformAnchors && Object.keys(line.platformAnchors).length,
      );
      orderedStops = Object.keys(network.stations).sort((a, b) =>
        network.stations[a].name.localeCompare(
          network.stations[b].name,
          "zh-CN",
        ),
      );
      serving = new Map(orderedStops.map((id) => [id, []]));
      for (const line of orderedLines) {
        for (const id of new Set(line.stations)) serving.get(id).push(line);
      }
      lineAreas = new Map(network.lines.map(line => [
        line.id, new Set(line.serviceAreas || line.stations.map(stationArea)),
      ]));
      if (
        mobile.matches &&
        !location.hash &&
        network.lines.some((line) => line.region === "厦门")
      ) {
        history.replaceState(
          history.state,
          "",
          location.pathname + location.search + hash("region", "厦门"),
        );
      }
      prepareTrip();
      applyLocation(Boolean(location.hash));
      map = await window.MetroMap.create(
        stage,
        { ...network, lines: orderedLines },
        {
          onStation: (id) => {
            if (serving.has(id)) navigate("station", id);
          },
          onLine: (id) => {
            if (lineById.has(id)) navigate("line", id);
          },
        },
        catalog,
      );
      openLinkedTrip();
      map.setLabels(labelMode);
      status.hidden = true;
      applyLocation(Boolean(location.hash));
    } catch (error) {
      status.textContent = "地图载入失败。 Map unavailable.";
      const retry = element("button", "retry", "重新载入 · Retry");
      retry.type = "button";
      retry.addEventListener("click", () => location.reload());
      status.append(retry);
      status.classList.add("load-error");
      status.hidden = false;
      content.setAttribute("aria-busy", "false");
      console.error("地图载入失败", error);
    }
  }
  start();
})();
