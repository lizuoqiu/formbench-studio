// Persist at the accepted BOM handoff. Draft geometry, review prose and revised
// architecture cannot change this contract. Geometry/clearance and export have
// their own checks: a declared insertion vector alone cannot establish fit.
import {partIdentity} from '../part-records.js';
import {occurrenceOf} from '../installed-parts.js';

const list=v=>Array.isArray(v)?v:[];
const norm=s=>String(s||'').normalize('NFKC').trim().toLowerCase();
const desc=p=>[p.name,p.model,p.spec,p.purpose].filter(Boolean).join(' ');
const usb=/usb[ -]?c\b|type[ -]?c\b/i;
const enclosed=/两件式|两片式|双件式|二件式|[2二两][\s-]*(?:件式|片式)|two[ -](?:piece|part)|2[ -](?:piece|part)|上下[壳盖]|底壳.{0,6}(?:上盖|顶盖|盖板)|base.{0,10}(?:and|with).{0,4}lid/i;
const cover=/可拆(?:卸)?(?:的)?(?:上盖|顶盖|盖板|盖)|检修盖|removable (?:lid|cover)|detachable (?:lid|cover)/i;
const closed=/封闭(?:式|的)?(?:外壳|机壳)|closed (?:housing|enclosure)/i;
const opening=/开口|电源口|插口|插拔|接入|插接|外接|opening|cutout|access|connector|port/i;
const affirmative=(s,pattern)=>String(s||'').split(/[。；;，,\n]/).some(clause=>{
 const m=pattern.exec(clause);if(!m)return false;
 return !/(?:不(?:含|设|需(?:要)?|要求|使用)|无需|没有|不用|不提供|取消|去除|不带|\bno\b|\bwithout\b|\bnot\b|\bexclude[sd]?\b)[^。；;，,]{0,30}$/i.test(clause.slice(0,m.index));
});
const orderKey=p=>{const i=p?.selectedIdentity||p?.sourcing?.selectedIdentity;
 return i?.manufacturer&&i?.orderCode?[i.manufacturer,i.orderCode,i.revision||''].map(norm).join('|'):undefined;};
const openOnly=/开放式|开架式|open[ -](?:mount|frame)|无盖|lidless/i;
const vec=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
const validQty=q=>Number.isSafeInteger(q)&&q>0;
const key=p=>partIdentity(p);
const sameName=(a,b)=>a.name&&b.name&&norm(a.name)===norm(b.name);
const unique=a=>[...new Set(a)];
const related=(members,i,idx)=>members.some(group=>group.includes(i)&&group.includes(idx));
export function createDeliveryBaseline(selection,{confirmedLidDesign}={}){
 const parts=list(selection?.parts), rows=parts.map((p,index)=>({index,name:p.name,model:p.model,qty:p.qty,kind:p.kind,placement:p.placement,role:p.role,...(orderKey(p)?{orderKey:orderKey(p)}:{})}));
 const groups=list(selection?.architecture).map(a=>list(a.members).flatMap(m=>{
   if(Number.isInteger(m.partIndex)&&parts[m.partIndex])return [m.partIndex];
   const matches=rows.filter(r=>key(m)&&key(m)===key(r));return matches.length===1?[matches[0].index]:[];
 }));
 const housings=[];
 for(const row of rows){
  if(row.kind!=='custom'||row.role!=='enclosure'||row.placement==='loose')continue;
  const p=parts[row.index],text=desc(p);
  // A microphone port and ventilation holes do not make an enclosure open-mounted.
  const multi=[p.name,p.model,p.spec].some(s=>affirmative(s,enclosed)),removable=[p.name,p.model,p.spec].some(s=>affirmative(s,cover));
  const closedShell=!openOnly.test([p.model,p.name].join(' '))&&(multi||removable||[p.name,p.model,p.spec].some(s=>affirmative(s,closed)));
  const paired=closedShell&&(multi||removable);
  const mounted=rows.filter(r=>r.role==='internal'&&r.placement==='mounted');
  const groupMembers=mounted.filter(r=>related(groups,row.index,r.index));
  const targets=groupMembers.length?groupMembers:mounted.length===1?mounted:[];
  const external=rows.filter(r=>r.role==='external'&&r.placement==='loose'&&r.kind!=='provided'&&usb.test(desc(parts[r.index])));
  const usbTargets=targets.filter(r=>usb.test(desc(parts[r.index])));
  const recipients=usbTargets.length<=1?usbTargets:usbTargets.filter(r=>[r.name,r.model].some(s=>s&&text.includes(s)));
  const ports=[p.model,p.spec,p.purpose].some(s=>affirmative(s,usb)&&opening.test(s))?recipients.map(r=>{
   const sources=external.filter(e=>related(groups,row.index,e.index)||related(groups,r.index,e.index));
   return {type:'USB-C',target:r.index,external:(sources.length?sources:external.length===1?external:[]).map(e=>e.index)};
  }):[];
  housings.push({part:row.index,closed:closedShell,pieces:paired?2:1,removableLid:closedShell&&removable,targets:targets.map(r=>r.index),ports});
 }
 const baseline={version:1,parts:rows,housings};
 // Only an explicitly accepted closure commitment may be carried forward from a
 // past design. Do not freeze the number, shapes, coordinates or candidate fit
 // of unrelated pieces. Two-piece packaging on its own can also be permanent.
 if(confirmedLidDesign){
  const d=confirmedLidDesign,parts=list(d.parts),bodies=list(d.cadPlan?.bodies),fits=list(d.cadPlan?.fitChecks);
  const ids=matchRows(baseline,parts,bodies,fits,list(d.interaction?.connections));
  for(const h of housings.filter(h=>h.closed&&h.pieces>=2&&ids.has(h.part))){
   const i=ids.get(h.part);
   if(fits.some(f=>(f.mountType||'closed-housing')==='closed-housing'&&
    (!h.targets.length||h.targets.some(t=>ids.get(t)===f.partIndex))&&
    list(f.housingBodyIndices).some(j=>bodies[j]?.partIndex===i)&&
    list(f.lidBodyIndices).some(j=>bodies[j]?.partIndex===i&&!f.housingBodyIndices.includes(j))&&
    vec(f.lidOffsetMm||f.insertionOffsetMm)&&Math.hypot(...(f.lidOffsetMm||f.insertionOffsetMm))>0))h.removableLid=true;
  }
 }
 return baseline;
}

