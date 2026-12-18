import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'
import {accountingLayoutData} from '../tests/fixtures/accounting-layout-data.mjs'

const base='http://127.0.0.1:1496'
let server,browser,scenes=0,downloads=0
try {
  try {assert.ok((await fetch(base)).ok)} catch {
    server=spawnNpm(['run','dev','--','--host','127.0.0.1','--port','1496','--strictPort'],{cwd:process.cwd(),stdio:'ignore'})
    let ready=false
    for(let i=0;i<100;i++){try{if((await fetch(base)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,200))}
    assert.ok(ready,'export test server must start')
  }
  browser=await chromium.launch({headless:true})
  const context=await browser.newContext({acceptDownloads:true,viewport:{width:1440,height:1000}})
  const page=await context.newPage(),errors=[],external=[]
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  await context.route('**/*',r=>{const u=new URL(r.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==base){external.push(u.origin);return r.abort()}return r.continue()})
  await page.goto(base+'/agency/downloads')
  const root=page.getByRole('region',{name:'机构下载中心',exact:true}),dialog=page.getByRole('dialog')
  const close=()=>dialog.getByRole('button',{name:'关闭窗口',exact:true}).click()
  const refresh=()=>root.getByRole('button',{name:'刷新文件记录',exact:true}).click()
  const action=(kind,id)=>root.getByRole('button',{name:kind+' '+id,exact:true})
  const audit=async(label,modal=false)=>{
    for(const theme of ['light','dark'])for(const width of [1440,1024,390]){
      await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme)
      await page.addStyleTag({content:'*,*::before,*::after{transition:none!important;animation:none!important}'})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+' page overflow')
      assert.equal(await (modal?dialog:root).evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+' local overflow')
      const result=await new AxeBuilder({page}).include(modal?'dialog[open]':'section[aria-label="机构下载中心"]').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
      assert.deepEqual(result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],label+' AA')
      if(theme==='dark'){
        const bright=await(modal?dialog:root).evaluate(n=>[n,...n.querySelectorAll('*')].filter(e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e).backgroundColor.match(/rgba?\(([^)]+)\)/);if(!c||r.width*r.height<30000||r.bottom<0||r.top>innerHeight||r.right<0||r.left>innerWidth)return false;const v=c[1].split(',').map(Number);return(v[3]??1)>.95&&v[0]>225&&v[1]>225&&v[2]>225}).map(e=>e.tagName))
        assert.deepEqual(bright,[],label+' bright dark surface')
      }
      scenes++
    }
    await page.setViewportSize({width:1440,height:1000})
  }
  const db=async(kind,id,value)=>page.evaluate(async({kind,id,value})=>{
    const database=await new Promise((resolve,reject)=>{const r=indexedDB.open('accounting-export-archives-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
    try{
      const store=kind==='jobs'||kind==='clone'?'jobs':kind==='activity'?'activity':'artifacts'
      const tx=database.transaction(store,['corrupt','clone'].includes(kind)?'readwrite':'readonly'),done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)}),table=tx.objectStore(store)
      const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
      let result
      if(kind==='corrupt'){const row=await request(table.get(id));row.bytes=new Uint8Array(row.bytes.byteLength).buffer;await request(table.put(row))}
      else if(kind==='clone'){await request(table.add(value))}
      else if(kind==='bytes'){const row=await request(table.get(id));result=row?Array.from(new Uint8Array(row.bytes)):null}
      else result=await request(table.getAll())
      await done;return result
    }finally{database.close()}
  },{kind,id,value})
  await audit('empty')
  await page.getByRole('heading',{name:'机构下载中心',exact:true}).waitFor()
  const download=page.waitForEvent('download')
  await page.getByRole('button',{name:/^导出(文件清单|Excel)$/}).click()
  const file=await download
  fs.mkdirSync('output/playwright',{recursive:true})
  const original='output/playwright/export-artifact-original.xlsx'
  await file.saveAs(original)
  downloads++
  const sha=createHash('sha256').update(fs.readFileSync(original)).digest('hex')
  const names=await page.evaluate(async()=> (await indexedDB.databases()).map(r=>r.name))
  assert.ok(names.includes('accounting-export-archives-v1'),'export must persist the actual original before reporting a successful download')
  const records=await page.evaluate(async()=>{
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('accounting-export-archives-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
    try{return await new Promise((resolve,reject)=>{const r=db.transaction('jobs').objectStore('jobs').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}finally{db.close()}
  })
  assert.equal(records.length,1);assert.equal(records[0].artifactSha256,sha);assert.equal(records[0].scopeKind,'agency');assert.equal(records[0].companyId,null)
  const first=records[0]
  assert.equal(createHash('sha256').update(Buffer.from(await db('bytes',first.id))).digest('hex'),sha)
  await audit('original stored')
  await page.evaluate(()=>document.documentElement.classList.add('dark'))
  await page.screenshot({path:'output/playwright/export-artifacts-list-1440.png',fullPage:true})
  await page.setViewportSize({width:390,height:1000});await page.screenshot({path:'output/playwright/export-artifacts-list-390.png',fullPage:true});await page.setViewportSize({width:1440,height:1000})
  await action('查看文件',first.id).click();await expect(dialog).toContainText(sha);assert.equal(await dialog.locator('input,select,textarea').count(),0);await audit('read only original',true);await close()
  await action('核验原件',first.id).click();await expect(root.getByText('原件SHA-256与字节数校验通过。',{exact:true})).toBeVisible()
  const secondDownload=page.waitForEvent('download');await root.getByRole('button',{name:'导出Excel',exact:true}).click();const secondFile=await secondDownload;const secondPath='output/playwright/export-artifact-current.xlsx';await secondFile.saveAs(secondPath);downloads++
  const secondSha=createHash('sha256').update(fs.readFileSync(secondPath)).digest('hex');assert.notEqual(secondSha,sha,'the current register changed after the original was generated')
  const second=(await db('jobs')).find(j=>j.artifactSha256===secondSha);assert.ok(second)
  await page.reload();await action('再次下载',first.id).waitFor()
  const repeatedDownload=page.waitForEvent('download');await action('再次下载',first.id).click();const repeated='output/playwright/export-artifact-repeated.xlsx';await(await repeatedDownload).saveAs(repeated);downloads++
  assert.deepEqual(fs.readFileSync(repeated),fs.readFileSync(original),'repeat download must use the old original, not regenerate current records')
  await root.getByRole('button',{name:'规则与日志',exact:true}).click();await expect(dialog.getByText('核验导出原件',{exact:true})).toBeVisible();await audit('actual activity',true);await close()
  await action('删除原件',first.id).click();await expect(dialog.getByRole('button',{name:'删除归档原件',exact:true})).toBeDisabled();await audit('delete confirmation',true);await dialog.getByRole('button',{name:'取消',exact:true}).click();assert.ok(await db('bytes',first.id))
  await action('删除原件',first.id).click();await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'删除归档原件',exact:true}).click();await expect(dialog).not.toBeVisible();await expect(action('再次下载',first.id)).toBeDisabled();assert.equal(await db('bytes',first.id),null)
  const deleted=(await db('jobs')).find(j=>j.id===first.id);assert.equal(deleted.artifactSha256,sha);assert.equal(deleted.artifactState,'deleted');await audit('deleted original')
  await db('corrupt',second.id);const beforeFailedChecks=(await db('activity')).length
  await action('核验原件',second.id).click();await expect(root.getByRole('alert')).toContainText('内容校验失败');await audit('damaged original')
  let unexpected=0;const track=()=>unexpected++;page.on('download',track);await action('再次下载',second.id).click();await expect(root.getByRole('alert')).toContainText('内容校验失败');await page.waitForTimeout(100);assert.equal(unexpected,0);page.off('download',track);assert.equal((await db('activity')).length,beforeFailedChecks,'failed checks must not record successful verification')
  await action('删除原件',second.id).click();await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'删除归档原件',exact:true}).click();await expect(dialog).not.toBeVisible();assert.equal(await db('bytes',second.id),null)
  const beforeWriteFailure=(await db('jobs')).length
  await page.evaluate(()=>{window.__exportOriginalAdd=IDBObjectStore.prototype.add;IDBObjectStore.prototype.add=function(...args){if(this.name==='activity')throw new DOMException('模拟归档审计写入失败','QuotaExceededError');return window.__exportOriginalAdd.apply(this,args)}})
  page.on('download',track);await root.getByRole('button',{name:'导出Excel',exact:true}).click();await expect(root.getByText(/Excel 导出或下载中心登记失败/).last()).toBeVisible();await audit('archive write failure');assert.equal(unexpected,0);page.off('download',track)
  await page.evaluate(()=>{IDBObjectStore.prototype.add=window.__exportOriginalAdd});assert.equal((await db('jobs')).length,beforeWriteFailure,'audit failure must roll back the task and original together')
  await page.evaluate(()=>{window.__exportOriginalTransaction=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(stores,...args){if(args[0]==='readonly'&&(Array.isArray(stores)?stores:[stores]).includes('jobs'))throw Error('模拟原件读取失败');return window.__exportOriginalTransaction.call(this,stores,...args)}})
  await refresh();await expect(root.getByRole('alert')).toContainText('模拟原件读取失败');await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await audit('read failure')
  await page.evaluate(()=>{IDBDatabase.prototype.transaction=window.__exportOriginalTransaction});await refresh();await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeEnabled()
  const pdfDownload=page.waitForEvent('download');await root.getByRole('button',{name:'更多导出与打印',exact:true}).click();await page.getByRole('menuitem',{name:'导出PDF',exact:true}).click();const pdfPath='output/playwright/export-artifact-original.pdf';await(await pdfDownload).saveAs(pdfPath);downloads++
  const pdfBytes=fs.readFileSync(pdfPath),pdfSha=createHash('sha256').update(pdfBytes).digest('hex');assert.equal(pdfBytes.subarray(0,5).toString(),'%PDF-')
  const pdf=(await db('jobs')).find(j=>j.artifactSha256===pdfSha);assert.ok(pdf);assert.equal(pdf.format,'PDF');await action('再次下载',pdf.id).waitFor()
  const pdfRepeat=page.waitForEvent('download');await action('再次下载',pdf.id).click();const pdfRepeatPath='output/playwright/export-artifact-repeated.pdf';await(await pdfRepeat).saveAs(pdfRepeatPath);downloads++;assert.deepEqual(fs.readFileSync(pdfRepeatPath),pdfBytes);await audit('actual PDF original')
  await page.evaluate(row=>localStorage.setItem('accounting_export_jobs_v1',JSON.stringify([{...row,id:'legacy-export',fileName:'旧任务.pdf',format:'PDF',artifactState:'stored',expireAt:'7天内可下载'},{...row,id:'legacy-print',fileName:'旧打印',format:'打印预览'}])),first)
  await refresh();await expect(action('再次下载','legacy-export')).toBeDisabled();await expect(action('核验原件','legacy-export')).toBeDisabled();await expect(action('再次下载','legacy-print')).toBeDisabled();await expect(root.getByText('未保存原件',{exact:true}).filter({visible:true}).last()).toBeVisible();assert.ok(!(await root.innerText()).includes('7天内可下载'));await audit('legacy metadata is not an original')
  for(let i=0;i<23;i++)await db('clone',null,{...deleted,id:'page-'+i,fileName:'长文件-'+i+'-'+'W'.repeat(180)+'.xlsx',moduleName:'实际模块'+'W'.repeat(200),scope:'实际范围'+'W'.repeat(200)})
  await refresh();await root.getByRole('button',{name:'下一页',exact:true}).click();await expect(root).toContainText('21-28');await root.getByLabel('搜索导出文件',{exact:true}).fill('长文件-22-');await expect(root).toContainText('显示 1-1 / 1 条');await root.getByRole('button',{name:'重置筛选',exact:true}).click();await audit('long paginated records')
  await page.evaluate(async()=>{const {useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(s=>({user:{...s.user,role:'viewer'}}))});await expect(root.getByRole('alert')).toContainText('无权访问机构');await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await audit('permission denied')
  const companies=['export-a','export-b'].map((id,i)=>({...accountingLayoutData().company,id,name:'隔离导出账套'+(i?'乙':'甲'),code:'EXPORT-'+i}))
  await page.evaluate(async companies=>{
    localStorage.setItem('accounting-preview-companies-v1',JSON.stringify(companies))
    const {useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(s=>({user:{...s.user,role:'admin'}}))
    const {useCompanyStore}=await import('/src/stores/companyStore.ts');await useCompanyStore.getState().fetchCompanies();useCompanyStore.getState().selectCompany('export-a')
    history.pushState(null,'','/downloads');dispatchEvent(new PopStateEvent('popstate'))
  },companies)
  const account=page.getByRole('region',{name:'账套下载中心',exact:true})
  await expect(account.getByRole('button',{name:'导出Excel',exact:true})).toBeEnabled();await expect(account).not.toContainText(first.fileName)
  await page.evaluate(()=>{
    window.__realExportDigest=crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest=async(...args)=>{crypto.subtle.digest=window.__realExportDigest;window.__exportDigestPaused=true;await new Promise(resolve=>window.__releaseExportDigest=resolve);return window.__realExportDigest(...args)}
  })
  const scopedDownload=page.waitForEvent('download');await account.getByRole('button',{name:'导出Excel',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.__exportDigestPaused)).toBe(true)
  await page.evaluate(async()=>{const {useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.getState().selectCompany('export-b')})
  await expect(account).toContainText('隔离导出账套乙');await page.evaluate(()=>window.__releaseExportDigest())
  const scopePath='output/playwright/export-artifact-scoped.xlsx';await(await scopedDownload).saveAs(scopePath);downloads++
  const accountRows=(await db('jobs')).filter(j=>j.scopeKind==='account');assert.equal(accountRows.length,1);assert.equal(accountRows[0].companyId,'export-a');assert.equal(accountRows[0].artifactSha256,createHash('sha256').update(fs.readFileSync(scopePath)).digest('hex'))
  await expect(account.getByText(/已归档 .*并发起/)).toHaveCount(0);await expect(account.getByText('当前筛选没有导出记录。',{exact:true})).toBeVisible()
  await page.evaluate(async()=>{const {useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.getState().selectCompany('export-a')})
  await expect(account.getByRole('button',{name:'再次下载 '+accountRows[0].id,exact:true})).toBeEnabled()
  assert.deepEqual(errors,[]);assert.deepEqual(external,[])
  console.log(JSON.stringify({scenes,downloads,originals:records.length,sha256:sha,pdfOriginalMatches:true,pendingExportKeepsOriginalCompany:true,noStaleCompanyNotice:true,runtimeErrors:errors.length,externalRequests:external.length}))
  await context.close()
} finally {await browser?.close();await stopProcessTree(server)}
