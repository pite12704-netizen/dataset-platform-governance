import {useEffect,useState} from 'react';
import {Alert,App,Button,Card,Checkbox,Form,Pagination,Select,Space,Tag} from 'antd';
import {Link} from 'react-router-dom';
import {api,put,Row} from './api';
import {AssetImage} from './pages/image-pilot';

export function JointReviewSetup({stats,refresh}:{stats:Row;refresh:()=>Promise<void>}){
  const {message}=App.useApp();const [members,setMembers]=useState<Row[]>([]),[reports,setReports]=useState<Row[]>([]),[busy,setBusy]=useState(false);const [form]=Form.useForm();
  useEffect(()=>{Promise.all([api(`/spaces/${stats.space_id}/members`),api(`/joint-review/versions/${stats.version_id}/reports`)]).then(([m,r])=>{setMembers(m);setReports(r.items);form.setFieldsValue(stats.assignment||{annotators:[],reviewers:[]});}).catch(e=>message.error(e.message));},[stats.version_id,stats.space_id,form,message]);
  const options=(review=false)=>members.filter(m=>m.active&&m.user_id!==stats.owner_id&&(!review||['admin','reviewer'].includes(m.role))).map(m=>({value:m.user_id,label:m.username||m.name||m.email}));
  return <Card title="标注与审核分工 / 去重联审" style={{marginBottom:16}}>
    <Alert type="info" showIcon message="标注账号与审核账号必须不同。标注人只提交，审核人确认或退回标注；发布另由管理员审批。原有记录不自动变更操作者。" description="先后台生成去重候选报告，再关联；无需先逐对审批。启用后固定图片范围，更新分工会释放当前领取，请成员先保存。未配置的旧版本仍兼容原流程。"/>
    <Form form={form} layout="vertical" onFinish={async v=>{setBusy(true);try{await put(`/joint-review/versions/${stats.version_id}`,{...v,report_id:v.report_id||null});await refresh();message.success('岗位与联合作业已配置，请分别登录不同账号');}catch(e:any){message.error(e.message);}finally{setBusy(false);}}}>
      <Form.Item name="annotators" label="标注账号" rules={[{required:true}]}><Select mode="multiple" options={options()}/></Form.Item>
      <Form.Item name="reviewers" label="审核账号（须具备组织审核权限）" rules={[{required:true}]}><Select mode="multiple" options={options(true)}/></Form.Item>
      <Form.Item name="report_id" label="关联本版去重候选（留空只启用岗位分离）"><Select allowClear options={reports.map(r=>({value:r.id,label:`${r.id.slice(0,8)} · ${r.images}张 · ${r.pairs}对 · ${r.status==='approved'?'已审核':'待联审'}`}))}/></Form.Item>
      <Space><Button htmlType="submit" type="primary" loading={busy}>保存分工与作业范围</Button><Link to={`/data-governance/${stats.version_id}`}>生成 / 查看重复候选</Link></Space>
    </Form>
  </Card>;
}

export function DuplicateAnnotationPanel({image,editable,onChange}:{image:Row;editable:boolean;onChange:(v:Row)=>void}){
  const [info,setInfo]=useState<Row>(),[choices,setChoices]=useState<Record<string,boolean>>({}),[excluded,setExcluded]=useState(!!image.snapshot?.dedup_excluded),[page,setPage]=useState(1),[error,setError]=useState('');
  const publish=(data:Row,c:Record<string,boolean>,e:boolean,edited=false)=>{const owned=data.pairs.filter((p:Row)=>p.owned);onChange({edited,duplicate_decisions:owned.filter((p:Row)=>c[p.id]!==undefined).map((p:Row)=>({pair_id:p.id,duplicate:c[p.id]})),exclude_duplicate:e,
    ready:!data.requires_resubmit&&owned.every((p:Row)=>editable?c[p.id]!==undefined:p.confirmed||p.proposed!==null)});};
  useEffect(()=>{onChange({ready:false});api(`/joint-review/images/${image.id}/similar`).then(data=>{const c=Object.fromEntries(data.pairs.filter((p:Row)=>p.owned).flatMap((p:Row)=>{const value=p.confirmed?p.approved:p.kind==='exact'?true:p.proposed;return value===null||value===undefined?[]:[[p.id,value]];}));setInfo(data);setChoices(c);publish(data,c,excluded);}).catch(e=>setError(e.message));},[image.id]);
  if(error)return <Alert type="error" showIcon message={'相似候选加载失败：'+error}/>;
  if(!info)return <div className="muted" style={{fontSize:12,padding:'4px 0'}}>正在检查相似参考图…</div>;
  if(!info.report_id)return null;
  if(!info.pairs.length&&!info.requires_resubmit)return null;
  return <Card size="small" className="dup-compare-card" title={<Space size={6}><span>同屏重复对比</span><Tag color="orange">{info.pairs.length} 张参考图</Tag></Space>}>
    {info.requires_resubmit&&<Alert style={{marginBottom:10}} type="warning" showIcon message="旧提交尚无联合去重初判，请退回标注补充；原标注保留。"/>}
    <div className="dup-ref-grid">{info.pairs.slice((page-1)*4,page*4).map((p:Row)=><div className="dup-ref-card" key={p.id}>
      <AssetImage id={p.reference_asset_id} alt="可能重复的参考原图" path={`/joint-review/images/${image.id}/reference/${p.reference_asset_id}/preview`}/>
      <div className="dup-ref-meta">
        <Tag color={p.kind==='exact'?'red':'gold'}>{p.kind==='exact'?'SHA256 完全相同':`近重复 · 距离 ${p.distance}`}</Tag>
        {p.owned?<Select size="small" style={{width:'100%'}} disabled={!editable||p.kind==='exact'||p.confirmed} placeholder="请选择重复或不同" value={choices[p.id]===undefined?undefined:choices[p.id]?'duplicate':'different'} options={[{value:'duplicate',label:'建议重复'},{value:'different',label:'相似但不同，保留'}]} onChange={v=>{const c={...choices,[p.id]:v==='duplicate'};setChoices(c);const e=excluded&&Object.values(c).some(Boolean);setExcluded(e);publish(info,c,e,true);}}/>:<Tag>随对应图判定</Tag>}
        {!editable&&p.owned&&<span className="muted" style={{fontSize:12}}>标注初判：{p.proposed===true?'重复':p.proposed===false?'不同':p.confirmed?'沿用已确认报告':'未提交'}</span>}
      </div>
    </div>)}</div>
    {info.pairs.length>4&&<Pagination style={{marginTop:8}} size="small" pageSize={4} current={page} total={info.pairs.length} onChange={setPage} showSizeChanger={false}/>}
    <div style={{marginTop:10}}>
      <Checkbox disabled={!editable||!excluded&&!Object.values(choices).some(Boolean)} checked={excluded} onChange={e=>{setExcluded(e.target.checked);publish(info,choices,e.target.checked,true);}}>本图作为重复排除（不画框，最终交付仅保留 1 张代表图）</Checkbox>
    </div>
    {excluded&&<Alert style={{marginTop:8}} type="warning" showIcon message="已标记为重复排除，终审确认后不会进入正式训练交付（原图仍保留留痕）。"/>}
  </Card>;
}