export const requiresTwoPiecePrint=baseline=>list(baseline?.housings).some(h=>h.pieces>=2);

function matchRows(base,parts,bodies,fits,wires){
 const matched=new Map(),used=new Set(),indices=parts.map((_,i)=>i);
 // Bidirectionally unique matches only. Never use the previous array index.
 const pass=pred=>{
  const pending=base.parts.filter(r=>!matched.has(r.index)).map(r=>[r,indices.filter(i=>!used.has(i)&&pred(r,parts[i],i))]);
  for(const [r,ids] of pending)if(ids.length===1&&pending.filter(([,a])=>a.includes(ids[0])).length===1){matched.set(r.index,ids[0]);used.add(ids[0]);}
 };
 pass((r,p)=>r.orderKey&&r.orderKey===orderKey(p));pass((r,p)=>key(r)&&key(r)===key(p));pass((r,p)=>r.kind===p.kind&&sameName(r,p));
 // A previously selected housing may now be named "bracket", with a different
 // part role. Resolve its physical relationship to an already matched child.
 // If both labels changed, require an observed assembly/wiring relationship.
 // An unrelated component with the same role and quantity is not a replacement.
 const hasPort=f=>list(f.portAccess).some(p=>list(p.pins).some(pin=>usb.test(pin)));
 const attached=(i,j)=>wires.some(w=>(w.fromPartIndex===i&&w.toPartIndex===j)||(w.fromPartIndex===j&&w.toPartIndex===i));
 pass((r,p,i)=>r.kind===p.kind&&r.role===p.role&&r.placement===p.placement&&base.housings.some(h=>
   h.ports.some(port=>(port.target===r.index&&fits.some(f=>f.partIndex===i&&hasPort(f)))||
      (port.external.includes(r.index)&&matched.has(port.target)&&attached(i,matched.get(port.target))))));
 pass((r,p,i)=>r.kind==='custom'&&p.kind==='custom'&&base.housings.some(h=>h.part===r.index&&
  fits.some(f=>h.targets.some(t=>matched.has(t)&&matched.get(t)===f.partIndex)&&
    [...list(f.housingBodyIndices),...list(f.lidBodyIndices)].some(id=>bodies[id]?.partIndex===i))));
 return matched;
}

