/** 【学习标注：数据资产页面】目录、看板、数据集详情、版本表单和分片上传。 */
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Alert, App, Button, Card, Checkbox, Descriptions, Empty, Form, Input, InputNumber, Modal, Popconfirm, Progress, Select, Space, Spin, Statistic, Table, Tag } from 'antd';
import { ArrowRightOutlined, AudioOutlined, CheckCircleOutlined, CloudUploadOutlined, DatabaseOutlined, DeleteOutlined, DownloadOutlined, FileAddOutlined, FileTextOutlined, FolderOpenOutlined, PictureOutlined, PlusOutlined, StarOutlined, VideoCameraOutlined } from '@ant-design/icons';
import { api, bytes, date, errorText, key, labels, LICENSE_PRESETS, post, remove, Row } from '../api';
import { Session } from '../main';
import {tierOptions,DatasetDescriptionEditor} from './delivery';
import {ReviewTemplateEditor} from '../review-template';
import {FLAG_META,QualityReportModal} from '../quality-report';
import { fileProblem, uploadFile } from '../uploads';

export const Status = ({value}:{value:string}) => <Tag color={['published','clean','approved','completed','active'].includes(value)?'green':['rejected','failed','blocked'].includes(value)?'red':['pending','pending_review','quarantine','running'].includes(value)?'gold':'default'}>{labels[value]||value}</Tag>;
export const PageTitle=({title,subtitle,extra}:{title:string;subtitle:string;extra?:React.ReactNode})=><div className="page-title"><div><div className="eyebrow">YOUR DATA, CONNECTED</div><h1>{title}</h1><p>{subtitle}</p></div>{extra}</div>;
const icons:Record<string,React.ReactNode>={text:<FileTextOutlined/>,image:<PictureOutlined/>,audio:<AudioOutlined/>,video:<VideoCameraOutlined/>,tabular:<DatabaseOutlined/>,multimodal:<FolderOpenOutlined/>};

export function Catalog({mine=false}:{mine?:boolean}){
  // 【功能：目录】筛选条件映射为 GET /datasets 查询参数，权限过滤由后端完成。
  const {user,login}=useContext(Session),{message}=App.useApp(),navigate=useNavigate();
  const [rows,setRows]=useState<Row[]>([]),[total,setTotal]=useState(0),[q,setQ]=useState(''),[modality,setModality]=useState(''),[favorite,setFavorite]=useState(false),[loading,setLoading]=useState(true),[page,setPage]=useState(0);
  useEffect(()=>{let active=true;setLoading(true);api(`/datasets?mine=${mine}&favorites=${favorite}&q=${encodeURIComponent(q)}&offset=${page*12}&limit=12${modality?'&modality='+modality:''}`).then(d=>{if(active){setRows(d.items);setTotal(d.total);}}).catch(e=>message.error(errorText(e))).finally(()=>active&&setLoading(false));return()=>{active=false;};},[q,modality,mine,favorite,page,message]);
  return <><PageTitle title={mine?'我的数据集':'发现下一份好数据'} subtitle={mine?'管理你的数据资产，从第一份草稿到每一个发布版本。':'汇聚可信的训练与评测数据，让每一次探索都有更好的起点。'} extra={<Button type="primary" size="large" icon={<PlusOutlined/>} onClick={()=>user?navigate('/upload'):login()}>上传数据集</Button>}/>
    {!mine&&<div className="catalog-banner"><div><Tag bordered={false}>DATA COLLECTION</Tag><h2>让优质数据，连接更多可能。</h2><p>可追溯的来源 · 清晰的使用许可 · 受控的数据访问</p><span>从浏览、申请到使用，协作在一个平台完成 <ArrowRightOutlined/></span></div><div className="banner-art" aria-hidden><div className="art-ring ring-one"/><div className="art-ring ring-two"/><div className="art-stack"><DatabaseOutlined/><span>DATA</span></div><span className="art-label">CONTROLLED / VERSIONED</span></div></div>}
    <div className="catalog-toolbar"><div className="filter-pills">{[['','全部数据'],['text','文本'],['image','图像'],['audio','音频'],['video','视频'],['tabular','表格'],['multimodal','多模态']].map(([id,name])=><button key={id} className={modality===id?'active':''} onClick={()=>{setModality(id);setPage(0);}}>{name}</button>)}</div><Input.Search aria-label="搜索数据集" placeholder="搜索名称、描述…" onSearch={v=>{setQ(v);setPage(0);}} allowClear style={{width:260}}/></div>
    <div className="results-label"><span>共 <strong>{total}</strong> 个{mine?'我的':'可见'}数据集</span>{user&&<Checkbox checked={favorite} onChange={e=>{setFavorite(e.target.checked);setPage(0);}}>只看收藏</Checkbox>}</div>
    <Spin spinning={loading}><div className="dataset-grid">{rows.map(ds=><Card key={ds.id} className="dataset-card" onClick={()=>navigate(`/datasets/${ds.id}`)}><div className="card-top"><div className={`dataset-icon ${ds.modality}`}>{icons[ds.modality]}</div><Tag bordered={false} color={ds.access_mode==='open'?'green':'default'}>{labels[ds.access_mode]}</Tag></div><h3>{ds.name}</h3>{ds.latest_quality_tier&&<Tag color={ds.latest_quality_tier==='certified'?'green':'default'}>{labels[ds.latest_quality_tier]}</Tag>}<p className="dataset-description">{ds.description||'发布者尚未填写描述。'}</p><div className="tags">{ds.tags?.slice(0,3).map((tag:string)=><Tag key={tag}>{tag}</Tag>)}{!ds.tags?.length&&<Tag>{labels[ds.modality]}</Tag>}</div><div className="card-meta"><span>{ds.space_name}</span><span>{ds.published_versions?`${ds.published_versions} 个发布版本`:'草稿'} <ArrowRightOutlined/></span></div></Card>)}</div>{!rows.length&&!loading&&<div className="empty-panel"><Empty description={mine?'还没有数据集，上传第一份数据开始协作。':'当前筛选下还没有发布的数据集。'}/></div>}</Spin>
    {total>12&&<Space style={{marginTop:24}}><Button disabled={!page} onClick={()=>setPage(page-1)}>上一页</Button><span>{page+1} / {Math.ceil(total/12)}</span><Button disabled={(page+1)*12>=total} onClick={()=>setPage(page+1)}>下一页</Button></Space>}
  </>;
}

