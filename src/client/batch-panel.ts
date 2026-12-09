import React, {useState} from 'react'
import type {BatchSnapshot} from '../terminal-batch.ts'
import {compileCommandPolicy, decideCommand} from '../command-policy.ts'
import {button, colors} from './ui.ts'

const h = React.createElement
const POLICY = compileCommandPolicy()
export function BatchPanel(props: {
  services: {id:string; name?:string}[]; connected:boolean; snapshot?:BatchSnapshot
  request(type:string, values:Record<string,unknown>):Promise<{error?:string}>
  close():void
}): React.ReactElement {
  const [ids, setIds] = useState<string[]>([]), [command, setCommand] = useState('')
  const [waiting, setWaiting] = useState(false), [error, setError] = useState('')
  const denied = decideCommand(command, POLICY) === 'deny'
  const busy = waiting || !!props.snapshot?.running
  const selected = ids.filter(id => props.services.some(row => row.id === id))
  const request = async (type:string, values:Record<string,unknown>) => {
    setWaiting(true); setError('')
    try { const result = await props.request(type, values); if (result.error) setError(result.error) }
    catch (err) { setError(String(err)) }
    finally { setWaiting(false) }
  }
  return h('section', {'aria-label':'批量执行','data-workspace-view':'batch','data-batch-panel':true, className:'remote-chrome', style:{height:'100%',display:'flex',flexDirection:'column',color:colors.text,padding:12,overflow:'auto',boxSizing:'border-box'}},
    h('header', {style:{display:'flex',justifyContent:'space-between',alignItems:'center',flexShrink:0}}, h('strong',null,'批量执行'), h('button',{style:button,onClick:props.close},'返回终端')),
    h('p',{style:{fontSize:12,color:colors.muted,flexShrink:0}},'选择当前对话的已有终端。每个终端在各自当前目录执行，最多 4 个同时运行。'),
    h('fieldset',{disabled:busy,style:{border:`1px solid ${colors.border}`,borderRadius:6,margin:0,flex:'1 1 auto',minHeight:140,overflow:'auto'}},h('legend',null,'目标终端'),
      ...props.services.map(row=>h('label',{key:row.id,style:{display:'block',fontSize:12,padding:3,overflowWrap:'anywhere'}},h('input',{type:'checkbox',checked:ids.includes(row.id),onChange:()=>{setIds(values=>values.includes(row.id)?values.filter(id=>id!==row.id):[...values,row.id])}}),row.name||row.id))),
    h('label',{style:{display:'flex',flexDirection:'column',marginTop:12,flex:'1 1 auto',minHeight:100}},'完整命令',h('textarea',{'aria-label':'批量命令',value:command,disabled:busy,maxLength:16000,onChange:(e:React.ChangeEvent<HTMLTextAreaElement>)=>setCommand(e.target.value),style:{flex:1,minHeight:0,width:'100%',boxSizing:'border-box',background:colors.input,color:denied?colors.dangerText:colors.text,border:`1px solid ${colors.border}`,borderRadius:6,resize:'none'}})),
    denied && command.trim() ? h('p',{role:'alert',style:{fontSize:12,color:colors.dangerText,margin:'8px 0',flexShrink:0}},'危险命令已拒绝') : null,
    h('div',{style:{display:'flex',gap:8,marginTop:12,flexShrink:0}},
      h('button',{style:button,disabled:busy||!props.connected||!selected.length||selected.length>32||!command.trim()||denied,onClick:()=>request('batch-start',{serviceIds:selected,command})},`执行 (${selected.length})`),
      props.snapshot?.running ? h('button',{style:button,disabled:waiting||!props.connected,onClick:()=>request('batch-cancel',{batchId:props.snapshot!.id})},'取消未开始的命令') : null),
    error ? h('p',{role:'alert',style:{color:colors.dangerText,overflowWrap:'anywhere',flexShrink:0}},error) : null,
    props.snapshot ? h('div',{'aria-live':'polite',style:{fontSize:12,marginTop:12,flexShrink:0,maxHeight:200,overflow:'auto'}},h('strong',null,props.snapshot.running?'正在执行（返回终端不会取消）':'最近批次结果'),...props.snapshot.rows.map(row=>h('p',{key:row.serviceId,style:{overflowWrap:'anywhere',color:(row.state==='failed'||row.state==='unknown')?colors.dangerText:undefined}},`${props.services.find(s=>s.id===row.serviceId)?.name||row.serviceId} · ${{queued:'等待中',running:'执行中',completed:'成功',failed:'失败',cancelled:'已取消',unknown:'结果未知','not-run':'未执行'}[row.state]}${row.exitCode!=null?` · 退出码 ${row.exitCode}`:''}${row.error?` · ${row.error}`:''}`))) : null)
}