export function inspectDeliveryBaseline(baseline,candidate){
 const checks=[];
 if(!baseline||baseline.version!==1)return {checks,issues:[]};
 const parts=list(candidate?.parts),bodies=list(candidate?.cadPlan?.bodies),fits=list(candidate?.cadPlan?.fitChecks);
 const wires=list(candidate?.interaction?.connections),matched=matchRows(baseline,parts,bodies,fits,wires);
 const check=(id,ok,indices,message)=>checks.push({id,status:ok?'pass':'repair',partIndices:unique(indices.filter(i=>Number.isInteger(i)&&parts[i])),message});
 for(const r of baseline.parts){
  const i=matched.get(r.index);
  check('bom:'+r.index+':quantity',i!==undefined&&validQty(parts[i].qty)&&parts[i].qty===r.qty,[i],
    '已确认的 BOM 行「'+r.name+'」需要 '+r.qty+' 件，当前'+(i===undefined?'没有可唯一对应的零件':'为 '+parts[i].qty+' 件')+'。');
 }
 for(const h of baseline.housings){
  const i=matched.get(h.part),row=baseline.parts[h.part],name=row.name,at='housing:'+h.part;
  const targetIds=h.targets.filter(t=>matched.has(t)).map(t=>matched.get(t));
  // Ignore fit records for a different device. A lid owned by a neighboring
  // housing cannot count as a printable cover for this BOM row.
  const slotFits=fits.filter(f=>!h.targets.length||targetIds.includes(f.partIndex));
  const own=(b,n)=>i!==undefined&&b?.partIndex===i&&occurrenceOf(b,parts[i])===n;
  for(let n=0;n<row.qty;n++){
   const owners=f=>list(f.housingBodyIndices).filter(j=>own(bodies[j],n));
   const pairs=slotFits.filter(f=>owners(f).length),base=at+':'+n;
   if(h.closed)check(base+':closure',parts[i]?.role==='enclosure'&&pairs.some(f=>(f.mountType||'closed-housing')==='closed-housing'),[i,...targetIds],
     '「'+name+'」第 '+(n+1)+' 套须保留围合壳体，并将需要装入的实际部件关联到内腔检查。');
   if(h.pieces>1){
    const paired=pairs.filter(f=>list(f.lidBodyIndices).some(j=>own(bodies[j],n)&&!owners(f).includes(j))&&
      owners(f).some(j=>!list(f.lidBodyIndices).includes(j)));
    check(base+':pieces',paired.length>0,[i,...targetIds],'「'+name+'」第 '+(n+1)+' 套须有可分别导出加工的底壳与盖板，不能合并成一个支架或单件。');
    if(h.removableLid)check(base+':lid',paired.some(f=>vec(f.lidOffsetMm||f.insertionOffsetMm)&&Math.hypot(...(f.lidOffsetMm||f.insertionOffsetMm))>0),[i,...targetIds],
      '「'+name+'」第 '+(n+1)+' 套须为可拆盖板声明独立实体及装卸方向。');
   }
  }
  for(const port of h.ports){
   const t=matched.get(port.target),target=baseline.parts[port.target],dest=port.external.map(id=>matched.get(id)).filter(Number.isInteger);
   for(let n=0;n<target.qty;n++){
    const rows=fits.filter(f=>t!==undefined&&f.partIndex===t&&f.instanceIndex===n&&
      list(f.housingBodyIndices).some(j=>i!==undefined&&bodies[j]?.partIndex===i)).flatMap(f=>list(f.portAccess));
    const valid=rows.filter(p=>t!==undefined&&bodies[p.bodyIndex]?.partIndex===t&&occurrenceOf(bodies[p.bodyIndex],parts[t])===n&&
      vec(p.centerMm)&&vec(p.plugSizeMm)&&p.plugSizeMm.every(x=>x>0)&&vec(p.approachMm)&&Math.hypot(...p.approachMm)>=1&&
      list(p.pins).length&&(p.pins.some(pin=>usb.test(pin))||(usb.test(desc(parts[t]))&&!p.pins.some(pin=>/usb[ -]?(a|b|mini|micro)\b/i.test(pin))&&p.pins.some(pin=>/\bVBUS\b/i.test(pin)))));
    const prefix=at+':port:'+port.target+':'+n;
    check(prefix+':approach',valid.length>0,[i,t],'「'+target.name+'」第 '+(n+1)+' 件在「'+name+'」上应保留 USB-C 实际端口、插头包络及插拔方向。');
    if(port.external.length){
     const pins=new Set(valid.flatMap(p=>p.pins.map(norm)));
     // Check the declared external counterpart; allow a purchased cable on the
     // path, but never satisfy this with an unrelated USB port or naked pin.
     const paths=wires.flatMap(w=>[[w.fromPartIndex,w.fromPin,w.toPartIndex],[w.toPartIndex,w.toPin,w.fromPartIndex]]
       .filter(([a,p])=>a===t&&pins.has(norm(p))).map(([,p,b])=>[b,w.kind,p]));
     const reaches=(i,kind,seen)=>{if(dest.includes(i))return true;
      if(!parts[i]||seen.has(i)||parts[i].placement!=='loose'||!/cable|cord|lead|线缆|连接线|供电线|传输线|转接线|数据线/i.test(desc(parts[i])))return false;
      const next=new Set([...seen,i]);return wires.some(w=>w.kind===kind&&
        (w.fromPartIndex===i?reaches(w.toPartIndex,kind,next):w.toPartIndex===i?reaches(w.fromPartIndex,kind,next):false));};
     const endpoints=paths.filter(([b,kind])=>reaches(b,kind,new Set([t])));
     const powerOnly=port.external.some(j=>/电源|供电|power supply|power adapter/i.test(baseline.parts[j].name+' '+baseline.parts[j].model));
     const ok=powerOnly?['power','ground'].every(k=>endpoints.some(([,kind])=>kind===k)):endpoints.length>0;
     check(prefix+':connection',ok,[t,...dest],'「'+target.name+'」的 USB-C 插口须通过该端口对应的实际针脚连接已选外置配套'+(powerOnly?'，包括供电与回流':'')+'。');
    }
   }
  }
 }
 return {checks,issues:checks.filter(c=>c.status==='repair').map(c=>c.message)};
}