export function Overview(){
  // 【功能：运营看板】读取 /stats 的真实业务统计，不使用前端演示数字。
  const [stats,setStats]=useState<Row>({}),[jobs,setJobs]=useState<Row[]>([]);const {message}=App.useApp(),{user}=useContext(Session);
  useEffect(()=>{Promise.all([api('/stats').then(setStats),api('/jobs?compact=true&limit=5').then(d=>setJobs(d.items||[]))]).catch(e=>message.error(errorText(e)));},[message]);
  return <><PageTitle title={`你好，${user?.name||'数据伙伴'}`} subtitle="数据资产、协作进度和处理状态，尽在掌握。" extra={<Link to="/upload"><Button type="primary" icon={<PlusOutlined/>}>创建数据集</Button></Link>}/><div className="stat-grid">{[['数据集',stats.datasets,'个'],['已发布版本',stats.published,'个'],['待处理申请',stats.pending_applications,'项'],['存储用量',bytes(stats.storage_bytes),'']].map(([title,value,suffix])=><Card key={title}><Statistic title={title} value={value??0} suffix={suffix}/></Card>)}</div><div className="two-column"><Card title="最近处理任务" extra={<Link to="/jobs">查看全部 →</Link>}><Table rowKey="id" dataSource={jobs} pagination={false} columns={[{title:'任务',dataIndex:'kind',render:v=>v==='thumbnail'?'缩略图生成':labels[v]||v},{title:'数据集',render:(_:any,r:Row)=>r.dataset_id?<Link to={`/datasets/${r.dataset_id}?version=${r.version_id}`}>{r.dataset_name}{r.version_number?` · v${r.version_number}`:''}</Link>:'—'},{title:'状态',dataIndex:'status',render:v=><Status value={v}/>},{title:'创建时间',dataIndex:'created_at',render:date}]}/></Card><Card title="数据协作，从这里开始"><div className="quick-links">{[['/upload','上传并发布','建立版本清晰、来源可追溯的数据资产'],['/requests','处理协作申请','让合适的人获得合适的数据'],['/organizations','管理组织空间','邀请成员，共享数据与工作进度']].map(([path,title,desc])=><Link key={path} to={path}><span><strong>{title}</strong><small>{desc}</small></span><ArrowRightOutlined/></Link>)}</div></Card></div><div className="stat-grid secondary-stats">{[['文件数量',stats.files],['下载请求',stats.downloads],['申请通过率',`${stats.approval_rate||0}%`],['失败任务',stats.failed_jobs]].map(([title,value])=><Card key={title}><Statistic title={title} value={value??0}/></Card>)}</div></>;
}

