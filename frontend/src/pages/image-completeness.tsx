import {TemplateControls,unknownAnnotation} from '../review-template';
import {DuplicateAnnotationPanel} from '../joint-review';
/** 整图复核：左右分栏工作台，支持画框补漏、排除误检、快捷键保存与独立确认。 */
import { useContext, useEffect, useRef, useState } from 'react';
import {useBlocker} from 'react-router-dom';
import { Alert, App, Button, InputNumber, Select, Space, Tag } from 'antd';
import { api, post, put, Row } from '../api';
import { Session } from '../main';
import {previewQueue} from '../preview-queue';
import '../image-reviews.css';

const choices: Record<string, string[]> = {hat:['hat','no_hat','unclear'],
  sleeve:['short_sleeves','long_sleeves','sleeveless','unclear'],
  upper_color:['white','black','red','blue','green','yellow','other_or_unclear']};
const labels: Record<string,string> = {hat:'戴帽子',no_hat:'无帽子',unclear:'不确定',short_sleeves:'短袖',
  long_sleeves:'长袖',sleeveless:'无袖',white:'白',black:'黑',red:'红',blue:'蓝',green:'绿',yellow:'黄',other_or_unclear:'其他/不确定'};
const states: Record<string,string> = {pending:'待整图核对',submitted:'待第二人确认',approved:'整图已确认'};

