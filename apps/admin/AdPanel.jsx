import React,{useEffect,useState,useRef} from 'react';
import {Alert,Button,Card,Input,InputNumber,Space,Switch,Tag} from 'antd';
export default function AdPanel({api,rights}){
 const [data,setData]=useState(null),[draft,setDraft]=useState(null),[reason,setReason]=useState(''),[evidence,setEvidence]=useState(''),[note,setNote]=useState(''),[raw,setRaw]=useState(''),[error,setError]=useState(''),[info,setInfo]=useState(''),[busy,setBusy]=useState(false);
 const intent=useRef(null);const allowed=r=>rights.includes(r);
 const refresh=async(reset=false)=>{const v=await api('ads');setData(v);if(reset||!draft){const {revision,...policy}=v.policy;setDraft(policy);}return v;};
 useEffect(()=>{if(allowed('ad.read'))refresh(true).catch(e=>setError(e.message));},[]);
 const work=fn=>async()=>{if(busy)return;setBusy(true);setError('');setInfo('');try{await fn();}catch(e){setError(e.message);}finally{setBusy(false);}};
 const b=(label,fn,danger=false)=><Button danger={danger} disabled={busy} onClick={work(fn)}>{label}</Button>;
 if(!data)return <Card title="广告管理">{error||'读取实际策略…'}</Card>;
 return <><Card title="广告策略与平台状态">
 <p><Tag color={data.policy.enabled&&data.policyAuthorized?'orange':'default'}>{data.policy.enabled?(data.policyAuthorized?'运营策略已批准且授权有效':'策略已批准 · 当前授权不可核，广告关闭'):'运营策略关闭'}</Tag><Tag>{data.platformConfigured?'已配置适配器（资格另核）':'未配置真实平台资格'}</Tag> 应用 {data.appId} · {data.environment} · 修订 {data.policy.revision}</p>
 <p>没有用户收费。平台不可用、未知资格和未确认策略时保持关闭；正常游戏独立运行。</p>
 {error&&<Alert type="error" message={error}/>}
 {info&&<Alert type="success" message={info}/>}
 {allowed('ad.edit')&&draft&&<>
 <label>拟启用 <Switch checked={draft.enabled} onChange={v=>setDraft({...draft,enabled:v})}/></label>
 <label>广告单元<Input value={draft.unit} onChange={e=>setDraft({...draft,unit:e.target.value})}/></label>
 <label>获准应用/广告授权引用<Input value={draft.authorizationRef} onChange={e=>setDraft({...draft,authorizationRef:e.target.value})}/></label>
 <label>最小间隔（毫秒）<InputNumber value={draft.minIntervalMs} min={60000} max={86400000} onChange={v=>setDraft({...draft,minIntervalMs:v})}/></label>
 <label>理由<Input value={reason} onChange={e=>setReason(e.target.value)}/></label>
 <label>授权证据<Input value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>
 <Space wrap>{b('提交待复核',async()=>{const dto={expectedRev:data.policy.revision,policy:draft,reason,evidence};const key=JSON.stringify(dto);if(intent.current?.key!==key)intent.current={key,id:crypto.randomUUID()};await api('ads/proposals',{...dto,clientRef:intent.current.id});await refresh();setInfo('申请已登记，尚未生效。');})}{b('紧急关闭',async()=>{await api('ads/disable',{reason});await refresh(true);setInfo('现行策略已关闭。重新启用必须复核。');},true)}</Space>
 </>}
 {b('刷新实际状态',()=>refresh(true))}
 </Card>
 <Card title="固定策略审核申请"><label>复核意见<Input value={note} onChange={e=>setNote(e.target.value)}/></label>
 {data.requests.length===0&&<p>暂无申请</p>}
 {data.requests.map(x=><article key={x.id}><b>{x.status} · 预期修订 {x.expected_rev}</b><p>{JSON.stringify(x.policy)}</p><p>发起：{x.actor} · {x.reason}</p><p>依据：{x.evidence}</p>{allowed('ad.review')&&x.status==='pending'&&<Space>{['approve','reject'].map(d=><Button key={d} disabled={busy||!note.trim()} onClick={work(async()=>{await api('ads/proposals/'+x.id+'/decision',{expectedRev:x.expected_rev,decision:d,note});await refresh(true);setInfo('已登记复核决定。');})}>{d==='approve'?'确认通过':'拒绝申请'}</Button>)}</Space>}</article>)}
 </Card><Card title="广告诊断（不计算收入）">{data.diagnostic.length?data.diagnostic.map(x=><p key={String(x.simulation)+x.event}>{x.simulation?'合成验证':'真实适配器诊断'} · {x.event}：{x.n}</p>):<p>暂无广告诊断</p>}</Card>
 <Card title="官方报告收入（独立于点击和展示）">
 {data.incomeState==='unknown'&&<Alert type="info" message="未核验 / 未取得本应用授权报告，不能当作零收入"/>}
 {data.reports.map(r=><article key={r.reference}><strong>{r.kind==='synthetic'?'合成验证，不是真实收入':'已授权官方原件'} · {r.currency} {r.currency==='CNY'?(Number(r.amount_minor)/100).toFixed(2):r.amount_minor+' 最小货币单位'}</strong><p>{r.period_start} 至 {r.period_end} · {r.timezone}</p><p>{r.metric} / {r.reference}</p></article>)}
 {allowed('ad.edit')&&<><label>登记已经获得明确授权并核对的完整原件 JSON<Input.TextArea rows={5} value={raw} onChange={e=>setRaw(e.target.value)} placeholder='应用、环境、原件引用、区间、时区、币种、口径、整数最小货币单位'/></label>{b('登记核对原件',async()=>{await api('ads/income',JSON.parse(raw));await refresh();setInfo('已核对原件登记。');})}</>}
 </Card></>;
}
