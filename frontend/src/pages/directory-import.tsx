/** 网页用户选择目录即可接入，不安装运行环境、不接触源码或批次令牌。 */
import {useContext,useEffect,useRef,useState} from 'react';
import {Link,useSearchParams,useBlocker} from 'react-router-dom';
import {Alert,App,Button,Card,Checkbox,Descriptions,Input,Modal,Pagination,Popconfirm,Progress,Select,Space,Table} from 'antd';
import {FolderOpenOutlined} from '@ant-design/icons';
import {api,bytes,errorText,key,LICENSE_PRESETS,Row} from '../api';
import {Session} from '../main';
import {DirectoryDraft,DirectorySelection,prepareDirectory,selectDirectory,transferDirectory} from '../directory-import';
import {clearDirectoryDraft,readDirectoryDraft,saveDirectoryDraft} from '../directory-drafts';
import {directoryHasher} from '../directory-hasher';
import {uploadRequest} from '../uploads';

export function DirectoryImportPage(){
  const {user,config}=useContext(Session),{message}=App.useApp(),[params,setParams]=useSearchParams();
  const versionId=params.get('version')||'',resumeBatch=params.get('batch')||'';
  const [datasets,setDatasets]=useState<Row[]>([]),[dataset,setDataset]=useState(''),[versions,setVersions]=useState<Row[]>([]);
  const [version,setVersion]=useState<Row>(),[draft,setDraft]=useState<DirectoryDraft>();
  const [selection,setSelection]=useState<DirectorySelection>(),[source,setSource]=useState(''),[license,setLicense]=useState('');
  const [ready,setReady]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('');
  const [progress,setProgress]=useState(0),[ackSkipped,setAckSkipped]=useState(false),[issuePage,setIssuePage]=useState(1),[dragging,setDragging]=useState(false),[folderName,setFolderName]=useState('');
  const [result,setResult]=useState<Row>();
  const blocker=useBlocker(busy);
  const controller=useRef<AbortController|null>(null),input=useRef<HTMLInputElement|null>(null),searchTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const preparedCache=useRef<{selection:DirectorySelection;source:string;license:string;draft:DirectoryDraft}|null>(null);
  const hashCache=useRef<Map<string,string>>(new Map());
  const completedIds=useRef<Set<string>>(new Set());
  const mounted=useRef(true);
  const supported=typeof Worker!=='undefined' && !!globalThis.indexedDB && !!navigator.locks &&
    'webkitdirectory' in document.createElement('input');
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;controller.current?.abort();clearTimeout(searchTimer.current);};},[]);
  useEffect(()=>{
    if(!busy)return;
    const prevent=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',prevent);return()=>window.removeEventListener('beforeunload',prevent);
  },[busy]);
  useEffect(()=>{if(!busy&&blocker.state==='blocked')blocker.proceed();},[busy,blocker]);
  useEffect(()=>{
    let current=true;controller.current?.abort();preparedCache.current=null;hashCache.current.clear();completedIds.current.clear();setReady(false);setSelection(undefined);setDraft(undefined);setResult(undefined);setError('');setProgress(0);setStatus('');
    if(!versionId || !user)return;
    Promise.all([api(`/versions/${versionId}`),readDirectoryDraft(user.id,versionId)]).then(([v,saved])=>{
      if(!current)return;
      if(!v.can_manage || !['draft','rejected'].includes(v.status))throw new Error('请选择你负责的草稿版本');
      if(!['image','multimodal'].includes(v.dataset.modality))throw new Error('图片文件夹上传仅支持图像或多模态数据集，请选择正确类型');
      if(resumeBatch && saved?.batchId!==resumeBatch)throw new Error('本浏览器没有此批次的续传清单。请回原浏览器继续；清理记录或更换电脑后不能自动恢复此网页批次。');
      setVersion(v);setDraft(saved);setSource(saved?.source??v.source??'');setLicense(saved?.license??v.license??'');setReady(true);
    }).catch(e=>{if(current)setError(e.message);});
    return()=>{current=false;controller.current?.abort();};
  },[versionId,user?.id,resumeBatch]);
  const searchDatasets=async(q='')=>{
    try{const response=await api(`/datasets?mine=true&limit=50&q=${encodeURIComponent(q)}`);if(mounted.current)setDatasets(response.items);}
    catch(e:any){if(mounted.current)setError(e.message);}
  };
  useEffect(()=>{if(!versionId)searchDatasets();},[versionId,user?.id]);
  const chooseDataset=async(id:string)=>{
    setDataset(id);setVersions([]);setError('');
    try{const response=await api(`/datasets/${id}`);setVersions(response.versions.filter((v:Row)=>['draft','rejected'].includes(v.status)));}
    catch(e:any){setError(e.message);}
  };
  const start=async()=>{
    if(!user || !selection || busy || !ready)return;
    const abort=new AbortController();controller.current=abort;setBusy(true);setError('');setResult(undefined);
    let currentPhase:'hashing'|'uploading'='hashing';
    try{
      await navigator.locks.request(`directory-import:${user.id}:${versionId}`,{ifAvailable:true},async lock=>{
        if(!lock)throw new Error('另一个页面正在处理此版本，请先在那个页面暂停');
        const previous=await readDirectoryDraft(user.id,versionId);
        if(resumeBatch && previous?.batchId!==resumeBatch)throw new Error('此浏览器续传记录已变化，请重新打开批次');
        const cached=preparedCache.current;
        const canReusePrepared=!!cached && cached.selection===selection && cached.source===source && cached.license===license
          && (!previous || previous.fingerprint===cached.draft.fingerprint);
        let prepared:DirectoryDraft;
        if(canReusePrepared){
          // 同页暂停后继续：直接复用已通过校验的清单，进度条绝不归零。
          prepared={...cached.draft,batchId:previous?.batchId??cached.draft.batchId};
          currentPhase='uploading';
          setStatus(completedIds.current.size>0?`已跳过 ${completedIds.current.size} 个已完成文件，正在继续上传…`:'正在从上次断点继续上传…');
        }else{
          currentPhase='hashing';
          const cachedAtStart=hashCache.current.size;
          const resumingHash=cachedAtStart>0;
          if(!resumingHash)setProgress(0);
          const hasher=directoryHasher(abort.signal);
          const cachedDigest=async(blob:Blob)=>{
            if(blob instanceof File){
              const fKey=`${blob.webkitRelativePath||blob.name}:${blob.size}:${blob.lastModified}`;
              const hit=hashCache.current.get(fKey);
              if(hit)return hit;
              const computed=await hasher.hash(blob);
              hashCache.current.set(fKey,computed);
              return computed;
            }
            return hasher.hash(blob);
          };
          try{
            setStatus(resumingHash?`继续校验剩余文件（已缓存 ${cachedAtStart} 个）…`:'正在校验文件夹，校验完成后才会开始传输');
            prepared=await prepareDirectory(selection,previous??{ownerId:user.id,versionId,createKey:key(),
              sourceId:'browser-'+key(),source,license},cachedDigest,abort.signal,(count,total)=>{
              if(count<=cachedAtStart && count<total)return;
              const pct=Math.round(count/total*100);
              setStatus(`校验文件 ${count} / ${total}`);
              setProgress(prev=>resumingHash?Math.max(prev,pct):pct);
            },previous);
            preparedCache.current={selection,source,license,draft:prepared};
          }finally{hasher.close();}
          currentPhase='uploading';
          if(completedIds.current.size===0)setProgress(0);
          setStatus(completedIds.current.size>0?`校验完成，继续上传（已跳过 ${completedIds.current.size} 个）…`:'校验完成，开始上传…');
        }
        const save=async(value:DirectoryDraft)=>{
          await saveDirectoryDraft(value);
          if(preparedCache.current && preparedCache.current.selection===selection){
            preparedCache.current={...preparedCache.current,draft:value};
          }
          if(mounted.current)setDraft(value);
        };
        const response=await transferDirectory(prepared,selection,
          (path,init={})=>uploadRequest(path,init,abort.signal,setStatus),save,abort.signal,(count,total,path,skipped=0)=>{
            if(mounted.current){
              const pct=Math.round(count/total*100);
              // 上传阶段进度条单调前进，绝不倒退归零。
              setProgress(prev=>Math.max(prev,pct));
              if(skipped>0 && count===skipped)setStatus(`已跳过 ${skipped} 个已完成文件，正在定位断点…`);
              else if(skipped>0)setStatus(`已跳过 ${skipped} 个已完成 · 继续上传 ${count} / ${total} · ${path}`);
              else setStatus(`正在上传 ${count} / ${total} · ${path}`);
            }
          },completedIds.current);
        if(mounted.current){setProgress(100);setResult(response);setStatus('文件已完整传输，请核对后台检查结果');}
      });
    }catch(e:any){
      if(mounted.current){
        if(abort.signal.aborted)setStatus(currentPhase==='hashing'?`校验已暂停（已缓存 ${hashCache.current.size} 个文件校验结果），点击「继续校验并上传」将直接续算剩余文件。`:'上传已暂停（已完成文件和分片已保留），点击「继续上传」将直接从断点接续。');
        else{
          if(typeof e?.message==='string'&&e.message.includes('已取消')){preparedCache.current=null;completedIds.current.clear();}
          setError(e.message);setStatus('');
        }
      }
    }finally{if(mounted.current)setBusy(false);controller.current=null;}
  };
  const pickDirectoryFiles=(picked:File[])=>{
    try{
      const chosen=selectDirectory(picked,config);
      preparedCache.current=null;hashCache.current.clear();completedIds.current.clear();setProgress(0);setStatus('');
      setSelection(chosen);setAckSkipped(false);setIssuePage(1);setError('');setResult(undefined);
      const firstPath=picked.find(f=>f.webkitRelativePath)?.webkitRelativePath||'';
      setFolderName(firstPath?firstPath.split('/')[0]:'本地文件夹');
    }catch(err:any){preparedCache.current=null;hashCache.current.clear();completedIds.current.clear();setSelection(undefined);setFolderName('');setError(errorText(err));}
  };
  const readDroppedEntry=async(entry:any,prefix=''):Promise<File[]>=>{
    if(!entry)return [];
    if(entry.isFile){
      return new Promise(resolve=>entry.file((file:File)=>{
        const rel=prefix?`${prefix}/${file.name}`:file.name;
        if(!file.webkitRelativePath){try{Object.defineProperty(file,'webkitRelativePath',{value:rel,configurable:true});}catch{}}
        resolve([file]);
      },()=>resolve([])));
    }
    if(entry.isDirectory){
      const reader=entry.createReader();const children:any[]=[];
      await new Promise<void>(resolve=>{const next=()=>reader.readEntries((batch:any[])=>{if(!batch.length)resolve();else{children.push(...batch);next();}},()=>resolve());next();});
      const nextPrefix=prefix?`${prefix}/${entry.name}`:entry.name;
      return (await Promise.all(children.map(c=>readDroppedEntry(c,nextPrefix)))).flat();
    }
    return [];
  };
  const handleDrop=async(e:React.DragEvent)=>{
    e.preventDefault();setDragging(false);
    if(busy||!supported||!ready)return;
    const items=Array.from(e.dataTransfer.items||[]);
    const entries=items.map(i=>(i as any).webkitGetAsEntry?.()).filter(Boolean);
    const picked=entries.length?(await Promise.all(entries.map(en=>readDroppedEntry(en)))).flat():Array.from(e.dataTransfer.files||[]);
    if(picked.length)pickDirectoryFiles(picked);
  };
  const issues=[...(selection?.blocked??[]),...(selection?.skipped??[])];
  return <><Link to={versionId?`/imports?version=${versionId}`:'/imports'}>← 导入批次</Link><div className="page-title" style={{marginTop:18}}><div>
    <h1>从本地文件夹上传图片</h1><p>选择文件夹即可递归接入图片，自动校验、分片上传，并跟踪每张图片的检查结果。</p>
  </div></div>
    <Alert showIcon type="info" message="无需安装软件或下载项目源码" description="上传期间请保留此页、保持联网并避免电脑休眠。查看服务器进度会打开新标签页，上传继续在此执行；切换本站其他页面前会询问是否暂停。刷新后需重新选择原文件夹续传。"/>
    {!supported&&<Alert style={{marginTop:16}} type="warning" showIcon message="当前浏览器不具备目录上传和续传能力，请使用支持这些功能的桌面浏览器。"/>}
    {error&&<Alert style={{marginTop:16}} type="error" showIcon message={error}
      description={error.includes('已取消')?'服务器上的该导入批次已被取消，无法继续向旧批次续传；但本机浏览器里仍保留着该旧批次的续传记录。请点击右侧「清除旧批次记录」后，即可新建批次上传。':undefined}
      action={error.includes('已取消')&&draft&&!busy?<Button size="small" danger onClick={async()=>{
        try{await navigator.locks.request(`directory-import:${user!.id}:${versionId}`,{ifAvailable:true},async lock=>{
          if(!lock)throw new Error('其他页面正在上传，不能清除记录');
          await clearDirectoryDraft(user!.id,versionId);
          preparedCache.current=null;completedIds.current.clear();
          setDraft(undefined);setError('');setProgress(0);
          if(resumeBatch)setParams({version:versionId});
          else setStatus('已清除已取消的旧批次记录（当前文件夹与校验缓存已保留），点击下方按钮即可新建批次上传。');
        });}catch(e:any){message.error(errorText(e));}
      }}>清除旧批次记录</Button>:undefined}/>}
    {!versionId?<Card title="先选择目标草稿版本" style={{marginTop:20}}><Space wrap>
      <Select style={{width:300}} value={dataset||undefined} placeholder="选择我的数据集" showSearch filterOption={false}
        onSearch={q=>{clearTimeout(searchTimer.current);searchTimer.current=setTimeout(()=>searchDatasets(q),300);}}
        options={datasets.map(d=>({value:d.id,label:d.name}))} onChange={chooseDataset}/>
      <Select style={{width:220}} placeholder="选择草稿版本" options={versions.map(v=>({value:v.id,label:`版本 ${v.number}`}))}
        onChange={value=>setParams({version:value})}/><Link to="/upload">创建新数据集和草稿</Link>
    </Space></Card>:<Card title={version?`${version.dataset?.name||'目标数据集'} · 版本 ${version.number}`:'正在读取目标版本'} style={{marginTop:20}}>
      {version&&<p><Link to={`/datasets/${version.dataset_id}?version=${versionId}`} target="_blank" rel="noopener noreferrer">查看目标数据集（新标签页）</Link></p>}
      <label>来源说明<Input.TextArea value={source} onChange={e=>setSource(e.target.value)} maxLength={2000} disabled={busy||!!draft} rows={2}/></label>
      <div style={{margin:'12px 0 16px'}}>
        <label style={{display:'block',marginBottom:4}}>使用许可 / 授权条款</label>
        <Select style={{width:'100%',marginBottom:8}} disabled={busy||!!draft}
          value={LICENSE_PRESETS.some(p=>p.value!=='__custom__'&&p.value===license)?license:'__custom__'}
          options={LICENSE_PRESETS.map(({value,label})=>({value,label}))}
          onChange={v=>{if(v!=='__custom__')setLicense(v);else if(LICENSE_PRESETS.some(p=>p.value===license))setLicense('');}}/>
        <div className="muted" style={{marginBottom:6}}>{(LICENSE_PRESETS.find(p=>p.value===license)||LICENSE_PRESETS[LICENSE_PRESETS.length-1]).desc}</div>
        {!LICENSE_PRESETS.some(p=>p.value!=='__custom__'&&p.value===license)&&<Input value={license} onChange={e=>setLicense(e.target.value)} maxLength={1000} disabled={busy||!!draft} placeholder="请填写自定义许可或授权条款"/>}
      </div>
      <input type="file" multiple hidden style={{display:'none'}} ref={node=>{input.current=node;if(node){node.setAttribute('webkitdirectory','');node.setAttribute('directory','');}}}
        aria-label="选择本地图片文件夹" disabled={busy||!supported||!ready} onChange={e=>{
          pickDirectoryFiles(Array.from(e.target.files??[]));e.target.value='';
        }}/>
      <div className={`upload-drop${dragging?' dragging':''}`} style={{marginBottom:16}}
        onDragOver={e=>{e.preventDefault();if(!busy&&supported&&ready)setDragging(true);}}
        onDragLeave={()=>setDragging(false)}
        onDrop={handleDrop}>
        <FolderOpenOutlined/>
        <h2>{dragging?'松开鼠标即可读取此文件夹':selection?`已选文件夹「${folderName}」`:'拖拽本地图片文件夹到此处，或点击下方按钮选择'}</h2>
        <p>{selection?`共识别 ${selection.files.length} 张合格图片（${bytes(selection.bytes)}）${selection.blocked.length?`，${selection.blocked.length} 个须修复`:''}${selection.skipped.length?`，${selection.skipped.length} 个不支持格式`:''}`:'自动递归扫描子目录图片，支持 JPG / PNG / WebP，浏览器本地校验后分片断点续传。'}</p>
        <Space wrap size={12} className="upload-drop-actions">
          <Button type={selection?'default':'primary'} size="large" icon={<FolderOpenOutlined/>} disabled={busy||!supported||!ready} onClick={()=>input.current?.click()}>
            {draft?'重新选择原文件夹':selection?'更换文件夹':'选择本地文件夹'}</Button>
          <Button type="primary" size="large" loading={busy} disabled={!ready||!supported||!selection?.files.length||!!selection?.blocked.length||
            !!selection?.skipped.length&&!ackSkipped} onClick={start}>{preparedCache.current?.selection===selection?'继续上传':hashCache.current.size>0?'继续校验并上传':draft?'校验并继续上传':'校验并开始上传'}</Button>
          {busy&&<Button size="large" onClick={()=>controller.current?.abort()}>暂停</Button>}
        </Space>
        {draft?.batchId&&<div style={{marginTop:12}}><Link to={`/imports/${draft.batchId}`} target="_blank" rel="noopener noreferrer">查看服务器进度与检查结果（新标签页）</Link></div>}
      </div>
      {selection&&<Descriptions style={{marginTop:18}} items={[
        {key:'count',label:'合格图片',children:selection.files.length}, {key:'bytes',label:'原图大小',children:bytes(selection.bytes)},
        {key:'blocked',label:'须修复',children:selection.blocked.length},{key:'skipped',label:'不支持格式',children:selection.skipped.length}]}/>}
      {!!selection?.blocked.length&&<Alert type="error" message="请先修复以下不合格图片，再重新选择文件夹；不会悄悄省略这些图片。"/>}
      {!!selection?.skipped.length&&<Checkbox checked={ackSkipped} disabled={busy} onChange={e=>setAckSkipped(e.target.checked)}>
        我确认不上传列出的 {selection.skipped.length} 个不支持格式的文件</Checkbox>}
      {!!issues.length&&<><Table style={{marginTop:16}} rowKey="path" pagination={false} dataSource={issues.slice((issuePage-1)*50,issuePage*50)}
        columns={[{title:'相对文件路径',dataIndex:'path',ellipsis:true},{title:'问题',dataIndex:'reason'}]}/>
        <Pagination current={issuePage} pageSize={50} total={issues.length} showSizeChanger={false} onChange={setIssuePage}/></>}
      {(busy||status)&&<><Progress style={{marginTop:20}} percent={progress}/><p aria-live="polite">{status}</p></>}
      {result&&<Alert showIcon type={result.status==='completed'?'success':'warning'} message={result.status==='completed'?'整批文件检查通过':'传输已完成，后台检查结果仍需处理'}
        description={`检查通过 ${result.counts?.clean??0}，检查中 ${result.counts?.checking??0}，失败 ${result.counts?.failed??0}。文件入库后仍须治理、人工复核和发布。`}/>}
      {draft&&!busy&&<p style={{marginTop:18}}><Popconfirm title="仅清除这台浏览器的续传记录？" description="不会取消或删除服务器批次。清除后无法自动匹配原批次，请先确认已完成或已在批次页取消。"
        onConfirm={async()=>{try{await navigator.locks.request(`directory-import:${user!.id}:${versionId}`,{ifAvailable:true},async lock=>{
          if(!lock)throw new Error('其他页面正在上传，不能清除记录');await clearDirectoryDraft(user!.id,versionId);preparedCache.current=null;hashCache.current.clear();completedIds.current.clear();setDraft(undefined);setSelection(undefined);setProgress(0);setStatus('');
        });}catch(e:any){message.error(errorText(e));}}}><Button type="link">清除本机续传记录以准备新批次</Button></Popconfirm></p>}
    </Card>}
    <Modal title="正在校验或上传，是否暂停并离开？" open={blocker.state==='blocked'}
      okText="暂停并离开" cancelText="留在此页继续上传" onCancel={()=>blocker.reset?.()}
      onOk={()=>{controller.current?.abort();blocker.proceed?.();}}>
      <p>离开当前页面会停止继续读取本地图片。已完成文件和已收到的分片会保留，之后可重新选择原目录续传。</p>
      <p>仅查看服务器进度请留在此页，使用“查看服务器进度与检查结果（新标签页）”。</p>
    </Modal>
  </>;
}