export function DatasetPage(){
  // 【功能：数据集详情】把版本元数据、质量报告、许可确认、申请、预览和任务入口集中展示。
  const {id}=useParams(),{user,login,spaces}=useContext(Session),{message}=App.useApp();
  const [detailParams]=useSearchParams();const urlVersion=detailParams.get('version')||'';
  const [assetPage,setAssetPage]=useState(1),[assetQ,setAssetQ]=useState(''),[assetStatus,setAssetStatus]=useState(''),[assetLoading,setAssetLoading]=useState(false);
  const [ds,setDs]=useState<Row>(),[v,setV]=useState<Row>(),[vid,setVid]=useState(urlVersion),[versionJobs,setVersionJobs]=useState<Row[]>([]),[apply,setApply]=useState(false),[newVersion,setNewVersion]=useState(false),[preview,setPreview]=useState<Row>(),[convert,setConvert]=useState(false),[projects,setProjects]=useState<Row[]>([]),[report,setReport]=useState(false),[qualityOpen,setQualityOpen]=useState(false);
  const [loadError,setLoadError]=useState(''),[detailLoading,setDetailLoading]=useState(true);
  const loadSequence=useRef(0),activeVidRef=useRef(urlVersion),activeJobsRef=useRef(false);
  const fetchVersionJobs=useCallback(async(versionId:string)=>{
    if(!user||!versionId){setVersionJobs([]);return [];}
    try{
      const res=await api(`/jobs?compact=true&limit=15&version_id=${encodeURIComponent(versionId)}`);
      const list=(res.items||[]).filter((j:Row)=>!['scan','thumbnail'].includes(j.kind)).slice(0,5);
      setVersionJobs(list);
      return list;
    }catch{return [];}
  },[user]);
  const load=useCallback(async(overrideVid?:string)=>{
    const sequence=++loadSequence.current;setDetailLoading(true);setLoadError('');
    try{
      const d=await api(`/datasets/${id}`);
      if(sequence!==loadSequence.current)return;
      setDs(d);
      const candidate=overrideVid!==undefined?overrideVid:activeVidRef.current;
      const selected=(candidate&&d.versions?.some((x:Row)=>x.id===candidate))?candidate:(d.versions?.[0]?.id||'');
      activeVidRef.current=selected;setVid(selected);
      if(selected){
        setAssetPage(1);setAssetQ('');setAssetStatus('');
        const version=await api(`/versions/${selected}`);
        if(sequence!==loadSequence.current)return;
        setV(version);
        if(user&&(version.can_manage||version.can_download)){
          const list=await fetchVersionJobs(selected);
          activeJobsRef.current=list.some((j:Row)=>['queued','running'].includes(j.status));
        }else{setVersionJobs([]);activeJobsRef.current=false;}
      }else{setV(undefined);setVersionJobs([]);activeJobsRef.current=false;}
    }catch(e:any){if(sequence===loadSequence.current)setLoadError(e.message);}
    finally{if(sequence===loadSequence.current)setDetailLoading(false);}
  },[id,user,fetchVersionJobs]);
  useEffect(()=>{activeVidRef.current=urlVersion;void load(urlVersion);},[id,urlVersion,user,load]);
  useEffect(()=>{
    if(!v?.assets?.some((a:Row)=>a.status==='quarantine'))return;
    const t=setInterval(()=>{void load(activeVidRef.current);},3000);
    return()=>clearInterval(t);
  },[v,load]);
  const hasRunningJobs=versionJobs.some(j=>['queued','running'].includes(j.status));
  useEffect(()=>{
    if(!hasRunningJobs||!activeVidRef.current)return;
    const targetVid=activeVidRef.current;
    const t=setInterval(async()=>{
      const list=await fetchVersionJobs(targetVid);
      const stillRunning=list.some((j:Row)=>['queued','running'].includes(j.status));
      if(activeJobsRef.current&&!stillRunning){
        activeJobsRef.current=false;
        void load(targetVid);
      }else{activeJobsRef.current=stillRunning;}
    },3000);
    return()=>clearInterval(t);
  },[hasRunningJobs,fetchVersionJobs,load]);
  useEffect(()=>{if(apply)Promise.all(spaces.map(sp=>api(`/spaces/${sp.id}/projects`))).then(x=>setProjects(x.flat())).catch(()=>{});},[apply,spaces]);
  const loadAssets=async(nextPage:number,nextQ:string,nextStatus:string)=>{
    if(!v)return;
    setAssetLoading(true);
    try{
      const qs=new URLSearchParams({limit:'50',offset:String((nextPage-1)*50)});
      if(nextQ.trim())qs.set('q',nextQ.trim());
      if(nextStatus)qs.set('status',nextStatus);
      const result=await api(`/versions/${v.id}/assets?${qs.toString()}`);
      setAssetPage(nextPage);
      setV(old=>old?{...old,assets:result.items,visible_asset_count:result.total}:old);
    }catch(e:any){message.error(errorText(e));}
    finally{setAssetLoading(false);}
  };
  const action=async(fn:()=>Promise<any>,successMsg='操作成功')=>{try{await fn();message.success(successMsg);await load(activeVidRef.current);}catch(e:any){message.error(errorText(e));}};
  if(!ds)return loadError?<Alert type="error" showIcon message="数据集加载失败" description={loadError} action={<Button onClick={()=>load(activeVidRef.current)}>重试加载</Button>}/>:<Spin/>;
  return <><Link className="back-link" to="/">← 返回数据集广场</Link><PageTitle title={ds.name} subtitle={ds.description||'数据集详情'} extra={<Space>{ds.can_manage&&<DatasetDescriptionEditor dataset={ds} refresh={()=>load(activeVidRef.current)}/>}<Button icon={<StarOutlined/>} onClick={()=>user?action(()=>post(`/datasets/${id}/favorite`),'收藏状态已更新'):login()}>收藏</Button>{ds.can_manage&&<Button type="primary" onClick={()=>setNewVersion(true)}>新建版本</Button>}</Space>}/>
    <div className="detail-meta"><Tag>{labels[ds.modality]}</Tag><Tag>{labels[ds.visibility]}</Tag><Status value={ds.access_mode}/><span>{ds.space_name}</span>{ds.tags?.map((x:string)=><Tag key={x}>{x}</Tag>)}</div>
    {loadError&&<Alert style={{marginTop:16}} type="error" showIcon message="版本加载失败，不能据此判断版本是否存在" description={loadError} action={<Button onClick={()=>load(activeVidRef.current)}>重试加载</Button>}/>}
    {!v?<Card>{detailLoading?<Spin/>:!loadError&&<><Empty description="当前没有可访问的版本。"/>{ds.can_manage&&<Button onClick={()=>setNewVersion(true)}>创建版本</Button>}</>}</Card>:<><div className="version-bar"><Space><strong>数据版本</strong>{v.can_manage&&<ReviewTemplateEditor version={v} onSaved={()=>load(activeVidRef.current)}/>}{v.can_manage&&<Link to={`/data-governance/${v.id}`}><Button size="small">去重与划分</Button></Link>}{v.can_manage&&<Link to={`/evaluations/${v.id}`}><Button size="small">独立测评</Button></Link>}{v.can_manage&&['draft','rejected'].includes(v.status)&&<Link to={`/imports?version=${v.id}`}><Button size="small">批量导入</Button></Link>}{v.can_download&&<Link to={`/image-reviews?version=${v.id}`}><Button size="small">图像识别与复核</Button></Link>}<Link to={`/agent?version=${v.id}`}><Button size="small">交给数据助手</Button></Link>{v.can_download&&<Link to={`/retrieval?version=${v.id}`}><Button size="small">相似图片检索</Button></Link>}<Select value={vid} style={{width:260}} onChange={next=>void load(next)} options={ds.versions.map((x:Row)=>({value:x.id,label:`v${x.number} · ${labels[x.status]}`}))}/><Status value={v.status}/></Space><Space>{v.can_manage&&['draft','rejected'].includes(v.status)&&<><Link to={`/upload?version=${v.id}`}><Button icon={<CloudUploadOutlined/>}>上传文件</Button></Link><Button type="primary" onClick={()=>action(()=>post(`/versions/${v.id}/submit`),'已提交发布审核')}>提交发布审核</Button></>}{v.status==='published'&&!v.can_manage&&<><Button onClick={()=>user?action(()=>post(`/versions/${v.id}/accept-license`),'已确认使用许可'):login()}>确认使用许可</Button>{ds.access_mode==='application'&&!v.can_download&&<Button type="primary" onClick={()=>user?setApply(true):login()}>申请获取</Button>}</>}</Space></div>
    <p><Tag>{v.status==='published'?'发布等级：':'目标等级：'}{tierOptions.find(t=>t.value===v.quality_tier)?.label||'原始数据'}</Tag>{v.can_download&&<Link to={`/deliveries/${v.id}`}>属性筛选、生成子集与正式训练交付 →</Link>}</p>
    <div className="two-column detail-columns"><Card title="数据说明"><Descriptions column={1} size="small" items={[{key:'source',label:'数据来源',children:v.source},{key:'license',label:'使用许可',children:v.license},{key:'count',label:'文件规模',children:`${v.asset_count} 个文件 · ${bytes(v.total_bytes)}`},{key:'change',label:'版本说明',children:v.changelog||'初始数据版本'},{key:'created',label:'创建时间',children:date(v.created_at)},{key:'split',label:'数据划分',children:v.card?.split||'未填写'},{key:'task',label:'适用任务',children:v.card?.task||'未填写'},{key:'schema',label:'标注 / 字段说明',children:v.card?.schema||'未填写'}]}/>{v.parent_version_id&&<Alert style={{marginTop:16}} type="info" message="此版本为派生版本，原始数据保留不变。"/>}</Card><Card title="访问与质量"><Alert style={{marginBottom:12}} type="info" message={v.quality_assessment_scope?.statement||'验收范围以版本质量报告为准。'}/><p>{ds.access_mode==='open'?'登录并确认许可后，可获取已发布数据。':'说明用途并提交申请，由数据负责人审核后授予访问权限。'}</p><div className="access-state"><CheckCircleOutlined/>{v.can_download?'你已具备此版本的访问权限':'按版本授权，访问全程留痕'}</div>{v.quality?<><Descriptions column={1} size="small" items={[{key:'method',label:'检查方式',children:v.quality.method},{key:'coverage',label:'检查覆盖',children:`${v.quality.checked}/${v.quality.total}`},{key:'failed',label:'不通过文件',children:v.quality.failed},{key:'dup',label:'重复文件',children:v.quality.duplicate_files},...(v.quality.image_profile?[{key:'res',label:'图片分辨率（中位）',children:`${v.quality.image_profile.width_median} × ${v.quality.image_profile.height_median} px`}]:[])]}/>{v.quality.image_profile?.warnings&&Object.values(v.quality.image_profile.warnings).some((c:any)=>Number(c)>0)&&<Space wrap size={4} style={{marginBottom:10}}>{Object.entries(v.quality.image_profile.warnings).filter(([,c])=>Number(c)>0).map(([k,c])=><Tag key={k} color={FLAG_META[k]?.color||'gold'}>{FLAG_META[k]?.label||k} {String(c)}</Tag>)}</Space>}</>:<p className="muted">尚无可展示的完整质量报告。</p>}{(v.can_download||v.can_manage)&&<Space wrap><Button onClick={()=>action(()=>post('/jobs',{version_id:v.id,kind:'quality',idempotency_key:key()}),'质量检查任务已创建，正在后台执行')}>运行质量检查</Button>{v.quality&&<Button type="primary" ghost onClick={()=>setQualityOpen(true)}>查看详细质量报告</Button>}{v.can_download&&<Button onClick={()=>action(()=>post('/jobs',{version_id:v.id,kind:'package',idempotency_key:key()}),'打包任务已创建，完成后可在此直接下载 ZIP 包')}>打包数据</Button>}{v.can_manage&&<Button onClick={()=>setConvert(true)}>转换格式</Button>}</Space>}
      {versionJobs.length>0&&<div style={{marginTop:14,paddingTop:12,borderTop:'1px solid #f0f0f0'}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
          <strong style={{fontSize:13}}>本版本最近任务</strong>
          <Link to="/jobs" style={{fontSize:12}}>全部任务 →</Link>
        </div>
        <Space direction="vertical" size={6} style={{width:'100%'}}>
          {versionJobs.map(j=><div key={j.id} style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap',fontSize:13}}>
            <Space size={6}>
              <span>{labels[j.kind]||j.kind}{j.result?.target_format?` (${String(j.result.target_format).toUpperCase()})`:''}</span>
              <Status value={j.status}/>
              {['queued','running'].includes(j.status)&&<span className="muted">{j.progress??0}%</span>}
              {j.status==='failed'&&j.error&&<span style={{color:'#cf1322',fontSize:12}}>{j.error.slice(0,40)}</span>}
            </Space>
            <Space size={6}>
              {j.kind==='package'&&j.status==='completed'&&<a href={`/api/v1/jobs/${j.id}/download`}><Button size="small" type="primary" icon={<DownloadOutlined/>}>下载 ZIP 包</Button></a>}
              {['convert','curate'].includes(j.kind)&&j.status==='completed'&&j.result?.version_id&&<Button size="small" type="link" onClick={()=>void load(j.result.version_id)}>切换到派生版本 →</Button>}
              {j.kind==='quality'&&j.status==='completed'&&<Button size="small" type="link" onClick={()=>setQualityOpen(true)}>查看报告</Button>}
            </Space>
          </div>)}
        </Space>
      </div>}
    </Card></div>
    <Card title="文件与样例" extra={<Space wrap>
      <Input.Search allowClear placeholder="按文件名搜索…" style={{width:200}} value={assetQ} onChange={e=>{const val=e.target.value;setAssetQ(val);if(!val)void loadAssets(1,'',assetStatus);}} onSearch={val=>void loadAssets(1,val,assetStatus)}/>
      <Select allowClear placeholder="检查状态" style={{width:120}} value={assetStatus||undefined} options={['clean','quarantine','rejected'].map(x=>({value:x,label:labels[x]}))} onChange={val=>{const next=val||'';setAssetStatus(next);void loadAssets(1,assetQ,next);}}/>
    </Space>}><Table rowKey="id" loading={assetLoading} dataSource={v.assets} pagination={{pageSize:50,current:assetPage,total:v.visible_asset_count??v.assets.length,showSizeChanger:false,
      onChange:next=>void loadAssets(next,assetQ,assetStatus)}} columns={[{title:'文件名',dataIndex:'filename',render:(x:string)=><span><FileTextOutlined style={{marginRight:8,color:'#7f9b8c'}}/>{x}</span>},{title:'大小',dataIndex:'size',render:bytes},{title:'检查状态',dataIndex:'status',render:x=><Status value={x}/>},{title:'操作',render:(_:any,a:Row)=><Space><Button type="link" disabled={a.status!=='clean'} onClick={async()=>{try{setPreview(await api(`/assets/${a.id}/preview`));}catch(e:any){message.error(errorText(e));}}}>预览</Button>{v.can_download&&a.status==='clean'&&<a href={`/api/v1/assets/${a.id}/download`}>下载</a>}{v.can_manage&&['draft','rejected'].includes(v.status)&&<Popconfirm title="确定删除此文件？" description="将从草稿版本移除并释放空间配额。" okText="确认删除" cancelText="取消" onConfirm={()=>action(()=>remove(`/assets/${a.id}`),'文件已删除')}><Button type="link" size="small" danger>删除</Button></Popconfirm>}</Space>}]} locale={{emptyText:'当前无可访问文件；申请通过并确认许可后可以查看。'}}/></Card>
    {v.manifest_hash&&<p className="manifest">版本清单 SHA-256 <code>{v.manifest_hash}</code></p>}</>}
    <Button type="link" onClick={()=>user?setReport(true):login()}>举报数据问题</Button>
    <Modal title="申请使用数据集" open={apply} onCancel={()=>setApply(false)} footer={null}><Form layout="vertical" initialValues={{duration_days:30}} onFinish={async(values)=>{try{await post('/applications',{...values,version_id:vid,idempotency_key:key()});message.success('申请已提交');setApply(false);}catch(e:any){message.error(errorText(e));}}}><Form.Item name="purpose" label="使用目的与范围" rules={[{required:true,min:5}]}><Input.TextArea rows={4}/></Form.Item><Form.Item name="project_id" label="代表项目申请（留空为个人）"><Select allowClear options={projects.map(p=>({label:p.name,value:p.id}))}/></Form.Item><Form.Item name="duration_days" label="使用期限（天）"><InputNumber min={1} max={365}/></Form.Item><Button htmlType="submit" type="primary">提交申请</Button></Form></Modal>
    <Modal title="创建数据集版本" open={newVersion} onCancel={()=>setNewVersion(false)} footer={null} destroyOnClose><VersionForm onSubmit={async(values)=>{const created=await post(`/datasets/${id}/versions`,values);setNewVersion(false);await load(created.id);}}/></Modal>
    <Modal title="文件预览" open={!!preview} onCancel={()=>setPreview(undefined)} footer={null} width={760}>{preview?.kind==='image'?<img style={{maxWidth:'100%'}} src={preview.content}/>:<pre className="preview-text">{preview?.content}</pre>}{preview?.truncated&&<p className="muted">仅显示前 30 行样例。</p>}</Modal>
    <Modal title="创建派生版本" open={convert} onCancel={()=>setConvert(false)} footer={null}><Form layout="vertical" onFinish={async(values)=>{await action(()=>post('/jobs',{version_id:vid,kind:'convert',...values,idempotency_key:key()}),'格式转换任务已创建，完成后将生成新派生版本');setConvert(false);}}><Alert message="原始文件完整保留。首期支持 CSV/JSON 与 PNG/JPEG/WebP 互转，每文件最多 64MB。" type="info"/><Form.Item name="target_format" label="目标格式" rules={[{required:true}]} style={{marginTop:16}}><Select options={['csv','json','png','jpg','webp'].map(x=>({value:x,label:x.toUpperCase()}))}/></Form.Item><Button type="primary" htmlType="submit">确认并创建任务</Button></Form></Modal>
    <Modal title="举报数据问题" open={report} onCancel={()=>setReport(false)} footer={null}><Form onFinish={async(values)=>{await action(()=>post(`/datasets/${id}/reports`,values),'举报已提交');setReport(false);}}><Form.Item name="reason" rules={[{required:true,min:5}]}><Input.TextArea placeholder="请说明版权、内容或质量问题" rows={4}/></Form.Item><Button htmlType="submit" type="primary">提交举报</Button></Form></Modal>
    {v&&<QualityReportModal versionId={v.id} open={qualityOpen} onClose={()=>setQualityOpen(false)} onPreview={async(assetId)=>{try{setPreview(await api(`/assets/${assetId}/preview`));}catch(e:any){message.error(errorText(e));}}}/>}
  </>;
}

function VersionForm({onSubmit}:{onSubmit:(values:Row)=>Promise<void>}){
  // 【功能：版本卡】采集来源、许可、用途、字段结构和版本说明。
  const {message}=App.useApp();
  const [form]=Form.useForm();
  const preset=Form.useWatch('license_preset',form) || LICENSE_PRESETS[0].value;
  const activePreset=LICENSE_PRESETS.find(item=>item.value===preset);
  return <Form form={form} layout="vertical" initialValues={{quality_tier:'raw',license_preset:LICENSE_PRESETS[0].value}} onFinish={async(v)=>{try{const {task,split,schema,license_preset,custom_license,...rest}=v;const license=license_preset==='__custom__'?(custom_license||'').trim():license_preset;await onSubmit({...rest,license,card:{task,split,schema}});}catch(e:any){message.error(errorText(e));}}}><Form.Item name="quality_tier" label="交付等级"><Select options={tierOptions}/></Form.Item><Form.Item name="license_preset" label="使用许可 / 授权条款" extra={activePreset?.desc} rules={[{required:true,message:'请选择使用许可'}]}><Select options={LICENSE_PRESETS.map(({value,label})=>({value,label}))}/></Form.Item>{preset==='__custom__'&&<Form.Item name="custom_license" label="自定义许可 / 授权条款" rules={[{required:true,whitespace:true,message:'请填写自定义许可或授权条款'}]}><Input maxLength={150} placeholder="例如：仅限 XX 项目组内部评测，禁止二次分发"/></Form.Item>}<Form.Item name="source" label="数据来源" rules={[{required:true}]}><Input.TextArea rows={2}/></Form.Item><Form.Item name="task" label="适用任务"><Input placeholder="分类、检测、问答、指令微调…"/></Form.Item><Form.Item name="split" label="训练 / 验证 / 测试划分"><Input/></Form.Item><Form.Item name="schema" label="字段与标注说明"><Input.TextArea/></Form.Item><Form.Item name="changelog" label="版本说明"><Input.TextArea/></Form.Item><Button htmlType="submit" type="primary">创建版本</Button></Form>;
}

async function readEntryFiles(entry: any, prefix = ''): Promise<File[]> {
  if (!entry) return [];
  if (entry.isFile) {
    return new Promise(resolve => {
      entry.file((file: File) => {
        const rel = prefix ? `${prefix}/${file.name}` : file.name;
        if (!file.webkitRelativePath) {
          try { Object.defineProperty(file, 'webkitRelativePath', { value: rel, configurable: true }); } catch {}
        }
        resolve([file]);
      }, () => resolve([]));
    });
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    const entries: any[] = [];
    await new Promise<void>(resolve => {
      const readBatch = () => reader.readEntries((batch: any[]) => {
        if (!batch.length) resolve();
        else { entries.push(...batch); readBatch(); }
      }, () => resolve());
      readBatch();
    });
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const nested = await Promise.all(entries.map(child => readEntryFiles(child, nextPrefix)));
    return nested.flat();
  }
  return [];
}

async function extractDroppedFiles(dt: DataTransfer): Promise<File[]> {
  const items = Array.from(dt.items || []);
  const entries = items.map(item => (item as any).webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length) {
    const nested = await Promise.all(entries.map(entry => readEntryFiles(entry)));
    return nested.flat();
  }
  return Array.from(dt.files || []);
}

export function UploadPage(){
  // 【功能：上传】浏览器计算 SHA-256，按后端 part_size 分片，支持 localStorage 记录会话后续传。
  const {spaces,user,config}=useContext(Session),{message}=App.useApp(),navigate=useNavigate(),[params]=useSearchParams();
  const [version,setVersion]=useState(params.get('version')||''),[dataset,setDataset]=useState(''),[step,setStep]=useState(params.get('version')?2:0),[files,setFiles]=useState<File[]>([]),[preview,setPreview]=useState(false),[busy,setBusy]=useState(false),[progress,setProgress]=useState(0),[current,setCurrent]=useState(''),[outcomes,setOutcomes]=useState<Row[]>([]),[dragging,setDragging]=useState(false),[selectionLabel,setSelectionLabel]=useState('');
  const controller=useRef<AbortController|null>(null),fileInputRef=useRef<HTMLInputElement|null>(null),folderInputRef=useRef<HTMLInputElement|null>(null),completedFilesRef=useRef<Set<string>>(new Set());
  useEffect(()=>()=>controller.current?.abort(),[]);
  const [modality,setModality]=useState(''),[modalityError,setModalityError]=useState('');
  useEffect(()=>{if(!version)return;let active=true;setModality('');setModalityError('');
    api(`/versions/${version}`).then(v=>{if(active)setModality(v.dataset.modality);})
      .catch(e=>{if(active)setModalityError('读取数据类型失败，请刷新重试：'+e.message);});
    return()=>{active=false;};},[version]);
  const uploadConfig={...config,dataset_modality:modality};
  const allowedFormats=config.modality_formats?.[modality]||config.supported_formats;
  const validFiles=modality?files.filter(file=>!fileProblem(file,uploadConfig)):[];
  const invalidCount=files.length-validFiles.length;
  const totalBytes=files.reduce((sum,f)=>sum+f.size,0);
  const uploadLimit=config.max_upload_bytes??config.max_file_bytes;
  const supportsFolder=typeof document!=='undefined' && 'webkitdirectory' in document.createElement('input');
  const applySelection=(picked:File[],sourceTag:string,append=false)=>{
    const filtered=picked.filter(f=>!f.name.startsWith('.') && !(f.webkitRelativePath||'').split('/').some(seg=>seg.startsWith('.')));
    const nextList=append?[...files,...filtered]:filtered;
    const dedup=new Map<string,File>();
    for(const f of nextList){
      const uidKey=`${f.webkitRelativePath||f.name}:${f.size}:${f.lastModified}`;
      if(!dedup.has(uidKey))dedup.set(uidKey,f);
    }
    const merged=Array.from(dedup.values());
    if(!append){completedFilesRef.current.clear();setOutcomes([]);setProgress(0);setCurrent('');}
    setFiles(merged);
    if(merged.length){
      const roots=new Set(merged.map(f=>(f.webkitRelativePath||'').split('/')[0]).filter(Boolean));
      setSelectionLabel(roots.size===1?`文件夹「${Array.from(roots)[0]}」`:sourceTag);
    }else{
      setSelectionLabel('');
    }
  };
  const onDrop=async(e:React.DragEvent)=>{
    e.preventDefault();setDragging(false);
    if(busy||!modality)return;
    const dropped=await extractDroppedFiles(e.dataTransfer);
    if(dropped.length)applySelection(dropped,'拖入的文件/文件夹',files.length>0);
  };
  const fileKey=(f:File)=>`${f.webkitRelativePath||f.name}:${f.size}:${f.lastModified}`;
  const uploadFiles=async()=>{
    if(!user||busy||!validFiles.length)return;
    const run=new AbortController();controller.current=run;
    const prevDone=completedFilesRef.current;
    const alreadyDoneCount=validFiles.filter(f=>prevDone.has(fileKey(f))).length;
    setBusy(true);
    if(alreadyDoneCount>0){setProgress(prev=>Math.max(prev,Math.round(alreadyDoneCount/validFiles.length*100)));}
    let results:Row[]=outcomes.filter(r=>r.fileKey && validFiles.some(f=>fileKey(f)===r.fileKey));
    const existingKeys=new Set(results.map(r=>r.fileKey));
    try{for(let i=0;i<validFiles.length;i++){
      const file=validFiles[i];
      const fKey=fileKey(file);
      if(prevDone.has(fKey)){
        if(!existingKeys.has(fKey)){
          results=[...results,{id:i,fileKey:fKey,name:file.webkitRelativePath||file.name,status:'已完成（本次跳过）'}];
          existingKeys.add(fKey);setOutcomes(results);
        }
        setProgress(prev=>Math.max(prev,Math.round((i+1)/validFiles.length*100)));
        continue;
      }
      const result=await uploadFile(file,{userId:user.id,versionId:version,previewAllowed:preview,config:uploadConfig,
        signal:run.signal,onStatus:text=>setCurrent(alreadyDoneCount>0?`已跳过 ${alreadyDoneCount} 个已完成 · ${text}`:text),
        onProgress:ratio=>setProgress(prev=>Math.max(prev,Math.round((i+ratio)/validFiles.length*100)))});
      prevDone.add(fKey);
      results=[...results,{id:i,fileKey:fKey,name:file.webkitRelativePath||file.name,status:result.reused?'已上传，本次跳过':'已接收，等待检查'}];setOutcomes(results);
    }message.success('文件已上传。请到数据集详情确认检查结果后提交发布审核。');}
    catch(e:any){
      if(run.signal.aborted){message.info('上传已暂停，已完成文件和分片会保留。');setCurrent('已暂停（已完成文件与分片已保留），点击「继续上传」将直接从断点接续。');}
      else{message.error(errorText(e));setCurrent('上传中断。点击「继续上传」会跳过已完成文件并从断点续传。');}
    }
    finally{setBusy(false);controller.current=null;}
  };
  return <><PageTitle title="上传数据集" subtitle="把数据整理成可发现、可追溯、可协作的数据资产。"/><div className="upload-steps">{['定义数据集','填写版本说明','上传与检查'].map((x,i)=><div key={x} className={step===i?'current':step>i?'done':''}><span>{step>i?'✓':i+1}</span>{x}</div>)}</div><Card className="upload-form">
    {step===0&&<Form layout="vertical" initialValues={{visibility:config.deployment==='public'?'public':'organization',access_mode:'application',modality:'text'}} onFinish={async(values)=>{try{const ds=await post('/datasets',values);setDataset(ds.id);setStep(1);}catch(e:any){message.error(errorText(e));}}}><Form.Item name="space_id" label="归属空间" rules={[{required:true}]}><Select options={spaces.filter(x=>['admin','contributor'].includes(x.my_role)).map(x=>({value:x.id,label:x.name}))}/></Form.Item><Form.Item name="name" label="数据集名称" rules={[{required:true}]}><Input placeholder="清晰的名称，让数据更容易被发现" maxLength={200}/></Form.Item><Form.Item name="description" label="数据集介绍"><Input.TextArea rows={4}/></Form.Item><div className="form-columns"><Form.Item name="modality" label="数据类型"><Select options={['text','image','audio','video','tabular','multimodal'].map(x=>({value:x,label:labels[x]}))}/></Form.Item><Form.Item name="category" label="应用领域"><Input placeholder="例如：医疗影像、智能客服"/></Form.Item></div><Form.Item name="tags" label="标签"><Select mode="tags" placeholder="输入标签后回车"/></Form.Item><div className="form-columns"><Form.Item name="visibility" label="可发现范围"><Select options={(config.deployment==='public'?['public','organization','private']:['organization','private']).map(x=>({value:x,label:labels[x]}))}/></Form.Item><Form.Item name="access_mode" label="获取方式"><Select options={['application','open'].map(x=>({value:x,label:labels[x]}))}/></Form.Item></div><Button type="primary" htmlType="submit">下一步：版本说明 <ArrowRightOutlined/></Button></Form>}
    {step===1&&<VersionForm onSubmit={async(values)=>{const v=await post(`/datasets/${dataset}/versions`,values);setVersion(v.id);setStep(2);}}/>}
    {step===2&&modalityError&&<Alert type="error" message={modalityError}/>}
    {step===2&&['image','multimodal'].includes(modality)&&<Alert style={{marginBottom:18}} showIcon type="info" message="几十个文件直接点下方「选择文件夹」；数百至上万张图片请用「大批量续传」"
      description="大批量续传采用独立批次清单（防漏传校验）+ 后台线程校验 + IndexedDB 整目录断点续传，适合大规模图库入库。"
      action={<Link to={`/imports/local?version=${version}`}><Button size="small" type="primary" ghost icon={<FolderOpenOutlined/>}>进入大批量续传</Button></Link>}/>}
    {step===2&&<>
      <div className={`upload-drop${dragging?' dragging':''}`}
        onDragOver={e=>{e.preventDefault();if(!busy&&modality)setDragging(true);}}
        onDragLeave={()=>setDragging(false)}
        onDrop={onDrop}>
        <CloudUploadOutlined/>
        <h2>{dragging?'松开鼠标即可添加文件或文件夹':'拖拽文件 / 文件夹到此处，或点击下方按钮选择'}</h2>
        <p>支持多文件、整文件夹递归上传、分片续传及 SHA-256 完整性检查（当前单文件上限 {bytes(uploadLimit)}，每片 {bytes(config.part_size_bytes)}）。</p>
        <input ref={fileInputRef} aria-label="选择数据文件" type="file" multiple hidden style={{display:'none'}} accept={allowedFormats?.map((x:string)=>'.'+x).join(',')} disabled={busy||!modality}
          onChange={e=>{applySelection(Array.from(e.target.files||[]),'已选文件',false);e.target.value='';}}/>
        <input ref={node=>{folderInputRef.current=node;if(node){node.setAttribute('webkitdirectory','');node.setAttribute('directory','');}}} aria-label="选择数据文件夹" type="file" multiple hidden style={{display:'none'}} disabled={busy||!modality||!supportsFolder}
          onChange={e=>{applySelection(Array.from(e.target.files||[]),'已选文件夹',false);e.target.value='';}}/>
        <Space wrap size={12} className="upload-drop-actions">
          <Button type="primary" size="large" icon={<FileAddOutlined/>} disabled={busy||!modality} onClick={()=>fileInputRef.current?.click()}>选择文件</Button>
          {supportsFolder&&<Button size="large" icon={<FolderOpenOutlined/>} disabled={busy||!modality} onClick={()=>folderInputRef.current?.click()}>选择文件夹</Button>}
        </Space>
        <small>数据类型：{labels[modality]||'读取中'}；允许格式：{allowedFormats?.join(' / ')}</small>
      </div>
      {files.length>0&&<div className="upload-summary-bar">
        <span><strong>{selectionLabel||'已选文件'}</strong> · 共 {files.length} 个文件（{bytes(totalBytes)}），可上传 <strong style={{color:'#2e6250'}}>{validFiles.length}</strong> 个{invalidCount>0?`，将跳过 ${invalidCount} 个不支持或超限文件`:''}</span>
        <Space size={8}>
          <Button size="small" disabled={busy} icon={<PlusOutlined/>} onClick={()=>fileInputRef.current?.click()}>重新选文件</Button>
          {supportsFolder&&<Button size="small" disabled={busy} icon={<FolderOpenOutlined/>} onClick={()=>folderInputRef.current?.click()}>更换文件夹</Button>}
          <Button size="small" danger disabled={busy} icon={<DeleteOutlined/>} onClick={()=>{completedFilesRef.current.clear();setFiles([]);setSelectionLabel('');setOutcomes([]);setProgress(0);setCurrent('');}}>清空</Button>
        </Space>
      </div>}
      <Checkbox checked={preview} disabled={busy} onChange={e=>setPreview(e.target.checked)} style={{margin:'20px 0'}}>我确认这些文件可作为发布后的公开样例展示</Checkbox>
      <Alert type="info" showIcon message="上传文件先进入隔离区，检查通过并完成发布审核后才会对其他用户可见。"/>
      {invalidCount>0&&<Alert style={{marginTop:12}} type="warning" showIcon message={`已选择 ${files.length} 个文件，其中 ${invalidCount} 个不符合要求，会自动跳过；本次将上传 ${validFiles.length} 个合格文件。`}/>}
      {files.length>0&&<Table style={{marginTop:16}} rowKey="id" dataSource={files.map((f,id)=>({id,name:f.webkitRelativePath||f.name,size:f.size,problem:fileProblem(f,uploadConfig)}))} pagination={{pageSize:50,showSizeChanger:false}} columns={[{title:'文件 / 相对路径',dataIndex:'name',ellipsis:true},{title:'大小',dataIndex:'size',width:120,render:bytes},{title:'上传前校验',dataIndex:'problem',width:220,render:value=>value?<Tag color="red">{value}</Tag>:<Tag color="green">可以上传</Tag>},{title:'操作',width:80,render:(_:any,row:Row)=><Button type="link" size="small" danger disabled={busy} onClick={()=>setFiles(prev=>prev.filter((_,idx)=>idx!==row.id))}>移除</Button>}]}/>}
      <Space style={{marginTop:24}}><Button type="primary" loading={busy} disabled={!validFiles.length} onClick={uploadFiles}>{outcomes.length>0&&outcomes.length<validFiles.length?`继续上传（剩余 ${validFiles.length-outcomes.length} 个）`:(progress>0&&outcomes.length<validFiles.length)?`继续上传（${validFiles.length} 个文件）`:`开始上传（${validFiles.length} 个文件）`}</Button>{busy&&<Button onClick={()=>controller.current?.abort()}>暂停上传</Button>}<Button disabled={busy} onClick={async()=>{const v=await api(`/versions/${version}`);navigate(`/datasets/${v.dataset_id}`);}}>查看数据集</Button></Space>
      {(busy||progress>0||!!current)&&<div style={{marginTop:20}}><Progress percent={progress}/><p>{current}</p></div>}
      {outcomes.length>0&&<Table style={{marginTop:16}} rowKey="id" dataSource={outcomes} pagination={{pageSize:50,showSizeChanger:false}} columns={[{title:'文件',dataIndex:'name',ellipsis:true},{title:'接收状态',dataIndex:'status',width:180}]}/>}
    </>}
  </Card></>;
}
