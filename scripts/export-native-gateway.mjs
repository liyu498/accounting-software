import {spawn} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import readline from 'node:readline'
import {stopProcessTree} from './spawn-npm.mjs'

const testName='commands::export_ui_gateway_tests::export_ui_gateway_uses_actual_handlers_and_private_temporary_database'
export async function startNativeExportGateway(){
  const child=spawn('cargo',['test','--offline','--manifest-path','src-tauri/Cargo.toml','--lib',testName,'--','--exact','--nocapture'],{cwd:process.cwd(),env:{...process.env,EXPORT_UI_STDIO_GATEWAY:'1'},stdio:['pipe','pipe','pipe']})
  const pending=new Map(),calls=[]
  let next=0,info,resolveReady,rejectReady,tail=''
  const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject})
  const exit=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})))
  const append=value=>{tail=(tail+value).slice(-6000)}
  child.stderr.on('data',data=>append(data.toString()))
  child.once('error',error=>rejectReady(error))
  const lines=readline.createInterface({input:child.stdout})
  lines.on('line',line=>{
    const prefix=line.indexOf('EXPORT_UI ')
    if(prefix<0){append(line+'\n');return}
    let value
    try{value=JSON.parse(line.slice(prefix+'EXPORT_UI '.length))}catch{rejectReady(Error('Native gateway protocol was invalid'));return}
    if(value.ready){info=value;resolveReady(value);return}
    const request=pending.get(value.id)
    if(!request)return
    pending.delete(value.id);clearTimeout(request.timer)
    if(value.error)request.reject(Error(value.error));else request.resolve(value.value)
  })
  child.once('exit',code=>{
    if(!info)rejectReady(Error('Native export gateway exited before readiness: '+code+'\n'+tail))
    for(const {reject,timer}of pending.values()){clearTimeout(timer);reject(Error('Native export gateway exited'))}pending.clear()
  })
  const timeout=setTimeout(()=>rejectReady(Error('Native export gateway startup timed out')),120000)
  try{await ready}catch(error){await stopProcessTree(child);throw error}finally{clearTimeout(timeout)}
  return {
    info,calls,
    request(command,args={}){
      if(child.exitCode!==null||child.signalCode!==null)return Promise.reject(Error('Native export gateway is not running'))
      const id=++next;calls.push(command)
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{pending.delete(id);reject(Error('Native export request observation timed out: '+command))},30000)
        pending.set(id,{resolve,reject,timer})
        child.stdin.write(JSON.stringify({id,command,args})+'\n',error=>{if(error){pending.delete(id);clearTimeout(timer);reject(error)}})
      })
    },
    async stop(){
      child.stdin.end()
      const result=await Promise.race([exit,new Promise(resolve=>{const timer=setTimeout(()=>resolve(null),15000);timer.unref()})])
      if(!result)await stopProcessTree(child)
      lines.close()
      const directory=info?.directory
      if(directory&&path.dirname(directory)===os.tmpdir().replace(/\/$/,'')&&/^accounting-export-ui-gateway-[0-9a-f-]+$/.test(path.basename(directory))&&fs.existsSync(directory))fs.rmSync(directory,{recursive:true})
      if(!result||result.code!==0)throw Error('Native export gateway did not finish cleanly\n'+tail)
    },
  }
}

export async function attachNativeExportGateway(context,gateway){
  const allowed=new Set(['check','get_auth_setup_status','get_companies','get_accounting_periods','ensure_periods','get_voucher_words','create_export_job','get_export_jobs','get_export_activity','verify_export_artifact','download_export_artifact','delete_export_artifact','get_operation_audit_logs','get_attachment_records','get_attachment_targets','register_attachment_originals','associate_attachment_original','read_attachment_original','verify_attachment_original','download_attachment_original','delete_attachment_original','copy_attachment_associations'])
  await context.exposeBinding('__exportNativeBridge',(_source,command,args)=>{
    if(!allowed.has(command))throw Error('Unsupported application command in isolated export UI: '+command)
    return gateway.request(command,args)
  })
  await context.addInitScript(info=>{
    if(!sessionStorage.getItem('__exportGatewaySeeded')){
      sessionStorage.setItem('auth_token',info.token)
      localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:'a',periodId:null}))
      sessionStorage.setItem('__exportGatewaySeeded','1')
    }
    window.__nativeSaveChoice=null
    window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main',windowLabel:'main'}},invoke:async(command,args)=>{
      if(command.startsWith('plugin:window|'))return null
      if(command==='plugin:dialog|save')return window.__nativeSaveChoice
      return window.__exportNativeBridge(command,args)
    }}
  },{token:gateway.info.token})
}

// Business displays retain their isolated fixtures and failure switches. Archive
// persistence and bootstrap alone use real handlers in the private test database.
export async function attachExportArchiveGateway(context,gateway){
  const archives=['create_export_job','get_export_jobs','get_export_activity','verify_export_artifact','download_export_artifact','delete_export_artifact']
  await context.exposeBinding('__exportArchiveRegression',(_source,command,args)=>{
    if(command==='test_seed_companies')return gateway.request(command,args)
    if(command==='check')return gateway.request(command,{token:gateway.info.token})
    if(!archives.includes(command))throw Error('Unsupported archive regression command: '+command)
    return gateway.request(command,{...args,authToken:gateway.info.token})
  })
  await context.addInitScript(archives=>{
    let current
    const existing=window.__TAURI_INTERNALS__
    Object.defineProperty(window,'__TAURI_INTERNALS__',{configurable:true,get:()=>current,set:value=>{
      const original=value.invoke
      value.invoke=async(command,args)=>{
        if(command==='check')return window.__exportArchiveRegression(command,{})
        if(command==='get_companies'){
          const rows=await original(command,args)
          await window.__exportArchiveRegression('test_seed_companies',rows.map(({id,name})=>({id,name})))
          return rows
        }
        if(archives.includes(command)){
          if(command==='create_export_job')await original(command,args)
          return window.__exportArchiveRegression(command,args)
        }
        return original(command,args)
      }
      current=value
    }})
    if(existing)window.__TAURI_INTERNALS__=existing
  },archives)
}
