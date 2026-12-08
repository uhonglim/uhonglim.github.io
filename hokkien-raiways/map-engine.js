/* Geographic positions in the atlas use a local, north-up projection in WGS84. */
window.MetroMap = (() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const defaultCore = {left:-1948.582524, top:-1552.590361, width:5925.281553, height:3936.144578};
  const metersPerUnit = 111320 * Math.cos(24.5975 * Math.PI / 180) * .515 / 2048;
  const project = (lon, lat) => ({x:(lon - 117.91)*2048/.515, y:(24.805 - lat)*1815/.415});
  // Xiamen Island's coastline from the archived regional-water.geojson land mask.
  // The 0.002-degree simplification classifies the same stations as the full polygon.
  const islandCoast = [
    [118.1945,24.5289],[118.1968,24.4822],[118.1913,24.4825],[118.1960,24.4803],
    [118.1908,24.4708],[118.1857,24.4725],[118.1687,24.4527],[118.1320,24.4240],
    [118.0860,24.4355],[118.0662,24.4614],[118.0728,24.4795],[118.0702,24.4794],
    [118.0691,24.4849],[118.0710,24.4974],[118.0836,24.5060],[118.0731,24.5015],
    [118.0852,24.5339],[118.0915,24.5373],[118.0876,24.5405],[118.0933,24.5467],
    [118.0976,24.5418],[118.1014,24.5443],[118.0970,24.5499],[118.1020,24.5552],
    [118.1403,24.5598],[118.1530,24.5472],[118.1709,24.5426],[118.1652,24.5358],
    [118.1698,24.5282],[118.1690,24.5234],[118.1608,24.5189],[118.1615,24.5159],
    [118.1702,24.5200],[118.1773,24.5284],[118.1748,24.5410],[118.1837,24.5340],
    [118.1854,24.5358],[118.1903,24.5330],[118.1900,24.5278],[118.1909,24.5302],
  ];
  function onAmoyIsland({lon,lat}) {
    let inside=false;
    for(let i=0,j=islandCoast.length-1;i<islandCoast.length;j=i++) {
      const [x,y]=islandCoast[i], [px,py]=islandCoast[j];
      if((y>lat)!==(py>lat) && lon<(px-x)*(lat-y)/(py-y)+x) inside=!inside;
    }
    return inside;
  }
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const lineColor = line => line.familyColor || line.color;
  function proposedEntrances(station) {
    if(!Array.isArray(station.proposedEntrances)) return [];
    return station.proposedEntrances.filter(entrance =>
      entrance?.status === 'concept' && Array.isArray(entrance.point) &&
      entrance.point.length === 2 && entrance.point.every(Number.isFinite));
  }
  function element(tag, attributes={}, parent=null) {
    const item=document.createElementNS(SVG,tag);
    for(const [key,value] of Object.entries(attributes)) item.setAttribute(key,value);
    if(parent) parent.appendChild(item);
    return item;
  }
  function textNode(parent,value,attrs) {
    const item=element('text',attrs,parent);item.textContent=value;return item;
  }
  function surveyedPath(segment) {
    return segment.map(([lon, lat], i) => {
      const point = project(lon, lat);
      return (i === 0 ? "M" : "L") + point.x.toFixed(3) + "," + point.y.toFixed(3);
    }).join("");
  }
  function bounds(points) {
    return {x0:Math.min(...points.map(p=>p.x)), y0:Math.min(...points.map(p=>p.y)),
      x1:Math.max(...points.map(p=>p.x)), y1:Math.max(...points.map(p=>p.y))};
  }
  const placeNames = [
    ['漳州',117.64,24.546],['厦门',118.123,24.456],['泉州',118.595,24.928],['金门',118.37,24.47],
    ['角美',117.888,24.546],['晋江',118.548,24.79],['同安',118.14,24.752],
    ['海沧',118.012,24.477],['集美',118.101,24.587],['翔安',118.265,24.653],
    ['九龙江口',117.98,24.398],['泉州湾',118.751,24.84],['同安湾',118.192,24.59],
    ['厦门湾',118.235,24.43]
  ];
  function create(container,network,callbacks={},namesCatalog={}) {
    let catalog=namesCatalog || {};
    const enValue=entry=>typeof entry==='string'?entry:entry?.en||entry?.fullRoman||'';
    const placeEntry=(name,id)=>{
      if(id)return catalog.places?.[id];
      return catalog.regionDetails?.[name] || catalog.geography?.[name] || catalog.regions?.[name];
    };
    const paired=(zh,en)=>en ? zh+' · '+en : zh;
    const lineName=line=>{
      const translation=catalog.lines?.[line.id];
      return paired(translation?.zh||line.familyName||line.name,enValue(translation)||translation?.familyEn);
    };
    function labelNode(parent,name,entry,attributes) {
      const english=enValue(entry);
      const node=element('g',attributes,parent);
      const zh=textNode(node,name,{'lang':'zh-Hans'});
      const en=textNode(node,english,{'lang':entry?.labelLang||'en','font-family':'Arial,Helvetica,sans-serif','font-weight':500,'letter-spacing':0,fill:'#e5e9e6'});
      return {node,zh,en,name,english};
    }

    let core=defaultCore,world=defaultCore,countryRect=null;
    let national=null,nationalRequest=null;
    const compactViewport=window.matchMedia('(max-width: 1060px)');
    const entryView=window.location.hash;
    const routes=network.lines;
    const lineById=new Map(routes.map(l=>[l.id,l]));
    const stops=new Map(Object.entries(network.stations).map(([id,s])=>[id,{...s,id,...project(s.lon,s.lat),lines:[],endpoint:false,terminalLines:[]}]));
    const islandStops=new Set([...stops.values()].filter(onAmoyIsland).map(stop=>stop.id));
    const islandBounds=bounds(islandCoast.map(([lon,lat])=>project(lon,lat)));
    const routeBounds=new Map();
    for(const l of routes) {
      l.stations.forEach((id,i)=>{
        const p=stops.get(id);p.lines.push(l.id);
        if(!l.loop&&(i===0||i===l.stations.length-1)) {p.endpoint=true;p.terminalLines.push(l.id);}
      });
      const points=l.segments.flat().map(([x,y])=>project(x,y)).concat(l.stations.map(id=>stops.get(id)));
      if(points.length) routeBounds.set(l.id,bounds(points));
    }
    const regionStops = new Map();
    const regionLines = new Map();
    for (const stop of stops.values()) {
      const city = stop.serviceArea || (stop.region === '金门' ? '泉州' : stop.region);
      if (!city) continue;
      if (!regionStops.has(city)) {
        regionStops.set(city, []);
        regionLines.set(city, new Set());
      }
      regionStops.get(city).push(stop);
      for (const id of stop.lines) regionLines.get(city).add(id);
    }
    const regionBounds = new Map([...regionStops].map(([name,points])=>[name,bounds(points)]));
    function boundsForLines(ids) {
      const corners=[];
      for(const id of ids) {
        const rect=routeBounds.get(id);
        if(rect) corners.push({x:rect.x0,y:rect.y0},{x:rect.x1,y:rect.y1});
      }
      return corners.length ? bounds(corners) : null;
    }
    // Fit urban and regional services while intercity lines remain available.
    const coreLines=routes.filter(line=>{
      if(typeof line.core==='boolean') return line.core;
      if(line.scope) return !['national','全国'].includes(line.scope);
      return line.system !== 'intercity' && line.serviceType !== 'intercity';
    });
    // With no lines yet, frame the three cities.
    const whole=boundsForLines(coreLines.map(line=>line.id)) || (stops.size ? bounds([...stops.values()]) :
      {x0:defaultCore.left+defaultCore.width*.2,y0:defaultCore.top+defaultCore.height*.2,x1:defaultCore.left+defaultCore.width*.8,y1:defaultCore.top+defaultCore.height*.8});
    const svg=element('svg',{width:'100%',height:'100%',role:'group',tabindex:0,
      'aria-label':'闽南铁路互动地图 · Hokkien rail map. 方向键平移，加减键缩放，Home 键恢复当前视野。Use arrow keys to pan, plus and minus to zoom, Home to reset the view.','class':'metro-map-canvas'});
    Object.assign(svg.style,{display:'block',position:'absolute',inset:'0',width:'100%',height:'100%',touchAction:'none',userSelect:'none',background:'#333637',cursor:'grab',outlineOffset:'-3px'});
    container.prepend(svg);
    const scene=element('g',{},svg);
    function imageRect(node,rect) {
      for(const [key,value] of Object.entries({x:rect.left,y:rect.top,width:rect.width,height:rect.height}))node.setAttribute(key,value);
    }
    function mapImage(parent,rect) {
      const node=element('image',{preserveAspectRatio:'none','pointer-events':'none'},parent);
      imageRect(node,rect);return node;
    }
    const distant=element('g',{'pointer-events':'none'},scene);
    const nationalOverview=mapImage(distant,core),nationalVector=mapImage(distant,core);
    const coreGroup=element('g',{'pointer-events':'none'},scene);
    const preview=mapImage(coreGroup,core);preview.setAttribute('href','./assets/regional-overview.webp');
    const vector=mapImage(coreGroup,core);vector.setAttribute('opacity','0');
    // Matches analysis/crop_island_basemap.py. This image contains the same regional paths.
    const islandTile={left:275,top:760,width:1200,height:1240};
    const islandVector=mapImage(coreGroup,islandTile);
    let islandVectorReady=false,islandVectorFailed=false;
    islandVector.addEventListener('load',()=>{islandVectorReady=true;schedule();});
    islandVector.addEventListener('error',()=>{islandVectorFailed=true;schedule();});
    let vectorReady=false,nationalOverviewReady=false,nationalVectorReady=false;
    vector.addEventListener('load',()=>{vectorReady=true;schedule();});
    nationalOverview.addEventListener('load',()=>{nationalOverviewReady=true;schedule();});
    nationalVector.addEventListener('load',()=>{nationalVectorReady=true;schedule();});
    const boundary=element('g',{'pointer-events':'none','aria-hidden':'true','data-map-boundary':'national',opacity:.37},scene);
    let boundaryOuter=null,boundaryInner=null;
    const trackGroup=element('g',{'stroke-linecap':'round','stroke-linejoin':'round',fill:'none'},scene);
    const tracks=new Map();
    for(const l of routes) {
      const group=element('g',{'data-map-line':l.id},trackGroup);
      const path=l.segments.map(surveyedPath).join(' ');
      const style={d:path,'vector-effect':'non-scaling-stroke'};
      const outer=element('path',{...style,stroke:'#16191b','stroke-width':6.1,'pointer-events':'none'},group);
      const paint=element('path',{...style,stroke:lineColor(l),'stroke-width':3.5,'pointer-events':'none'},group);
      const hit=element('path',{...style,stroke:'transparent','stroke-width':13,'pointer-events':'stroke',cursor:'pointer'},group);
      const title=element('title',{},group);
      const islandSegments=l.segments.filter((_,i)=>islandStops.has(l.stations[i])&&islandStops.has(l.stations[i+1]));
      const islandPositions=islandSegments.flatMap(segment=>[.5,.35,.65,.2,.8,.1,.9,.425,.575].map(t=>project(...segment[Math.floor((segment.length-1)*t)])));
      tracks.set(l.id,{group,outer,paint,hit,title,islandSegments,islandPositions});
    }
    const names=element('g',{'pointer-events':'none','font-family':'"PingFang SC","Microsoft YaHei",sans-serif','text-anchor':'start'},svg);
    const geography=placeNames.map(([name,lon,lat])=>{
      const major=['厦门','漳州','泉州'].includes(name);
      const size=major?16:12;
      const label=labelNode(names,name,placeEntry(name),{
        'data-map-place':name,fill:major?'#fff':'#d4dcda','font-size':size,
        'font-weight':600,stroke:'#23292a','stroke-width':3.2,'paint-order':'stroke',opacity:major?.96:.84
      });
      return {...label,major,size,pos:project(lon,lat)};
    });
    const nationalGeo=[];
    const platformLayer=element('g',{},svg);
    const platforms=[];
    for(const line of routes) {
      for(const [id,anchor] of Object.entries(line.platformAnchors||{})) {
        const station=stops.get(id);
        if(!station || !station.lines.includes(line.id) || !Array.isArray(anchor) || !Number.isFinite(anchor[0]) || !Number.isFinite(anchor[1]))continue;
        const [lon,lat]=anchor;
        const north=(lat-station.lat)*111195;
        const east=(lon-station.lon)*111195*Math.cos((lat+station.lat)*Math.PI/360);
        if(Math.hypot(east,north)<=80)continue;
        const group=element('g',{'data-map-platform':id,'data-platform-line':line.id,cursor:'pointer',display:'none'},platformLayer);
        const link=element('line',{stroke:'#d1d4cb','stroke-width':1.15,'stroke-dasharray':'2.5 2','pointer-events':'none'},group);
        const marker=element('circle',{r:3.2,stroke:'#f7f3e8','stroke-width':1.1,fill:lineColor(line)},group);
        const hit=element('circle',{r:5.5,fill:'transparent','pointer-events':'all'},group);
        const title=element('title',{},group);
        platforms.push({id,lineId:line.id,station,point:project(lon,lat),group,link,marker,hit,title});
      }
    }
    const stationLayer=element('g',{},svg);
    const captionLayer=element('g',{'pointer-events':'none','font-family':'"PingFang SC","Microsoft YaHei",Arial,sans-serif','paint-order':'stroke','stroke-linejoin':'round'},svg);
    const entrances=[];
    const accessLayers=new Map();
    for(const station of stops.values()) {
      const paths=station.accessPaths || [];
      if(paths.length) {
        const layer=element('g',{'data-access-station':station.id,display:'none','pointer-events':'none',fill:'none','stroke-linecap':'round','stroke-linejoin':'round'},scene);
        for(const path of paths) {
          if(!['concept','existing'].includes(path.status) || !Array.isArray(path.points) || path.points.length<2)continue;
          const style={d:surveyedPath(path.points),'vector-effect':'non-scaling-stroke'};
          element('path',{...style,stroke:'#1a2425','stroke-width':5},layer);
          const stroke=path.status==='concept'?{stroke:'#f6bd52','stroke-dasharray':'3.5 3.5'}:{stroke:'#aee8da'};
          const line=element('path',{...style,...stroke,'stroke-width':2.7,'data-access-path':path.kind,'data-status':path.status},layer);
          element('title',{},line).textContent=paired(path.nameZh,path.nameEn);
        }
        accessLayers.set(station.id,layer);
      }
      for(const entrance of proposedEntrances(station)) {
        const group=element('g',{'data-map-entrance':entrance.id,'data-entrance-station':station.id,display:'none','pointer-events':'none'},stationLayer);
        element('path',{d:'M0 -6.5 L6.5 0 L0 6.5 L-6.5 0 Z',fill:'#f8c969',stroke:'#282519','stroke-width':2},group);
        const caption=labelNode(captionLayer,entrance.nameZh,{en:entrance.nameEn},{
          display:'none','font-size':12,fill:'#ffdc97',stroke:'#202527','stroke-width':3.15,'font-weight':600
        });
        const title=element('title',{},group);
        title.textContent=paired(entrance.nameZh,entrance.nameEn);
        entrances.push({station,group,caption,point:project(...entrance.point),id:entrance.id});
      }
    }
    const stopNodes=new Map();
    for(const s of stops.values()) {
      s.interchange = s.role ? s.role === 'interchange' : s.lines.length >= 2;
      s.overviewInterchange = s.role ? s.interchange : s.lines.length >= 3;
      const g=element('g',{'data-map-station':s.id,'data-station-role':s.role||(s.interchange?'interchange':'local'),cursor:'pointer'},stationLayer);
      const color=lineColor(lineById.get(s.lines[0]));
      const disc=element('circle',{r:3,fill:'#262a2a',stroke:color,'stroke-width':1.7},g);
      const center=element('circle',{r:1.5,fill:'#22262a','pointer-events':'none'},g);
      const hit=element('circle',{r:8,fill:'transparent','pointer-events':'all'},g);
      const title=element('title',{},g);
      const caption=labelNode(captionLayer,s.name,catalog.stations?.[s.id],{
        'data-map-caption':s.id,'font-size':12,fill:'#fff',stroke:'#141819','stroke-width':3.15,'font-weight':600
      });
      stopNodes.set(s.id,{g,disc,center,caption,hit,title});
    }
    // A shared station pair alone is insufficient: both platform positions and the
    // entire surveyed centerline must coincide, allowing the reverse direction.
    const spansByEnds=new Map();
    for(const line of routes) {
      for(let i=0;i<line.stations.length-1;i++) {
        const a=line.stations[i],b=line.stations[i+1],points=line.segments[i];
        if(a===b||!points||points.length<2)continue;
        const ends=a<b?[a,b]:[b,a];
        const platforms=ends.map(id=>line.platformAnchors?.[id]||[stops.get(id).lon,stops.get(id).lat]);
        const key=JSON.stringify([ends,platforms]);
        const ordered=a<b?points:points.slice().reverse();
        const peers=spansByEnds.get(key)||[];
        let span=peers.find(other=>other.points.length===ordered.length&&ordered.every((p,j)=>
          p[0]===other.points[j][0]&&p[1]===other.points[j][1]));
        if(!span){span={points:ordered,brands:new Map()};peers.push(span);spansByEnds.set(key,peers);}
        const family=line.familyId||line.id;
        if(!span.brands.has(family))span.brands.set(family,[]);
        span.brands.get(family).push(line.id);
      }
    }
    const badgeLayer=element('g',{'pointer-events':'none','aria-hidden':'true','font-family':'Arial,Helvetica,sans-serif','font-weight':700,'font-size':10.5},svg);
    const railCodes=new Map();
    function regionalCode(line) {
      if (railCodes.has(line.id)) return railCodes.get(line.id);
      const node=element('g',{'data-rail-code':line.id,'pointer-events':'all',cursor:'pointer'},badgeLayer);
      const short=(line.familyName||line.name).replace(/线$/,'');
      element('rect',{x:-short.length*5.5-4,y:-7.5,width:short.length*11+8,height:15,rx:3,fill:'#1c2022',stroke:lineColor(line),'stroke-width':1.8},node);
      textNode(node,short,{y:3.5,'text-anchor':'middle',fill:'#fff'});
      const path=tracks.get(line.id).paint;
      const length=path.getTotalLength();
      const positions=Array.from({length:31},(_,i)=>(i+0.5)/31)
        .sort((a,b)=>Math.abs(a-.5)-Math.abs(b-.5)).map(t=>path.getPointAtLength(t*length));
      element('title',{},node).textContent=lineName(line);
      const islandPositions=tracks.get(line.id).islandPositions||[];
      const badge={node,positions,islandPositions};
      railCodes.set(line.id,badge);
      return badge;
    }
    const badges=new Map(),sharedSpans=[];
    for(const peers of spansByEnds.values()) for(const span of peers) {
      if(span.brands.size<2)continue;
      const ids=[...span.brands.keys()],key=ids.join('/');
      if(!badges.has(key)) {
        const g=element('g',{'data-shared-brands':key,display:'none'},badgeLayer);
        const stem=element('line',{stroke:'#cad0ce','stroke-width':1},g);
        const short=id=>lineById.get(span.brands.get(id)[0]).familyName.replace(/线$/,'');
        const width=ids.reduce((w,id)=>w+short(id).length*11+8,4);
        element('rect',{x:-width/2,y:-8,rx:3,width,height:16,fill:'#1c2022',stroke:'#84908c','stroke-width':.65},g);
        let left=-width/2+2;
        for(const id of ids){
          const part=short(id).length*11+8;
          textNode(g,short(id),{x:left+part/2,y:3.6,'text-anchor':'middle',fill:lineColor(lineById.get(span.brands.get(id)[0]))});
          left+=part;
        }
        badges.set(key,{g,stem,width});
      }
      const path=span.points.map(([lon,lat])=>project(lon,lat));
      const lengths=path.slice(1).map((p,i)=>Math.hypot(p.x-path[i].x,p.y-path[i].y));
      const length=lengths.reduce((a,b)=>a+b,0);
      let remaining=length/2;
      for(let i=0;i<lengths.length;i++){
        const d=lengths[i];if(!d)continue;
        if(remaining>d){remaining-=d;continue;}
        const u=(path[i+1].x-path[i].x)/d,v=(path[i+1].y-path[i].y)/d;
        sharedSpans.push({badge:badges.get(key),brands:span.brands,length,
          mid:{x:path[i].x+remaining*u,y:path[i].y+remaining*v},nx:-v,ny:u});
        break;
      }
    }
    const hud=element('g',{'pointer-events':'none','aria-hidden':'true','font-family':'Arial,Helvetica,sans-serif'},svg);
    const north=element('g',{},hud);
    element('circle',{r:14,cy:1,fill:'#111517','fill-opacity':.72,stroke:'#b1b6b5','stroke-opacity':.3},north);
    element('path',{d:'M0-7 -4.5 7 0 4.5 4.5 7Z',fill:'#f3f4ef'},north);
    textNode(north,'N',{x:0,y:-19,'text-anchor':'middle','font-size':10,'font-weight':700,fill:'#fff',stroke:'#202527','stroke-width':2,'paint-order':'stroke'});
    const bar=element('g',{},hud);
    const scalePanel=element('rect',{y:-18,height:24,rx:2,fill:'#111517','fill-opacity':.7},bar);
    const scaleLine=element('path',{fill:'none',stroke:'#e8ebe7','stroke-width':1.5},bar);
    const scaleText=textNode(bar,'',{'font-size':10,fill:'#f4f4f1','text-anchor':'middle'});
    const state={width:0,height:0,scale:1,maxScale:8,minScale:.18,cx:0,cy:0,home:1,country:false,island:false,rail:false,services:null,serviceBounds:null,focusStop:null,region:null,line:null,station:null,labels:'auto',fit:true};
    let pending=0;
    const ctx=document.createElement('canvas').getContext('2d');
    const labelWidths=new Map();
    function measure(s,size,latin=false) {
      const k=(latin?'en':'zh')+size+'|'+s;
      if(!labelWidths.has(k)){
        ctx.font=latin?'500 '+size+'px Arial,Helvetica,sans-serif':'600 '+size+'px "PingFang SC","Microsoft YaHei",sans-serif';
        labelWidths.set(k,ctx.measureText(s).width);
      }
      return labelWidths.get(k);
    }
    const englishLayouts=new Map();
    function englishRows(value,size,maxWidth) {
      const key=size+'|'+maxWidth+'|'+value;
      if(englishLayouts.has(key))return englishLayouts.get(key);
      const rows=[];
      let row='';
      // Preserve the printed spelling if a long name wraps at a space or hyphen.
      for(const word of value.trim().match(/[^ -]+-?| +/g)||[]){
        if(row.trim() && word.trim() && measure(row+word,size,true)>maxWidth){
          rows.push(row.trim());row='';
        }
        row+=word;
      }
      if(row.trim())rows.push(row.trim());
      const width=Math.max(0,...rows.map(line=>measure(line,size,true)));
      const result={rows,width};
      englishLayouts.set(key,result);
      return result;
    }
    function labelMetrics(label,size) {
      const latinSize=Math.max(10,Math.round(size*.81));
      const en=englishRows(label.english,latinSize,state.width<550?164:220);
      return {size,latinSize,rows:en.rows,width:Math.max(measure(label.name,size),en.width),
        top:size+1,bottom:en.rows.length?en.rows.length*(latinSize+2)+4:4};
    }
    function placeLabel(label,x,y,metrics) {
      set(label.node,'transform','translate('+x.toFixed(1)+' '+y.toFixed(1)+')');
      set(label.zh,'font-size',metrics.size);
      set(label.en,'font-size',metrics.latinSize);
      set(label.en,'y',metrics.latinSize+2);
      const layout=metrics.rows.join('\n');
      if(label.layout!==layout){
        set(label.node,'aria-label',paired(label.name,label.english));
        label.en.replaceChildren();
        metrics.rows.forEach((row,i)=>{
          const span=element('tspan',{x:0,dy:i?'1.2em':0},label.en);
          span.textContent=row;
        });
        label.layout=layout;
      }
      set(label.node,'display','inline');
    }
    function setNames(updated) {
      catalog=updated||{};
      for(const s of stops.values()){
        const visual=stopNodes.get(s.id),entry=catalog.stations?.[s.id],english=enValue(entry);
        visual.caption.english=english;
        set(visual.caption.en,'lang',entry?.labelLang||'en');
        const badges=[...new Set(s.lines.map(id=>lineById.get(id).familyName))].join(' / ');
        visual.title.textContent=paired(s.name,english)+' · '+badges;
        visual.g.setAttribute('aria-label',visual.title.textContent);
      }
      for(const l of routes){
        const t=tracks.get(l.id);
        t.title.textContent=lineName(l);
        t.group.setAttribute('aria-label',t.title.textContent);
      }
      for(const f of platforms){
        const station=paired(f.station.name,enValue(catalog.stations?.[f.id]));
        f.title.textContent=station+' · '+lineName(lineById.get(f.lineId))+' · 站台 / Platform';
        f.group.setAttribute('aria-label',f.title.textContent);
      }
      for(const item of geography.concat(nationalGeo)){
        const entry=placeEntry(item.name,item.id);
        item.english=enValue(entry);
        set(item.en,'lang',entry?.labelLang||'en');
      }
      schedule();
    }
    const controls=container.parentElement.querySelector('.map-controls');
    function planFit(rect,minSpan=90,reservedRight=0) {
      const narrow=state.width<550;
      const preferredX = Math.min(state.width * .11, narrow ? 30 : 68);
      const minCoverScale = Math.max(state.width / world.width, state.height / world.height);
      const spareX = (state.width - minCoverScale * (rect.x1 - rect.x0)) / 2;
      const px = narrow ? clamp(spareX, 10, preferredX) : preferredX;
      const py = Math.min(state.height * .105, narrow ? 30 : 54);
      return Math.min((state.width-2*px-reservedRight)/Math.max(minSpan,rect.x1-rect.x0),(state.height-2*py)/Math.max(minSpan,rect.y1-rect.y0));
    }
    function fitRect(rect,minSpan,reservedRight=0) {
      state.cx=(rect.x0+rect.x1)/2;state.cy=(rect.y0+rect.y1)/2;
      state.scale=clamp(planFit(rect,minSpan,reservedRight),state.minScale,state.maxScale);
      state.cx+=reservedRight/(2*state.scale);
    }
    const maxZoom=()=>Math.max(state.home*17,accessLayers.has(state.station)?16:5.5);
    function fitSelection() {
      state.maxScale=maxZoom();
      const stopId=state.station||(!state.line&&state.focusStop);
      if(stopId) {
        const s=stops.get(stopId);state.cx=s.x;state.cy=s.y;
        state.scale=clamp(Math.max(1.5,state.home*4.0),state.minScale,state.maxScale);
        if(state.station) {
          const selected=entrances.filter(e=>e.station.id===stopId);
          if(selected.length) fitRect(bounds([s,...selected.map(e=>e.point)]),16);
        }
      } else {
        const rect=state.line?routeBounds.get(state.line):state.region?regionBounds.get(state.region):
          state.serviceBounds||(state.country&&countryRect)||whole;
        const reservedRight=state.rail && state.width<550 && controls
          ? Math.max(0,container.getBoundingClientRect().right-controls.getBoundingClientRect().left+5) : 0;
        fitRect(rect,undefined,reservedRight);
        if(state.country&&countryRect) {
          // Use available imagery to fill the screen when it can still show the full border.
          const cover=Math.max(state.width/world.width,state.height/world.height);
          const within=Math.min((state.width-20)/(rect.x1-rect.x0),(state.height-20)/(rect.y1-rect.y0));
          state.scale=clamp(Math.max(state.scale,Math.min(cover,within)),state.minScale,state.maxScale);
        }
      }
    }
    function clampCenter() {
      // A small viewport on a large map pans freely; a very wide viewport is centered on its available sheet.
      for(const [key,start,length,size] of [['cx',world.left,world.width,state.width],['cy',world.top,world.height,state.height]]) {
        const half=size/(2*state.scale);
        state[key]=half*2>=length?start+length/2:clamp(state[key],start+half,start+length-half);
      }
    }
    const toScreen=p=>({x:(p.x-state.cx)*state.scale+state.width/2,y:(p.y-state.cy)*state.scale+state.height/2});
    const fromScreen=p=>({x:(p.x-state.width/2)/state.scale+state.cx,y:(p.y-state.height/2)/state.scale+state.cy});
    const set=(node,attr,v)=>{if(node.getAttribute(attr)!==String(v))node.setAttribute(attr,v);};
    const asBounds=r=>({x0:r.left,y0:r.top,x1:r.left+r.width,y1:r.top+r.height});
    function validRect(r) {
      return r && [r.left,r.top,r.width,r.height].every(Number.isFinite) && r.width>0 && r.height>0;
    }
    async function json(url) {
      const res=await fetch(url);
      if(!res.ok)throw new Error(res.status+' '+url);
      return res.json();
    }
    function drawBoundary(collection) {
      const paths=[];
      for(const f of collection.features||[]) {
        const g=f.geometry;
        if(!g || !['Polygon','MultiPolygon'].includes(g.type))continue;
        for(const polygon of g.type==='Polygon'?[g.coordinates]:g.coordinates) {
          for(const ring of polygon)if(ring.length>2)paths.push(surveyedPath(ring)+'Z');
        }
      }
      if(!paths.length)return;
      const style={d:paths.join(' '),fill:'none','vector-effect':'non-scaling-stroke','stroke-linejoin':'round','stroke-dasharray':'5 3.5'};
      boundaryOuter=element('path',{...style,stroke:'#352d24','stroke-width':1.5},boundary);
      boundaryInner=element('path',{...style,stroke:'#efcd88','stroke-width':.85},boundary);
      element('title',{},boundary).textContent='架空国界 · Fictional national boundary';
      container.dataset.boundary='ready';schedule();
    }
    function addPlaces(data) {
      const ordered=(data.places||[]).slice().sort((a,b)=>a.rank-b.rank);
      for(const p of ordered) {
        if(!Number.isFinite(p.lon)||!Number.isFinite(p.lat))continue;
        const major=p.rank===1;
        const size=major?16:11.5;
        const label=labelNode(names,p.name,placeEntry(p.name,p.id),{'data-map-place':p.id,
          fill:major?'#fff':'#dce0db','font-size':size,'font-weight':major?650:550,
          stroke:'#252929','stroke-width':2.8,'paint-order':'stroke',display:'none'});
        nationalGeo.push({...label,id:p.id,rank:p.rank,major,size,pos:project(p.lon,p.lat)});
      }
      schedule();
    }
    function refreshLimits() {
      const {width:w,height:h}=state;
      state.home=planFit(whole);
      state.minScale=Math.min(state.home,Math.max(w/world.width,h/world.height),countryRect?planFit(countryRect):Infinity);
      state.maxScale=maxZoom();
    }
    function loadNational() {
      if(national)return Promise.resolve(true);
      if(nationalRequest)return nationalRequest;
      container.dataset.countryMap='loading';
      nationalRequest=json('./assets/national-map.json?v=0dfa139a981b').then(cfg=>{
        if(!validRect(cfg.world)||!validRect(cfg.territoryBounds)||!validRect(cfg.core)||!cfg.layers)throw new Error('Invalid national map');
        national=cfg;world=cfg.world;core=cfg.core;countryRect=asBounds(cfg.territoryBounds);
        imageRect(nationalOverview,world);imageRect(nationalVector,world);
        imageRect(preview,core);imageRect(vector,core);
        nationalOverview.setAttribute('href',cfg.layers.nationalOverview);
        if(preview.getAttribute('href')!==cfg.layers.regionalOverview)preview.setAttribute('href',cfg.layers.regionalOverview);
        container.dataset.countryMap='ready';
        if(state.width&&state.height){refreshLimits();if(state.fit)fitSelection();}
        schedule();
        json(cfg.layers.territory).then(drawBoundary).catch(()=>{container.dataset.boundary='unavailable';});
        json(cfg.layers.places).then(addPlaces).catch(()=>{});
        return true;
      }).catch(()=>{
        nationalRequest=null;container.dataset.countryMap='unavailable';return false;
      });
      return nationalRequest;
    }
    function updateImagery() {
      const threshold=national?.thresholds||{nationalVector:.10,coreOverview:.17,coreVector:.32};
      const visible={x0:state.cx-state.width/(2*state.scale),x1:state.cx+state.width/(2*state.scale),
        y0:state.cy-state.height/(2*state.scale),y1:state.cy+state.height/(2*state.scale)};
      const edges=asBounds(core);
      const contains=edges.x0<=visible.x0&&edges.x1>=visible.x1&&edges.y0<=visible.y0&&edges.y1>=visible.y1;
      const overlaps=edges.x0<=visible.x1&&edges.x1>=visible.x0&&edges.y0<=visible.y1&&edges.y1>=visible.y0;
      const showCore=overlaps&&(!nationalOverviewReady||state.scale>=threshold.coreOverview);
      const showVector=showCore&&state.scale>=threshold.coreVector;
      const insideIslandTile=visible.x0>=islandTile.left && visible.x1<=islandTile.left+islandTile.width &&
        visible.y0>=islandTile.top && visible.y1<=islandTile.top+islandTile.height;
      const useIslandTile=insideIslandTile && !islandVectorFailed && !vector.hasAttribute('href');
      const showNationalVector=!!national&&state.scale>=threshold.nationalVector&&(!contains||!showCore);
      // A narrow opening view can cross a detail threshold simply because of its
      // aspect ratio. Keep its overview until the visitor inspects a location.
      const inspectDetail=!compactViewport.matches||!state.fit||state.station||state.line||state.island||
        state.focusStop||state.country||(state.services&&window.location.hash!==entryView);
      if(inspectDetail&&showNationalVector&&!nationalVector.hasAttribute('href'))nationalVector.setAttribute('href',national.layers.nationalVector);
      if(inspectDetail&&showVector) {
        if(useIslandTile) {
          if(!islandVector.hasAttribute('href'))islandVector.setAttribute('href','./assets/island-basemap.svg');
        } else if(!vector.hasAttribute('href'))vector.setAttribute('href',national?.layers.regionalVector||'./assets/regional-basemap.svg');
      }
      set(nationalVector,'display',showNationalVector&&nationalVectorReady?'inline':'none');
      set(coreGroup,'display',showCore?'inline':'none');
      set(vector,'opacity',showVector&&vectorReady?1:0);
      set(islandVector,'display',showVector&&islandVectorReady&&!vectorReady?'inline':'none');
      const base=showCore?(showVector&&(vectorReady||(insideIslandTile&&islandVectorReady))?'vector':'regional-overview'):
        showNationalVector&&nationalVectorReady?'national-vector':'national-overview';
      container.dataset.basemap=base;
    }
    function render() {
      pending=0;if(!state.width||!state.height)return;
      clampCenter();updateImagery();
      if(boundaryInner) {
        set(boundary,'opacity',state.country?1:.37);
        set(boundaryOuter,'stroke-width',state.country?2.8:1.5);
        set(boundaryInner,'stroke-width',state.country?1.35:.85);
      }
      const x=state.width/2-state.cx*state.scale,y=state.height/2-state.cy*state.scale;
      set(scene,'transform','translate('+x+' '+y+') scale('+state.scale+')');
      const services=state.services;
      const selectedLines=state.station?stops.get(state.station).lines:null;
      const active=selectedLines?new Set(selectedLines.filter(id=>!services||services.has(id))):
        state.line?new Set([state.line]):
        state.region?regionLines.get(state.region):services;
      const emptySelection=services?.size===0;
      const islandOverview=state.island && state.scale < planFit(islandBounds)*1.45;
      const ratio=state.scale/state.home;
      const awayFromCore=state.cx<core.left||state.cx>core.left+core.width||state.cy<core.top||state.cy>core.top+core.height;
      const nationalView=!!national&&(state.country&&state.fit||ratio<.66||awayFromCore);
      const farRail=nationalView&&ratio<.8;
      for(const l of routes) {
        const t=tracks.get(l.id),focus=!!active?.has(l.id),mute=!!active&&!focus;
        const allowed=!services||services.has(l.id);
        set(t.group,'display',emptySelection||((state.island||state.rail)&&!allowed)?'none':'inline');
        const islandDirectory=state.island&&!state.line&&!state.station;
        if(islandDirectory&&allowed&&t.islandSegments.length&&!t.islandPaint) {
          t.islandPaint=element('path',{d:t.islandSegments.map(surveyedPath).join(' '),
            'data-island-section':l.id,'vector-effect':'non-scaling-stroke',stroke:lineColor(l),'pointer-events':'none'},t.group);
          t.group.insertBefore(t.islandPaint,t.hit);
        }
        if(t.islandPaint) {
          set(t.islandPaint,'display',islandDirectory?'inline':'none');
          set(t.islandPaint,'stroke-width',l.id.startsWith('I')?2.4:3.6);
        }
        set(t.paint,'opacity',islandDirectory?.3:1);
        set(t.outer,'opacity',islandDirectory?.55:1);
        set(t.hit,'pointer-events',allowed?'stroke':'none');
        set(t.group,'opacity',!allowed?.08:mute?.17:1);
        set(t.paint,'stroke-width',farRail?(focus?2.7:1.7):focus?5:3.7);
        set(t.outer,'stroke-width',farRail?(focus?4.4:3):focus?7.7:6.25);
      }
      const stationBoxes=[];
      for(const [id,layer] of accessLayers)set(layer,'display',id===state.station?'inline':'none');
      for(const f of platforms) {
        const p=toScreen(f.point),s=toScreen(f.station);
        const visible=state.scale>=1.1 && (!state.island||islandStops.has(f.id)) && (!active||active.has(f.lineId)) && p.x>=-8&&p.x<=state.width+8&&p.y>=-8&&p.y<=state.height+8;
        set(f.group,'display',visible?'inline':'none');
        if(!visible)continue;
        stationBoxes.push([p.x-7,p.y-7,p.x+7,p.y+7]);
        set(f.link,'x1',s.x);set(f.link,'y1',s.y);set(f.link,'x2',p.x);set(f.link,'y2',p.y);
        for(const node of [f.marker,f.hit]){set(node,'cx',p.x);set(node,'cy',p.y);}
      }
      const isOverview = !active && ratio < 1.55;
      const compactOverview = isOverview && state.width < 560;
      const reservedCities = [];
      const labels=[];
      for(const entry of entrances) {
        const p=toScreen(entry.point);
        const visible=state.station===entry.station.id && p.x>=-8 && p.x<=state.width+8 && p.y>=-8 && p.y<=state.height+8;
        set(entry.group,'display',visible?'inline':'none');
        set(entry.caption.node,'display','none');
        if(!visible) continue;
        set(entry.group,'transform','translate('+p.x.toFixed(2)+' '+p.y.toFixed(2)+')');
        stationBoxes.push([p.x-8,p.y-8,p.x+8,p.y+8]);
        if(state.labels!=='none')
          labels.push({s:entry,n:entry,p,r:7,score:95});
      }
      for(const s of stops.values()) {
        const n=stopNodes.get(s.id),p=toScreen(s);
        const allowed=!services || s.lines.some(id=>services.has(id));
        const endpoint=state.rail ? s.terminalLines.some(id=>services?.has(id)) : s.endpoint;
        const selected=state.station===s.id;
        const railKey=endpoint||s.interchange;
        const railDetail=state.line ? s.lines.includes(state.line) : selected||railKey||state.labels==='all';
        const inScope=state.rail ? allowed&&railDetail : !state.island||(islandStops.has(s.id)&&allowed);
        const visible=inScope && !emptySelection && (state.rail||!farRail||s.overviewInterchange||selected) && p.x>=-15 && p.x<=state.width+15 && p.y>=-15 && p.y<=state.height+15;
        set(n.g,'display',visible?'inline':'none');set(n.caption.node,'display','none');
        if(!visible)continue;
        set(n.g,'pointer-events',allowed?'auto':'none');
        set(n.hit,'pointer-events',allowed?'all':'none');
        const focused=!!active&&s.lines.some(l=>active.has(l));
        const muted=!!active&&!focused;
        const transfer=s.interchange;
        const r=selected?8:farRail?(state.rail&&transfer?3.8:2.4):transfer?(ratio>2?5.6:4.4):endpoint?3.7:(ratio>2||focused?3.1:2.15);
        if(state.rail||state.scale>=.85)stationBoxes.push([p.x-r-2,p.y-r-2,p.x+r+2,p.y+r+2]);
        set(n.g,'transform','translate('+p.x.toFixed(2)+' '+p.y.toFixed(2)+')');set(n.g,'opacity',!allowed?.1:muted?.23:1);
        const symbolLine=state.rail ? state.line||s.lines.find(id=>services?.has(id)) : s.lines[0];
        set(n.disc,'r',r);set(n.disc,'stroke',selected||transfer||endpoint?'#fafbf7':lineColor(lineById.get(symbolLine)));
        set(n.disc,'stroke-width',selected?2.7:transfer?1.9:1.35);
        set(n.disc,'fill',selected?'#f2f4ef':transfer?'#292d2f':endpoint?lineColor(lineById.get(symbolLine)):'#272b2e');
        set(n.center,'r',selected?3.5:transfer?1.65:0);set(n.center,'fill',selected?'#22282a':'#f4f5f2');
        const showStation = state.rail ? railDetail : !farRail && (islandOverview ? transfer || endpoint || s.name.includes('机场') :
          compactOverview ? s.overviewInterchange : focused || transfer || endpoint || ratio >= 1.6);
        if(allowed && (selected || state.labels==='all' || (state.labels==='auto' && !muted && showStation))) {
          const regionalHub=state.rail&&transfer&&s.lines.filter(id=>services?.has(id)).length>1;
          const islandHub=islandOverview&&transfer ? 70+s.lines.length*3 : 0;
          labels.push({s,n,p,r,score:selected?100:islandHub|| (regionalHub?92:focused&&transfer?85:transfer?70:endpoint&&state.rail?65:focused?60:endpoint?50:10)});
        }
      }
      const used=[];
      const hits=(a,b)=>a[2]>b[0]&&a[0]<b[2]&&a[3]>b[1]&&a[1]<b[3];
      const inside=box=>box[0]>=2&&box[2]<=state.width-2&&box[1]>=2&&box[3]<=state.height-2;
      if(controls){
        const a=controls.getBoundingClientRect(),b=container.getBoundingClientRect();
        used.push([a.left-b.left-3,a.top-b.top-3,a.right-b.left+3,a.bottom-b.top+3]);
      }
      used.push([9,8,46,60],[state.width-120,state.height-38,state.width,state.height]);
      // At local scales the full gazetteer also supplies villages and townships inside the urban map.
      const useNationalLabels=(nationalView||ratio>=2.4)&&nationalGeo.length>0;
      const visibleNames=useNationalLabels?nationalGeo:geography;
      for(const a of (useNationalLabels?geography:nationalGeo))set(a.node,'display','none');
      function areaBox(area,p){
        const m=labelMetrics(area,area.size);
        return [p.x-m.width/2-3,p.y-m.top-2,p.x+m.width/2+3,p.y+m.bottom+1];
      }
      if (isOverview) {
        for (const area of visibleNames.filter(a => a.major)) {
          const rect=areaBox(area,toScreen(area.pos));
          if(inside(rect)&&!used.some(b=>hits(b,rect))){
            used.push(rect);
            reservedCities.push(area);
          }
        }
      }
      function placeCodes() {
        if(state.station||state.line||state.labels==='none'||!services)return;
        const order=services;
        for(const id of order) {
          const badge=regionalCode(lineById.get(id));
          set(badge.node,'display','none');
          for(const location of (state.island?badge.islandPositions:badge.positions)) {
            const p=toScreen(location), half=(lineById.get(id).familyName.length-1)*5.5+6, box=[p.x-half,p.y-9,p.x+half,p.y+9];
            if(!inside(box)||used.some(b=>hits(b,box))||stationBoxes.some(b=>hits(b,box)))continue;
            set(badge.node,'transform','translate('+p.x.toFixed(2)+' '+p.y.toFixed(2)+')');
            set(badge.node,'display','inline');used.push(box);break;
          }
        }
      }
      for(const badge of railCodes.values())set(badge.node,'display','none');
      if(state.island)placeCodes();
      const islandCaptionLimit=islandOverview&&state.labels==='auto'&&!state.station&&!state.line?(state.width<640?7:10):Infinity;
      let captionCount=0;
      labels.sort((a,b)=>b.score-a.score||a.s.id.localeCompare(b.s.id));
      for(const {n,p,r,score} of labels){
        if(captionCount>=islandCaptionLimit)break;
        const m=labelMetrics(n.caption,score===100?15:score>=70?12.5:11.5);
        const w=m.width,gap=r+4;
        const beside=p.y+(m.top-m.bottom)/2;
        const above=p.y-gap-m.bottom,below=p.y+gap+m.top;
        const opts=[[p.x+gap,beside],[p.x-w-gap,beside],[p.x-w/2,above],
          [p.x-w/2,below],[p.x+gap,above],[p.x-w-gap,above],[p.x+gap,below],[p.x-w-gap,below]];
        let choice;
        for(const [lx,ly] of opts){
          const rect=[lx-2,ly-m.top-1,lx+w+2,ly+m.bottom];
          if(!inside(rect)||used.some(b=>hits(b,rect))||stationBoxes.some(b=>hits(b,rect)))continue;
          choice=[lx,ly,rect];break;
        }
        if(!choice&&score===100){
          const lx=clamp(p.x+gap,4,Math.max(4,state.width-w-4));
          const ly=clamp(beside,m.top+3,state.height-m.bottom-3);
          choice=[lx,ly,[lx-2,ly-m.top-1,lx+w+2,ly+m.bottom]];
        }
        if(!choice)continue;
        used.push(choice[2]);placeLabel(n.caption,choice[0],choice[1],m);captionCount++;
      }
      if(state.rail)placeCodes();
      for(const a of visibleNames){
        const p=toScreen(a.pos),reserved=reservedCities.includes(a),rect=areaBox(a,p);
        const hidden=!inside(rect)||(islandOverview&&!a.major)||(!useNationalLabels&&ratio>2.8)||
          (useNationalLabels? a.rank>2&&state.scale<(national.thresholds?.nationalVector||.1) : compactOverview&&!a.major)||
          used.some(b=>hits(b,rect));
        if(reserved||!hidden){
          const m=labelMetrics(a,a.size);
          placeLabel(a,p.x-m.width/2,p.y,m);
          if(!reserved)used.push(rect);
        }else set(a.node,'display','none');
      }
      for(const badge of badges.values())set(badge.g,'display','none');
      if(state.scale>=.85 && ratio>=2.5 && !nationalView && !state.line && (!active||active.size>1)) {
        const occupied=used.concat(stationBoxes);
        const candidates=[];
        for(const span of sharedSpans) {
          if(span.length*state.scale<Math.max(30,span.badge.width*.65))continue;
          if(active&&[...span.brands.values()].some(lines=>!lines.some(id=>active.has(id))))continue;
          const p=toScreen(span.mid);
          if(p.x<32||p.x>state.width-32||p.y<28||p.y>state.height-26)continue;
          candidates.push({span,p,d:Math.hypot(p.x-state.width/2,p.y-state.height/2)});
        }
        candidates.sort((a,b)=>a.d-b.d);
        const placed=new Set();
        for(const {span,p} of candidates){
          const badge=span.badge;if(placed.has(badge))continue;
          for(const sign of [1,-1]){
            const x=p.x+sign*span.nx*14,y=p.y+sign*span.ny*14;
            const box=[x-badge.width/2-3,y-11,x+badge.width/2+3,y+11];
            if(box[0]<10||box[2]>state.width-12||box[1]<12||box[3]>state.height-24||occupied.some(r=>hits(r,box)))continue;
            set(badge.g,'transform','translate('+x.toFixed(2)+' '+y.toFixed(2)+')');
            set(badge.stem,'x1',p.x-x);set(badge.stem,'y1',p.y-y);
            set(badge.g,'display','inline');occupied.push(box);placed.add(badge);break;
          }
          if(placed.size===3)break;
        }
      }
      const meterChoices=[20,50,100,200,500,1000,2000,5000,10000,20000,50000,100000,200000];
      const m=meterChoices.filter(v=>v/metersPerUnit*state.scale<94).at(-1)||20;
      const bw=m/metersPerUnit*state.scale;
      set(north,'transform','translate(28 40)');set(bar,'transform','translate('+(state.width-bw-19)+' '+(state.height-17)+')');
      set(scalePanel,'x',-6);set(scalePanel,'width',bw+12);set(scaleLine,'d','M0 -3v4h'+bw+'v-4');set(scaleText,'x',bw/2);set(scaleText,'y',-5);
      scaleText.textContent=m>=1000?(m/1000)+' km':m+' m';
      container.dataset.mapZoom=state.scale.toFixed(4);
    }
    function schedule(){if(!pending) pending=requestAnimationFrame(render);}
    function refresh() {
      const w=container.clientWidth,h=container.clientHeight;if(w<2||h<2)return;
      if(state.width===w&&state.height===h){schedule();return;}
      state.width=w;state.height=h;set(svg,'viewBox','0 0 '+w+' '+h);
      refreshLimits();
      if(state.fit) fitSelection();else state.scale=clamp(state.scale,state.minScale,state.maxScale);
      schedule();
    }
    function zoomAt(factor,anchor={x:state.width/2,y:state.height/2}){
      const p=fromScreen(anchor),next=clamp(state.scale*factor,state.minScale,state.maxScale);
      state.fit=false;state.scale=next;state.cx=p.x-(anchor.x-state.width/2)/next;state.cy=p.y-(anchor.y-state.height/2)/next;schedule();
    }
    const local=e=>{const rect=svg.getBoundingClientRect();return{x:e.clientX-rect.left,y:e.clientY-rect.top};};
    const pointers=new Map();let gesture=null,pinched=false;
    const pinch=()=>{const [p,q]=[...pointers.values()];return{center:{x:(p.x+q.x)/2,y:(p.y+q.y)/2},dist:Math.hypot(p.x-q.x,p.y-q.y)};};
    svg.addEventListener('wheel',e=>{e.preventDefault();const unit=e.deltaMode===1?16:e.deltaMode===2?state.height:1;zoomAt(Math.exp(-clamp(e.deltaY*unit,-250,250)*.0028),local(e));},{passive:false});
    svg.addEventListener('pointerdown',e=>{
      if(e.button!==0)return;
      const p=local(e);pointers.set(e.pointerId,p);svg.setPointerCapture(e.pointerId);svg.focus({preventScroll:true});
      if(pointers.size===1){
        pinched=false;gesture={origin:p,start:p,target:e.target.closest('[data-map-station],[data-map-platform],[data-map-line],[data-rail-code]'),drag:false};svg.style.cursor='grabbing';
      }else if(pointers.size===2){pinched=true;gesture=null;}
    });
    svg.addEventListener('pointermove',e=>{
      if(!pointers.has(e.pointerId))return;
      const p=local(e),old=pointers.get(e.pointerId),prev=pointers.size===2?pinch():null;pointers.set(e.pointerId,p);
      if(prev && prev.dist>1){const now=pinch(),ref=fromScreen(prev.center);state.scale=clamp(state.scale*now.dist/prev.dist,state.minScale,state.maxScale);state.cx=ref.x-(now.center.x-state.width/2)/state.scale;state.cy=ref.y-(now.center.y-state.height/2)/state.scale;state.fit=false;schedule();}
      else if(pointers.size===1 && (pinched||gesture)) {
        if(!pinched && !gesture.drag){if(Math.hypot(p.x-gesture.start.x,p.y-gesture.start.y)<4)return;gesture.drag=true;}
        state.cx-=(p.x-old.x)/state.scale;state.cy-=(p.y-old.y)/state.scale;state.fit=false;schedule();
      }
    });
    function release(e,cancel=false){
      if(!pointers.has(e.pointerId))return;pointers.delete(e.pointerId);
      if(!pointers.size){
        svg.style.cursor='grab';
        if(!cancel&&!pinched&&gesture&&!gesture.drag&&gesture.target){
          const s=gesture.target.getAttribute('data-map-station')||gesture.target.getAttribute('data-map-platform'),l=gesture.target.getAttribute('data-map-line')||gesture.target.getAttribute('data-rail-code');
          if(s)callbacks.onStation?.(s);else if(l)callbacks.onLine?.(l);
        }
        gesture=null;pinched=false;
      }
    }
    svg.addEventListener('pointerup',e=>release(e));svg.addEventListener('pointercancel',e=>release(e,true));svg.addEventListener('lostpointercapture',e=>release(e,true));
    svg.addEventListener('dblclick',e=>{if(!e.target.closest('[data-map-station],[data-map-platform]'))zoomAt(1.8,local(e));});
    svg.addEventListener('keydown',e=>{
      if(e.key==='+'||e.key==='=')zoomAt(1.4);else if(e.key==='-')zoomAt(1/1.4);
      else if(e.key==='Home'){state.fit=true;fitSelection();schedule();}
      else if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)){
        state.fit=false;const step=70/state.scale;if(e.key==='ArrowUp')state.cy-=step;if(e.key==='ArrowDown')state.cy+=step;if(e.key==='ArrowLeft')state.cx-=step;if(e.key==='ArrowRight')state.cx+=step;schedule();
      }else return;e.preventDefault();
    });
    const resize=new ResizeObserver(refresh);resize.observe(container);refresh();container.dataset.mapReady='true';
    function clearServices() {
      state.island=false;
      state.rail=false;
      state.services=null;
      state.serviceBounds=null;
      state.focusStop=null;
    }
    setNames(catalog);
    loadNational();
    return {
      setNames,
      fitCountry(){
        clearServices();state.region=null;state.station=null;state.line=null;state.country=true;state.fit=true;
        if(countryRect){fitSelection();schedule();return Promise.resolve(true);}
        return loadNational();
      },
      selectServices(lineIds,fit=true,focusStationIds=null,mode="") {
        state.country=false;
        clearServices();
        const chosen=Array.isArray(lineIds)?new Set(lineIds.filter(id=>lineById.has(id))):null;
        if(chosen) {
          if(chosen.size<lineById.size) state.services=chosen;
          state.serviceBounds=boundsForLines(chosen);
        }
        if(Array.isArray(focusStationIds)) {
          const localStops=[...new Set(focusStationIds)].map(id=>stops.get(id))
            .filter(s=>s&&(!chosen||s.lines.some(id=>chosen.has(id))));
          if(localStops.length===1) state.focusStop=localStops[0].id;
          else if(localStops.length>1) state.serviceBounds=bounds(localStops);
        }
        state.rail=mode==="rail";
        if(mode==="island" || mode===true) {
          state.island=true;
          state.focusStop=null;
          state.serviceBounds=islandBounds;
        }
        state.region=null;state.station=null;state.line=null;state.fit=fit;
        if(fit)fitSelection();
        schedule();
      },
      selectRegion(region,fit=true){
        state.country=false;clearServices();
        state.region=regionBounds.has(region)?region:null;
        state.station=null;state.line=null;state.fit=fit;
        if(fit)fitSelection();
        schedule();
      },
      selectLine(id,fit=true){
        state.country=false;state.line=lineById.has(id)?id:null;
        if(state.line && state.services && !state.services.has(id))clearServices();
        state.station=null;state.fit=fit;if(fit)fitSelection();schedule();
      },
      selectStation(id,focus=true){
        state.country=false;state.station=stops.has(id)?id:null;
        if(state.station && state.services && !stops.get(id).lines.some(l=>state.services.has(l)))clearServices();
        state.line=null;state.fit=focus;if(focus)fitSelection();schedule();
      },
      setLabels(mode){if(['all','auto','none'].includes(mode)){state.labels=mode;schedule();}},
      reset(){state.country=false;clearServices();state.station=null;state.line=null;state.region=null;state.fit=true;fitSelection();schedule();},
      zoomBy:zoomAt,refresh
    };
  }
  return {create,proposedEntrances,onAmoyIsland};
})();
