import React, {useState} from 'react'
import type {BatchSnapshot} from '../terminal-batch.ts'
import {decideCommand} from '../command-policy.ts'
import {button, colors} from './ui.ts'

const h = React.createElement
export function BatchPanel(props: {
  services: {id:string; name?:string}[]; connected:boolean; snapshot?:BatchSnapshot
  request(type:string, values:Record<string,unknown>):Promise<{error?:string; confirmationRequired?:boolean}>
  close():void
}): React.ReactElement {
  const [ids, setIds] = useState<string[]>([]), [command, setCommand] = useState('')
  const [confirmed, setConfirmed] = useState(false), [waiting, setWaiting] = useState(false), [error, setError] = useState('')
  const [serverConfirmation, setServerConfirmation] = useState(false)
  const localDecision = decideCommand(command, {policy:'blacklist'})
  const decision = serverConfirmation && localDecision === 'run' ? 'approve' : localDecision
  const busy = waiting || !!props.snapshot?.running
  const selected = ids.filter(id => props.services.some(row => row.id === id))
  const request = async (type:string, values:Record<string,unknown>) => {
    setWaiting(true); setError('')
    try { const result = await props.request(type, values); if (result.error) setError(result.error); if (result.confirmationRequired) setServerConfirmation(true) }
    catch (err) { setError(String(err)) }
    finally { setWaiting(false) }
  }
  return h('section', {'aria-label':'批量执行', className:'remote-chrome', style:{position:'absolute',inset:0,zIndex:15,background:colors.panel,color:colors.text,padding:12,overflow:'auto',boxSizing:'border-box'}},
    h('header', {style:{display:'flex',justifyContent:'space-between',alignItems:'center'}}, h('strong',null,'批量执行'), h('button',{style:button,onClick:props.close},'返回终端')),
    h('p',{style:{fontSize:12,color:colors.muted}},'选择当前对话的已有终端。每个终端在各自当前目录执行，最多 4 个同时运行。'),
    h('fieldset',{disabled:busy,style:{border:`1px solid ${colors.border}`,borderRadius:6,maxHeight:140,overflow:'auto'}},h('legend',null,'目标终端'),
      ...props.services.map(row=>h('label',{key:row.id,style:{display:'block',fontSize:12,padding:3,overflowWrap:'anywhere'}},h('input',{type:'checkbox',checked:ids.includes(row.id),onChange:()=>{setIds(values=>values.includes(row.id)?values.filter(id=>id!==row.id):[...values,row.id]);setConfirmed(false);setServerConfirmation(false)}}),row.name||row.id))),
    h('label',{style:{display:'block',marginTop:12}},'完整命令',h('textarea',{'aria-label':'批量命令',value:command,disabled:busy,maxLength:16000,onChange:(e:React.ChangeEvent<HTMLTextAreaElement>)=>{setCommand(e.target.value);setConfirmed(false);setServerConfirmation(false)},rows:4,style:{width:'100%',boxSizing:'border-box',background:colors.input,color:decision==='run'?colors.text:colors.dangerText,border:`1px solid ${colors.border}`,borderRadius:6,resize:'vertical'}})),
    decision !== 'run' && command.trim() ? h('label',{style:{display:'block',fontSize:12,color:colors.dangerText,margin:'8px 0'}},h('input',{type:'checkbox',disabled:busy||decision==='deny',checked:confirmed,onChange:(e:React.ChangeEvent<HTMLInputElement>)=>setConfirmed(e.target.checked)}),decision==='deny'?'危险命令已拒绝':'我确认在以上选中的终端执行此风险命令') : null,
    h('button',{style:button,disabled:busy||!props.connected||!selected.length||selected.length>32||!command.trim()||decision==='deny'||(decision!=='run'&&!confirmed),onClick:()=>request('batch-start',{serviceIds:selected,command,confirmed})},`执行 (${selected.length})`),
    props.snapshot?.running ? h('button',{style:{...button,marginLeft:8},disabled:waiting||!props.connected,onClick:()=>request('batch-cancel',{batchId:props.snapshot!.id})},'取消未开始的命令') : null,
    error ? h('p',{role:'alert',style:{color:colors.dangerText,overflowWrap:'anywhere'}},error) : null,
    props.snapshot ? h('div',{'aria-live':'polite',style:{fontSize:12,marginTop:12}},h('strong',null,props.snapshot.running?'正在执行（返回终端不会取消）':'最近批次结果'),...props.snapshot.rows.map(row=>h('p',{key:row.serviceId,style:{overflowWrap:'anywhere',color:row.state==='failed'?colors.dangerText:undefined}},`${props.services.find(s=>s.id===row.serviceId)?.name||row.serviceId} · ${{queued:'等待中',running:'执行中',completed:'成功',failed:'失败',cancelled:'已取消'}[row.state]}${row.exitCode!=null?` · 退出码 ${row.exitCode}`:''}${row.error?` · ${row.error}`:''}`))) : null)
}
