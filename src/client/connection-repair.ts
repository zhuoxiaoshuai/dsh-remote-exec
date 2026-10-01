import React, {useEffect, useState} from 'react'
import type {RosterService} from '../protocol.ts'
import type {DockerContainer} from '../docker-adapter.ts'
import type {ClientReply} from './client-requests.ts'
import {ContainerList} from './container-list.ts'
import {pickerStyles as css} from './picker-styles.ts'
import {inputStyle, useDialogFocus} from './ui.ts'
const h = React.createElement

export function ConnectionRepair(p: {row: RosterService; connected: boolean; close(): void; request(type: string, values?: Record<string,unknown>): Promise<ClientReply>}) {
  const [rememberPassword,setRememberPassword] = useState(false)
  const [password,setPassword] = useState('')
  const [dockerRows,setDockerRows] = useState<DockerContainer[]>([]), [dockerId,setDockerId] = useState('')
  const [busy,setBusy] = useState(false), [loading,setLoading] = useState(false), [error,setError] = useState(''), [retry,setRetry] = useState(0)
  const focus = useDialogFocus(p.close,busy)
  const pickingContainer = p.row.recovery === 'container' && p.row.type === 'docker'
  useEffect(() => {
    if (!p.connected || !pickingContainer) return
    let cancelled = false
    setLoading(true)
    void p.request('docker-containers', { serviceId: p.row.id }).then(reply => {
      if (cancelled) return
      setLoading(false); setError(reply.error || '')
      const rows = reply.containers || []
      setDockerRows(rows)
      if (rows.length === 1) setDockerId(rows[0].id)
    })
    return () => { cancelled = true }
  },[p.row.id,p.connected,retry])
  const submit = async () => {
    if (busy || !p.connected || (pickingContainer ? !dockerId : !password)) return
    setBusy(true); setError('')
    const docker = dockerRows.find(row => row.id === dockerId)
    const reply = await p.request('reconnect',{serviceId:p.row.id,...(pickingContainer ? {containerId:dockerId,containerName:docker?.name} : {password,rememberPassword})})
    setPassword(''); setBusy(false)
    if (reply.error) setError(reply.error); else p.close()
  }
  return h('div',{style:css.overlay},h('div',{...focus,role:'dialog','aria-modal':false,'aria-label':'恢复连接',className:'remote-chrome',style:css.panel},
    h('header',{style:css.header},h('strong',{},'恢复连接'),h('div',{},p.row.name)),
    h('div',{style:css.body},pickingContainer ? h(React.Fragment,{},
      h('small',{}, p.row.engine ? '本机 Docker' : `${p.row.user}@${p.row.host}:${p.row.port ?? 22}`),
      h(ContainerList,{containers:dockerRows,value:dockerId,disabled:busy||loading||!p.connected,onChange:setDockerId}),
      !loading && !error && !dockerRows.length ? h('small',{},'这台机器上没有正在运行的容器') : null,
      h('button',{type:'button',style:css.secondary,disabled:busy||loading||!p.connected,onClick:()=>setRetry(n=>n+1)},loading?'正在查询…':'重新查询')) :
      h('label',{},'密码',h('input',{type:'password',autoComplete:'off','aria-label':'恢复连接密码',value:password,disabled:busy||!p.connected,style:inputStyle,onChange:(e:React.ChangeEvent<HTMLInputElement>)=>setPassword(e.target.value)})),
      !pickingContainer ? h('label',{},h('input',{type:'checkbox',checked:rememberPassword,disabled:busy||!p.connected,onChange:(e:React.ChangeEvent<HTMLInputElement>)=>setRememberPassword(e.target.checked)}),'记住密码',h('small',{style:{display:'block'}},'仅在连接成功后加密保存，下次重启恢复无需再输入。')) : null,
      error ? h('p',{role:'alert'},error) : null),
    h('footer',{style:css.footer},h('button',{type:'button',style:css.secondary,disabled:busy,onClick:p.close},'取消'),h('button',{type:'button',style:css.primary,disabled:busy||!p.connected||(pickingContainer?!dockerId:!password),onClick:submit},busy?'正在连接…':'连接'))))
}
