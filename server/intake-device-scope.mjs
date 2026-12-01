// The intake skill and the design architecture use the same physical product boundary.
export const intakeDeviceInstructions='本项目交付独立的交互硬件。已有通用终端可设置、校时、处理数据、收发、显示或发控制命令；新的物理观测或实体作用来自专用器件。交互命令与已有记录不等于采集新的物理量。比较零添件、挑选实物和组织方案时都要追溯原始信号或动作实际由谁提供。普通终端只作配套，不查询或假设用户的终端型号。仅当用户自己的原话明确其持有某个专用型号才可按已有实物使用；调查出的代表型号不能被当成用户已经持有。';
export const deviceUses=['dedicated-hardware','existing-dedicated','companion'];
export const physicalFunctions=['sensing','actuation','mechanical','communication','control','power'];
export const physicalSources=['not-needed','missing','existing-dedicated','companion'];
const performsPhysicalWork=new Set(['sensing','actuation','mechanical']);
const clean=v=>typeof v==='string'?v.normalize('NFKC').trim().toLocaleLowerCase():'';
function mentionsModel(answer,model){
  const name=clean(model),passage=clean(answer);
  if(!name)return false;
  for(let start=passage.indexOf(name);start!==-1;start=passage.indexOf(name,start+name.length)){
    const before=passage[start-1]||'',after=passage[start+name.length]||'';
    if(!(/[a-z0-9]/.test(name[0])&&/[a-z0-9]/.test(before))&&
       !(/[a-z0-9]/.test(name.at(-1))&&/[a-z0-9]/.test(after)))return true;
  }
  return false;
}
export function deviceScopeIssues(plan,requirements,sources=[]){
  const issues=[],hasSource=(id,model)=>sources.some(s=>s.id===id&&!s.delegated&&mentionsModel(s.answer,model));
  const validSources=new Set(requirements.flatMap(r=>r.sourceIds||[]));
  const note=(path,reason,allowedValues)=>issues.push({path,reason,...(allowedValues?{allowedValues}:{})});
  if(plan?.withoutNewHardware&&typeof plan.withoutNewHardware==='object'&&!Array.isArray(plan.withoutNewHardware)){
    const start=plan.withoutNewHardware,where='/withoutNewHardware/physicalSource';
    if(!physicalSources.includes(start.physicalSource))note(where,'指出零添件时新增物理信号或作用的实际来源；仅处理已有记录或发命令时可用 not-needed。',physicalSources);
    else if(start.physicalSource==='companion'){
      note(where,'通用终端不能代替专用件获取新的物理输入或动作，按可证实的专用来源重做这一局部比较。',['missing','existing-dedicated']);
      note('/withoutNewHardware/plan','更正零添件设想，保留已有终端的控制、处理和收发作用。');
      note('/withoutNewHardware/reason','说明原始输入或动作需要的专用硬件及现有信息。');
      note('/withoutNewHardware/physicalGapIds','指出此前由通用终端代替取得的物理功能所对应的真实需求。',requirements.map(r=>r.id));
      note('/baseline','让独立实物承担核心物理功能并同步更正受影响的方案概述。');
    }
    if(plan.status==='no-new-hardware'&&physicalSources.includes(start.physicalSource)&&start.physicalSource!=='not-needed'){
      note('/status','有物理观测/动作待核实时应查证专用实物；范围尚不明可说明缺口。',['research','unresolved']);
      if(Array.isArray(plan.needs)&&!plan.needs.length)note('/needs/-','可补一个仅针对真实物理需求的专用查证项。');
    }
  }
  if(!Array.isArray(plan?.needs))return issues;
  let core=0,known=0;
  for(const [i,n] of plan.needs.entries()){
    if(!n||typeof n!=='object')continue;
    const p='/needs/'+i,uses=deviceUses.includes(n.deviceUse),fns=physicalFunctions.includes(n.physicalFunction);
    if(!uses)note(p+'/deviceUse','注明物理来源是拟选专用件、用户已有专用件或已有通用终端。',deviceUses);
    if(!fns)note(p+'/physicalFunction','注明实际承担的物理或辅助功能。',physicalFunctions);
    if(typeof n.existingModel!=='string'||n.existingModel.length>200)note(p+'/existingModel','已有具体型号引用自用户原话；未声称某个具体型号已在手时填空字符串。');
    if(!Array.isArray(n.existingSourceIds)||n.existingSourceIds.some(id=>!validSources.has(id))||new Set(n.existingSourceIds).size!==n.existingSourceIds.length)
      note(p+'/existingSourceIds','只列实际用户输入中能证明已有型号的来源编号，没有填 []。',[...validSources]);
    if(!uses)continue;
    if(n.deviceUse==='companion'&&performsPhysicalWork.has(n.physicalFunction)){
      note(p+'/deviceUse','该事项承担实体功能，请转给拟选专用件，或给出确有依据的已有专用件；保留终端辅助作用。',['dedicated-hardware','existing-dedicated']);
      for(const field of ['role','requiredInterface','necessity','simplerAlternative'])note(p+'/'+field,'同步更正该事项的实际物理来源，明确专用接口与终端分工。');
      note('/baseline','更正受影响的项目基线，保留终端合法的辅助作用。');
    }
    if(n.deviceUse!=='companion')core++;
    if(n.deviceUse==='existing-dedicated'){
      if(typeof n.existingModel==='string'&&n.existingModel.trim()&&Array.isArray(n.existingSourceIds)&&
         n.existingSourceIds.some(id=>validSources.has(id)&&hasSource(id,n.existingModel)))known++;
      else {
        note(p+'/deviceUse','现有证据未把此具体专用型号与用户自己持有的实物联系起来。可作为待选代表件；若只是同类实物已在手，明确兼容性仍待核实。',['dedicated-hardware','existing-dedicated']);
        note(p+'/existingModel','已知自有型号须逐字出现在用户自己的原话中；作为待选件时留空。');
        note(p+'/existingSourceIds','标出用户自己说明已有该型号的来源，未证实请清空。',[...validSources]);
      }
    }else if(n.deviceUse==='companion'&&typeof n.existingModel==='string'&&n.existingModel.trim()&&
      !(typeof n.existingModel==='string'&&n.existingModel.trim()&&Array.isArray(n.existingSourceIds)&&
        n.existingSourceIds.some(id=>validSources.has(id)&&hasSource(id,n.existingModel)))){
      note(p+'/existingModel','用户没有确认该终端型号。其普通控制、收发和处理仍可作为配套。',['']);
      note(p+'/existingSourceIds','具体型号未经用户证实，此处留空。',[]);
    }else if(n.deviceUse==='dedicated-hardware'&&(n.existingModel||n.existingSourceIds?.length)){
      note(p+'/existingModel','待选件不能同时被声明为用户已经拥有的具体型号。',['']);
      note(p+'/existingSourceIds','待选代表型号无在手证明，这里应为空数组。',[]);
    }
  }
  if(plan.status==='research'&&plan.needs.length&&plan.needs.every(n=>n?.deviceUse==='companion')&&!core)
    note('/status','研究路线须有可查的独立物理硬件；仅控制、收发或整理已有数据时可以无需新硬件。',['research','no-new-hardware','unresolved']);
  if(plan.withoutNewHardware?.physicalSource==='existing-dedicated'&&!known)
    note('/withoutNewHardware/physicalSource','尚无带用户原话型号证据的既有专用件可承担这项物理工作。',['missing','existing-dedicated']);
  return issues;
}
