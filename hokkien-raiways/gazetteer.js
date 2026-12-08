"use strict";
(async function () {
  const count = document.getElementById("name-count");
  const list = document.getElementById("name-list");
  const input = document.getElementById("name-search");
  const filter = document.getElementById("name-type");
  const more = document.getElementById("name-more");
  const kindNames = {attested:"有据读音 · Documented reading", english:"英文导览 · Wayfinding English", provisional:"读音待核 · Pronunciation unconfirmed"};
  function node(tag, text) {
    const e = document.createElement(tag);
    if (text) e.textContent = text;
    return e;
  }
  function fold(s) {
    return String(s || "").replace(/ⁿ/g,"nn").normalize("NFKD").toLowerCase()
      .replace(/[\u0300\u0301\u0302\u0304\u0306\u0308\u030b\u030c\u030d]/g,"")
      .replace(/o\u0358/g,"oo")
      .replace(/[aeiou\u0303]+/g, nucleus => nucleus.includes("\u0303") ? nucleus.replace(/\u0303/g,"")+"nn" : nucleus)
      .replace(/[\s\p{P}·]+/gu,"");
  }
  function omitTones(s) {
    return String(s).replace(/[a-z]+[1234578]/gi, part => /^t\d$/i.test(part) ? part : part.slice(0, -1));
  }
  function matchesName(key, query) {
    let at=key.indexOf(query);
    while(at!==-1) {
      const after=key[at+query.length], before=key[at-1];
      const breaksNasal=query.endsWith("n") && !query.endsWith("nn") && (after==="n" || after==="g") || query.startsWith("n") && before==="n";
      if (!breaksNasal) return true;
      at=key.indexOf(query,at+1);
    }
    return false;
  }
  function textOf(value) {
    return Array.isArray(value) ? value.join(" · ") : value || "";
  }
  async function json(path) {
    const result = await fetch(path);
    if (!result.ok) throw new Error("Could not load names");
    return result.json();
  }
  try {
    const [catalog, network, geography] = await Promise.all([json("./assets/names.json?v=7abcde720ab7"),json("./assets/network.json?v=7abcde720ab7"),json("./assets/national-places.json?v=7abcde720ab7")]);
    const rows = [];
    const groups = new Map([
      ["A", ["厦门市内", catalog.regions["厦门"]+" Urban Rail"]],
      ["C", ["漳州市内", catalog.regions["漳州"]+" Urban Rail"]],
      ["T", ["泉州市内", catalog.regions["泉州"]+" Urban Rail"]],
      ["K", ["跨城市域", "Cross-city Regional Rail"]],
      ["I", ["国铁城际", "National Intercity Rail"]],
    ]);
    function areaName(area) {
      return [area,catalog.regions[area]].filter(Boolean).join(" · ");
    }
    function add(type, id, zh, record, region="", line=null, serviceAreas=[]) {
      if (!record?.fullRoman) return;
      const keys=[zh,record.legacyId,record.fullRoman,record.fullTones,record.fullRomanTones,record.designedTones,record.en,record.tones,...(record.aliases || []),...(record.officialAliases || []),...(record.legacyAliases || [])].filter(Boolean).map(fold);
      const codes = line ? [...new Set([id,...(line.legacyCodes || []),...(record.legacyCodes || []),record.legacyId].filter(Boolean))] : [];
      const codeKeys = codes.map(fold);
      const names = keys.filter(key => !codeKeys.includes(key));
      for (const code of codeKeys) {
        for (const name of names) keys.push(code+name, name+code);
      }
      const group = line ? line.id[0] : "";
      const groupLabel = groups.get(group);
      keys.push(...codeKeys, ...serviceAreas.map(area => fold(areaName(area))));
      if (groupLabel) keys.push(...groupLabel.map(fold));
      if (record.context)
        keys.push(fold(zh+" "+record.context.zh), fold(record.en+" "+record.context.en));
      if (typeof record.tones==="string") {
        const bare=omitTones(record.tones);
        keys.push(fold(bare));
        if (record.en.toLowerCase().includes(bare.toLowerCase())) {
          const pos=record.en.toLowerCase().indexOf(bare.toLowerCase());
          keys.push(fold(record.en.slice(0,pos)+record.tones+record.en.slice(pos+bare.length)));
        }
      }
      rows.push({type,id,zh,region,record,keys,codes,group,groupLabel,serviceAreas});
    }
    for (const line of network.lines) add("line",line.id,line.name,catalog.lines[line.id],"",line,line.serviceAreas);
    for (const [id,station] of Object.entries(network.stations)) add("station",id,station.name,catalog.stations[id],station.region,null,[station.serviceArea]);
    for (const place of geography.places) add("place",place.id,place.name,catalog.places[place.id],"");
    for (const [zh,en] of Object.entries(catalog.regions || {})) {
      if (!rows.some(e => e.type==="place" && e.zh===zh)) {
        const detail = catalog.regionDetails?.[zh] || {en,kind:"english"};
        add("place","",zh,detail,"");
      }
    }
    const lineOptions = document.createElement("optgroup");
    lineOptions.label="线路分组 · Line groups";
    for (const [prefix,label] of groups) {
      const option=node("option",prefix+" · "+label.join(" / "));
      option.value="line-"+prefix;
      lineOptions.append(option);
    }
    filter.append(lineOptions);
    function href(a,url) { a.href=url;return a; }
    function card(row) {
      const entry=node("article");entry.className="name-entry";
      const title=node("h2",row.type==="line" ? row.id+"  "+row.zh : row.zh);entry.append(title);
      const en=node("div",row.record.en);en.lang=row.record.labelLang;entry.append(en);
      if(row.record.context) {
        const area=node("div",row.record.context.zh+" · "+row.record.context.en);
        area.className="name-area";entry.append(area);
      }
      const details=node("details");
      const basisLabels={"historical-name":"历史英文名 · Historical English name","designed-reading":"本图拟读 · Reading assigned for this atlas","local-reading":"当地读法 · Documented local reading","attested-Amoy":"厦门话有据词音 · Documented Amoy reading"};
      details.append(node("summary",basisLabels[row.record.basis] || (row.type==="line" ? "线路名称 · Line name" : kindNames[row.record.kind] || "名称依据 · Name details")));
      const terms=node("dl");
      function field(label,value) {
        if (textOf(value)) terms.append(node("dt",label),node("dd",textOf(value)));
      }
      field("所在地 · Location",row.region && areaName(row.region));
      if (row.groupLabel) field("线路分组 · Line group",row.groupLabel.join(" · "));
      if (row.codes.length > 1) field("旧图编号 · Earlier atlas codes",row.codes.slice(1));
      if (row.type==="line" || row.serviceAreas.some(area => area !== row.region)) {
        field("服务区域 · Service area",row.serviceAreas.map(areaName).join(" / "));
      }
      field("英文构词 · Guide elements", row.record.displayParts.map(part => part.zh + " " + part.en).join(" · "));
      field("完整闽南语拼写 · Full Hokkien spelling",row.record.fullRoman);
      field("注音范围 · Transcribed element",row.record.pronunciationScope);
      field("宽式音标 · Broad IPA",row.record.ipa);
      field("本调 · Citation tones",row.record.fullTones || row.record.fullRomanTones || row.record.tones);
      field("拟读音标 · Assigned IPA",row.record.designedIpa);
      field("拟读本调 · Assigned citation tones",row.record.designedTones);
      field("通行异名 · Established aliases",row.record.officialAliases);
      details.append(terms);
      if (row.record.note) details.append(node("p",row.record.note));

      const links=node("div");links.className="name-sources";
      for (const [index,src] of [...new Set([...(row.record.wayfindingSources || []),...(row.record.sources || [])])].entries()) {
        const u = typeof src==="string" ? src : src.url;
        if (!/^https?:\/\//.test(u || "")) continue;
        links.append(href(node("a","来源 "+(index+1)+" · Source "+(index+1)),u));
      }
      if (row.type!=="place") links.append(href(node("a","在地图查看 · View on map"),"./#"+row.type+"/"+encodeURIComponent(row.id)));
      details.append(links);entry.append(details);
      return entry;
    }
    let limit=48;
    let selected=null;
    function activateHash(){
      const [type,encodedId]=(location.hash.slice(1)||"").split("/");
      let id;
      try {id=decodeURIComponent(encodedId||"");} catch {id="";}
      selected=(type==="line"
        ? rows.find(r=>r.type==="line" && r.codes.includes(id.toUpperCase()))
        : rows.find(r=>r.type===type && r.id===id)) || null;
      if (selected && selected.id!==id) history.replaceState(null,"","#"+type+"/"+encodeURIComponent(selected.id));
      if (selected) {filter.value=selected.type;input.value=selected.zh;}
      render();
      if (selected) list.querySelector("details")?.setAttribute("open","");
    }
    function render() {
      const q=fold(input.value);
      const choice=filter.value;
      const lineGroup=choice.startsWith("line-") ? choice.slice(5) : "";
      const subset=rows.filter(r=>(!selected || r===selected) &&
        (!choice || (lineGroup ? r.group===lineGroup : r.type===choice)) &&
        (!q || r.keys.some(k=>matchesName(k,q))));
      if(q) {
        const exact = row => [row.zh,row.record.en,row.record.fullRoman,...row.codes].some(name => fold(name)===q);
        subset.sort((a,b) => Number(exact(b))-Number(exact(a)));
      }
      count.textContent=subset.length+" 项 · "+subset.length+(subset.length===1 ? " entry" : " entries");
      const cards=[];
      let previousGroup="";
      for (const row of subset.slice(0,limit)) {
        if (choice==="line" && !selected && row.group !== previousGroup) {
          const label=node("h2",row.group+" · "+row.groupLabel.join(" / "));
          label.className="name-group";
          cards.push(label);
          previousGroup=row.group;
        }
        cards.push(card(row));
      }
      list.replaceChildren(...cards);
      more.hidden=limit>=subset.length;
    }
    function reset(){limit=48;selected=null;if(location.hash) history.replaceState(null,"",location.pathname+location.search);render();}
    input.addEventListener("input",reset);filter.addEventListener("change",reset);
    more.addEventListener("click",()=>{limit+=48;render();});
    window.addEventListener("hashchange",activateHash);
    activateHash();
  } catch {
    count.textContent="地名加载失败，请刷新页面。Names could not be loaded.";
  }
})();
