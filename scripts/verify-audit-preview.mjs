import assert from 'node:assert/strict'
import fs from 'node:fs'
import {chromium} from 'playwright'
import {expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {accountingLayoutData} from '../tests/fixtures/accounting-layout-data.mjs'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'

const base='http://127.0.0.1:1499'
let browser,server,scenes=0
try{
  try{assert.ok((await fetch(base)).ok)}catch{server=spawnNpm(['run','dev','--','--host','127.0.0.1','--port','1499','--strictPort'],{cwd:process.cwd(),stdio:'ignore'});let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,200))}assert.ok(ready)}
  browser=await chromium.launch({headless:true});const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'Asia/Shanghai'})
  const companies=['a','b'].map((id,i)=>({...accountingLayoutData().company,id,name:i?'审计预览乙':'审计预览甲',code:id.toUpperCase()}))
  await context.addInitScript(companies=>{localStorage.setItem('accounting-preview-companies-v1',JSON.stringify(companies));localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:'a',periodId:null}));localStorage.setItem('accounting_audit_logs_v1',JSON.stringify([{id:'unscoped-legacy',time:'2026-12-01',module:'无归属记录',action:'不可混入当前账套'}]))},companies)
  const page=await context.newPage(),errors=[],external=[];page.on('pageerror',e=>errors.push(e.message));await context.route('**/*',r=>{const u=new URL(r.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==base){external.push(u.origin);return r.abort()}return r.continue()})
  await page.goto(base+'/settings/audit-log');const root=page.getByRole('region',{name:'账套审计日志',exact:true}),refresh=()=>root.getByRole('button',{name:'刷新审计记录',exact:true}).click()
  await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeEnabled();await expect(root).not.toContainText('不可混入当前账套')
  const saved=await page.evaluate(async()=>{const{automationApi}=await import('/src/lib/api.ts');return automationApi.writeOperationAuditLog({companyId:'a',moduleName:'审计预览',action:'实际预览操作',result:'success',detail:JSON.stringify({amount:0.29})})});assert.equal(saved.success,true)
  await refresh();await expect(root).toContainText('实际预览操作');await expect(root.getByText('开发测试用户',{exact:true}).filter({visible:true}).first()).toBeVisible()
  const before=await page.evaluate(()=>localStorage.getItem('accounting-preview-agency-data-v1'))
  const rejected=await page.evaluate(async()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='accounting-preview-agency-data-v1')throw Error('模拟日志拒写');return original.call(this,key,value)};try{const{automationApi}=await import('/src/lib/api.ts');return await automationApi.writeOperationAuditLog({companyId:'a',moduleName:'审计预览',action:'不得虚报成功'})}finally{Storage.prototype.setItem=original}})
  assert.equal(rejected.success,false,'audit storage failure cannot return success');assert.equal(await page.evaluate(()=>localStorage.getItem('accounting-preview-agency-data-v1')),before)
  await page.evaluate(async()=>{const{recordExportJob}=await import('/src/lib/exportJobs.ts');const{exportHtmlToPdf}=await import('/src/lib/pdfExport.ts');const artifact=await exportHtmlToPdf({html:'<!doctype html><html><body><h1>Audit original</h1><p>0.29</p></body></html>',fileName:'preview-audit.pdf',pageTitle:'Audit original',deferDownload:true});for(let i=0;i<105;i++)await recordExportJob({scopeKind:'account',companyId:'a',sourceResource:'settings',fileName:'audit-original-'+i+'.pdf',moduleName:'审计归档验收',format:'PDF',scope:'2026-12',templateKind:'operational',rowCount:1,artifact})})
  await refresh();await expect(root).toContainText('显示 1-20 / 106 条');await root.getByLabel('审计模块',{exact:true}).selectOption('下载中心');await expect(root).toContainText('105 条')
  await root.getByRole('button',{name:'重置审计筛选',exact:true}).click()
  const audit=async label=>{for(const theme of ['light','dark'])for(const width of [1440,1024,390]){await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme);await page.addStyleTag({content:'*,*::before,*::after{transition:none!important;animation:none!important}'});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+' overflow');const aa=await new AxeBuilder({page}).include('section[aria-label="账套审计日志"]').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(aa.violations.map(r=>r.id),[],label+' AA');scenes++}await page.setViewportSize({width:1440,height:1000})}
  await audit('actual merged preview logs')
  await page.evaluate(()=>localStorage.setItem('accounting-preview-agency-data-v1','{invalid-json'));await refresh();await expect(root.getByRole('alert')).toContainText('审计记录读取失败');await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await expect(root.getByText('当前筛选没有审计记录。',{exact:true})).toHaveCount(0);await audit('corrupt source is not empty')
  await page.evaluate(before=>localStorage.setItem('accounting-preview-agency-data-v1',before),before);await refresh();await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeEnabled()
  await page.evaluate(async()=>{const{useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.getState().selectCompany('b')});await expect(root).toContainText('审计预览乙');await expect(root.getByText('当前筛选没有审计记录。',{exact:true})).toBeVisible();await expect(root).not.toContainText('实际预览操作');await audit('other company excludes all original events')
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log(JSON.stringify({scenes,actualStoredArchives:105,scopedAuditEvents:1,unscopedLegacyExcluded:true,writeFailureNotSuccess:true,readFailureNotEmpty:true,runtimeErrors:errors.length,externalRequests:external.length}));await context.close()
}finally{await browser?.close();await stopProcessTree(server)}