export function WholeImageReview({batch, refresh,initialClaim,onNext,onPause}:{batch:Row;refresh:()=>Promise<void>;initialClaim?:Row;onNext?:()=>Promise<void>;onPause?:()=>void}) {
  const {message}=App.useApp(), {user}=useContext(Session);const template=batch.provenance?.review_template;
  const [selected,setSelected]=useState(batch.images?.[0]?.id||''),[page,setPage]=useState<Row|null>(initialClaim||null);
  const [persons,setPersons]=useState<Row[]>(initialClaim?initialClaim.items.filter((i:Row)=>i.status!=='excluded').map((i:Row)=>({item_id:i.id,annotation:i.annotation})):[]),[source,setSource]=useState(''),[busy,setBusy]=useState(false);
  const [drawing,setDrawing]=useState<[number,number]|null>(null),[dragEnd,setDragEnd]=useState<[number,number]|null>(null),[lost,setLost]=useState(false);
  const [dirty,setDirty]=useState(false),[hoverIdx,setHoverIdx]=useState<number|null>(null),[showCoords,setShowCoords]=useState(false);
  const joint=useRef<Row>({ready:!batch.joint_mode});const [jointReady,setJointReady]=useState(!batch.joint_mode);
  const blocker=useBlocker(!!onNext&&dirty&&!!page);
  useEffect(()=>{if(blocker.state==='blocked'){if(window.confirm('有未保存的整图修改，确定离开？'))blocker.proceed();else blocker.reset();}},[blocker]);
  const lease=useRef<{id:string;token:string}|null>(initialClaim?{id:initialClaim.id,token:initialClaim.claim_token}:null);
  const current=page||batch.images?.find((i:Row)=>i.id===selected);
  useEffect(()=>{
    let active=true;setSource('');const controller=new AbortController();
    const img=batch.images?.find((i:Row)=>i.id===selected);
    const endpoint=img?`/image-reviews/${batch.id}/assets/${img.asset_id}/preview`:'';
    if(img)previewQueue.load<Row>(`${user?.id||'anonymous'}:${endpoint}:false`,signal=>api(endpoint,{signal}),controller.signal).then(r=>{
      if(active&&r.content?.startsWith('data:image/jpeg;base64,'))setSource(r.content);
    }).catch(e=>active&&message.error(e.message));
    return()=>{active=false;controller.abort();};
  },[selected,batch.id,user?.id,message]);
  useEffect(()=>{
    const timer=setInterval(()=>{const held=lease.current;if(held)post(`/image-reviews/images/${held.id}/renew`,
      {claim_token:held.token}).catch(()=>setLost(true));},60000);
    return()=>{clearInterval(timer);const held=lease.current;lease.current=null;
      if(held)api(`/image-reviews/images/${held.id}/release`,{method:'POST',body:JSON.stringify({claim_token:held.token}),keepalive:true}).catch(()=>{});};
  },[]);
  const release=async()=>{const held=lease.current;if(held)await post(`/image-reviews/images/${held.id}/release`,{claim_token:held.token});
    lease.current=null;setPage(null);setLost(false);};
  const claim=async()=>{setBusy(true);try{const r=await post(`/image-reviews/images/${selected}/claim`);
    lease.current={id:r.id,token:r.claim_token};setPage(r);setLost(false);
    setPersons(r.items.filter((i:Row)=>i.status!=='excluded').map((i:Row)=>({item_id:i.id,annotation:i.annotation})));
  }catch(e:any){message.error(e.message);}finally{setBusy(false);}};
  const done=async(approve:boolean)=>{if(!page||!lease.current)return;setBusy(true);try{
    const body={revision:page.revision,claim_token:lease.current.token};
    if(approve)await post(`/image-reviews/images/${page.id}/approve`,dirty?{...body,persons}:body);
    else await put(`/image-reviews/images/${page.id}`,{...body,persons:joint.current.exclude_duplicate?[]:persons,
      ...(batch.joint_mode?{duplicate_decisions:joint.current.duplicate_decisions||[],exclude_duplicate:!!joint.current.exclude_duplicate}:{})});
    lease.current=null;setPage(null);setDirty(false);setLost(false);await refresh();
    message.success(approve?(dirty?'已保存微调并审核通过':'整图已由审核人确认通过'):'已保存补标，等待审核人确认');
    if(onNext){await onNext();return;}
    const next=batch.images.find((i:Row)=>i.id!==selected&&i.status!=='approved'&&(i.status!=='submitted'||i.editor_id!==user?.id));if(next)setSelected(next.id);
  }catch(e:any){message.error(e.message);if(e.status===409)setLost(true);}finally{setBusy(false);}};
  const canSubmit=!!page&&!busy&&!lost&&!!source&&jointReady;
  const doneRef=useRef(done);doneRef.current=done;
  useEffect(()=>{
    const onKey=(e:KeyboardEvent)=>{
      if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&canSubmit&&page){
        e.preventDefault();
        void doneRef.current(page.status==='submitted');
      }
    };
    window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);
  },[canSubmit,page]);
  const coord=(event:any):[number,number]=>{const rect=event.currentTarget.getBoundingClientRect();return [
    Math.max(0,Math.min(current.width,(event.clientX-rect.left)*current.width/rect.width)),
    Math.max(0,Math.min(current.height,(event.clientY-rect.top)*current.height/rect.height))];};
  const change=(index:number,update:Row)=>{setDirty(true);setPersons(old=>old.map((p,i)=>i===index?{...p,annotation:{...p.annotation,...update}}:p));};
  useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(dirty&&lease.current){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[dirty]);
  const canEditBoxes=!!page&&!lost&&(page.status==='pending'||(page.status==='submitted'&&!page.snapshot?.dedup_excluded));
  const primaryLabel=page?.status==='submitted'?(dirty?(onNext?'保存微调并通过（下一张）':'保存微调并审核通过'):(onNext?'审核通过并下一张':'独立确认整图完整')):(onNext?'保存修改并下一张':'保存整图并送确认');
  const displayPersons=page?persons:(current?batch.items.filter((i:Row)=>i.asset_id===current.asset_id&&i.status!=='excluded').map((i:Row)=>({annotation:i.annotation})):[]);
  const aspectRatio=current&&current.height?current.width/current.height:1;
  return <div>
    <div className="whole-toolbar">
      <Space wrap size={8}>
        {!onNext&&<Select aria-label="整图复核图片" style={{width:300}} value={selected} disabled={!!page||busy}
          options={batch.images?.map((i:Row)=>({value:i.id,label:`${i.filename} · ${states[i.status]}`}))}
          onChange={value=>{setSelected(value);setPage(null);}}/>}
        {!onNext&&<Button loading={busy} disabled={!selected||!!page||current?.status==='approved'||current?.status==='submitted'&&current?.editor_id===user?.id} onClick={claim}>领取整图</Button>}
        {onNext&&<Button disabled={busy} onClick={async()=>{if(dirty&&!window.confirm('这张图片有未保存修改，确定放弃修改并跳到下一张吗？'))return;setBusy(true);try{await release();setDirty(false);await onNext();}catch(e:any){message.error(e.message);}finally{setBusy(false);}}}>跳过，下一张</Button>}
        {page&&<Button disabled={busy} onClick={async()=>{if(dirty&&!window.confirm('有未保存修改，确定放弃并暂停？'))return;try{await release();setDirty(false);onPause?.();}catch(e:any){message.error(e.message);}}}>{onNext?'暂停并释放':'释放领取'}</Button>}
        {onNext&&page?.status==='submitted'&&<Button disabled={busy||lost} onClick={async()=>{const id=page.id,revision=page.revision;setBusy(true);try{await release();await post(`/image-reviews/images/${id}/reopen`,{revision});if(batch.joint_mode){await refresh();await onNext();}else await claim();}catch(e:any){message.error(e.message);}finally{setBusy(false);}}}>{batch.joint_mode?'退回标注并下一张':'发现问题，返回修改'}</Button>}
        {onNext&&lost&&<Button disabled={busy} onClick={()=>{if(!dirty||window.confirm('重新领取将加载服务器最新版本，放弃本地未保存修改？')){setDirty(false);void claim();}}}>重新领取本张</Button>}
        {batch.can_review&&current?.status!=='pending'&&!page&&<Button disabled={busy} onClick={async()=>{try{
          await post(`/image-reviews/images/${selected}/reopen`,{revision:current.revision});await refresh();
        }catch(e:any){message.error(e.message);}}}>返回修改</Button>}
      </Space>
      <Space wrap size={8}>
        {page&&<Tag color={persons.length?'blue':'default'}>{persons.length?`共 ${persons.length} 个目标`:'确认无目标整图'}</Tag>}
        {page&&<Button type="primary" loading={busy} disabled={!canSubmit} onClick={()=>done(page.status==='submitted')}>
          {primaryLabel}（Ctrl+Enter）
        </Button>}
      </Space>
    </div>
    <p className="whole-hint">{page?.status==='submitted'?'审核模式：可直接微调目标框与属性，按 Ctrl+Enter 保存微调并直接通过；如需大改或重判去重可点「退回标注」。':'在左图拖动可补充目标框，右侧直接修改属性；按 Ctrl+Enter 可快速保存并进入下一张。确认无目标时排除所有框后保存。'}</p>
    {lost&&<Alert style={{marginBottom:12}} type="warning" showIcon message="领取或修订已变化。本地修改保留，请释放后重新领取并核对。"/>}
    {page&&!source&&<Alert style={{marginBottom:12}} type="info" showIcon message="原图尚未加载成功，暂不能保存或确认；可等待加载，或跳过后重试。"/>}
    <div className="whole-workbench">
      <div className="whole-stage">
        {source&&current?<svg aria-label="整图标注画布" viewBox={`0 0 ${current.width} ${current.height}`}
          style={{display:'block',width:`min(100%, calc(64vh * ${aspectRatio}))`,aspectRatio:`${current.width}/${current.height}`,touchAction:'none',cursor:canEditBoxes?'crosshair':'default'}}
          onPointerDown={e=>{if(canEditBoxes){e.currentTarget.setPointerCapture(e.pointerId);const pt=coord(e);setDrawing(pt);setDragEnd(pt);}}}
          onPointerMove={e=>{if(drawing)setDragEnd(coord(e));}}
          onPointerCancel={()=>{setDrawing(null);setDragEnd(null);}}
          onPointerUp={e=>{if(!drawing)return;const end=coord(e);setDrawing(null);setDragEnd(null);
            const box=[Math.min(drawing[0],end[0]),Math.min(drawing[1],end[1]),Math.abs(end[0]-drawing[0]),Math.abs(end[1]-drawing[1])];
            if(box[2]>=2&&box[3]>=2){setDirty(true);setPersons(old=>[...old,{annotation:{bbox:box,...(template?unknownAnnotation(template):{labels:{hat:'unclear',sleeve:'unclear',upper_color:'other_or_unclear'}})}}]);}}}>
          <image href={source} width={current.width} height={current.height}/>
          {displayPersons.map((p:Row,i:number)=><g key={i} pointerEvents="none">
            <rect x={p.annotation.bbox[0]} y={p.annotation.bbox[1]} width={p.annotation.bbox[2]} height={p.annotation.bbox[3]}
              fill={hoverIdx===i?'rgba(46,98,80,0.14)':'none'} stroke={hoverIdx===i?'#18a058':'#ef4444'} strokeWidth={Math.max(1.5,current.width/320)}/>
            <text x={p.annotation.bbox[0]+2} y={Math.max(14,p.annotation.bbox[1]+14)} fill={hoverIdx===i?'#18a058':'#ef4444'} fontWeight="bold" fontSize={Math.max(12,current.width/36)}>{i+1}</text>
          </g>)}
          {drawing&&dragEnd&&<rect pointerEvents="none"
            x={Math.min(drawing[0],dragEnd[0])} y={Math.min(drawing[1],dragEnd[1])}
            width={Math.abs(dragEnd[0]-drawing[0])} height={Math.abs(dragEnd[1]-drawing[1])}
            fill="rgba(22,138,240,0.12)" stroke="#168af0" strokeDasharray="4 2" strokeWidth={Math.max(1.5,current.width/320)}/>}
        </svg>:<div className="muted">正在加载原图…</div>}
      </div>
      <div className="whole-panel">
        {batch.joint_mode&&page&&<DuplicateAnnotationPanel key={page.id+':'+page.revision} image={page} editable={!!batch.can_edit&&page.status==='pending'} onChange={value=>{joint.current=value;setJointReady(value.ready);if(value.edited)setDirty(true);}}/>}
        {page&&<div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8}}>
          <strong>目标与属性列表（{persons.length}）</strong>
          <Button type="link" size="small" onClick={()=>setShowCoords(v=>!v)}>{showCoords?'隐藏坐标数值':'展开坐标微调'}</Button>
        </div>}
        {page&&!persons.length&&<Alert type="info" showIcon message="当前图片没有目标框" description={page.snapshot?.dedup_excluded?'本图已标记为重复排除，核对无误后直接点右上角通过即可；如不同意排除，请点「退回标注」。':'如果画面里确实无人/无目标，直接点右上角保存/通过即可；如有漏检，请在左图上按住鼠标拖框补充。'}/>}
        {page&&persons.map((p,i)=><div key={i} className={`whole-target-card${hoverIdx===i?' active':''}`}
          onMouseEnter={()=>setHoverIdx(i)} onMouseLeave={()=>setHoverIdx(null)}>
          <div className="whole-target-head">
            <Tag color={hoverIdx===i?'green':'red'}>目标 {i+1}</Tag>
            <Button size="small" danger disabled={!canEditBoxes} onClick={()=>{setDirty(true);setPersons(old=>old.filter((_,j)=>j!==i));}}>排除此框</Button>
          </div>
          <Space wrap size={[10,8]}>
            {template?<TemplateControls template={template} annotation={p.annotation} disabled={!canEditBoxes} onChange={v=>change(i,v)}/>:<>{Object.entries(choices).map(([field,values])=><Select key={field} aria-label={`${field}-${i}`}
              value={p.annotation.labels[field]} disabled={!canEditBoxes} style={{width:130}}
              options={values.map(v=>({value:v,label:labels[v]}))} onChange={v=>change(i,{labels:{...p.annotation.labels,[field]:v}})}/>)}
            </>}
          </Space>
          {showCoords&&<div className="whole-target-coords">
            <span className="muted" style={{fontSize:12}}>坐标 (x,y,w,h)：</span>
            {p.annotation.bbox.map((v:number,j:number)=><InputNumber key={j} size="small" aria-label={`框-${i}-${j}`} value={Math.round(v*10)/10}
              disabled={!canEditBoxes} min={0} style={{width:74}} onChange={n=>{const b=[...p.annotation.bbox];b[j]=n||0;change(i,{bbox:b});}}/>)}
          </div>}
        </div>)}
      </div>
    </div>
  </div>;
}
