import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'
import {attachNativeExportGateway,startNativeExportGateway} from './export-native-gateway.mjs'

const base=process.env.EXPORT_NATIVE_UI_URL||'http://127.0.0.1:1497'
let server,browser,gateway,lastPage,scenes=0
try{
  try{assert.ok((await fetch(base)).ok)}catch{
    const u=new URL(base);server=spawnNpm(['run',process.env.EXPORT_NATIVE_UI_PRODUCTION==='1'?'preview':'dev','--','--host',u.hostname,'--port',u.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'})
    let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,200))}assert.ok(ready)
  }
  gateway=await startNativeExportGateway()
  browser=await chromium.launch({headless:true})
  const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'Asia/Shanghai',acceptDownloads:true})
  await attachNativeExportGateway(context,gateway)
  const page=await context.newPage(),errors=[],external=[];page.setDefaultTimeout(15000)
  lastPage=page
  page.on('pageerror',e=>errors.push(e.message))
  await context.route('**/*',r=>{const u=new URL(r.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==base){external.push(u.origin);return r.abort()}return r.continue()})
  await page.goto(base+'/downloads')
  const root=page.getByRole('region',{name:'账套下载中心',exact:true}),dialog=page.getByRole('dialog')
  const button=(name,id)=>root.getByRole('button',{name:name+' '+id,exact:true})
  await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeEnabled()
  await page.reload();await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeEnabled();assert.equal(new URL(page.url()).pathname,'/downloads','a valid actual session must survive a deep-route refresh')
  const downloaded=page.waitForEvent('download');await root.getByRole('button',{name:'导出Excel',exact:true}).click()
  fs.mkdirSync('output/playwright',{recursive:true});const original='output/playwright/export-native-generated.xlsx';await(await downloaded).saveAs(original)
  const rows=await gateway.request('get_export_jobs',{scopeKind:'account',companyId:'a',authToken:gateway.info.token})
  const job=rows.find(r=>r.format==='Excel');assert.ok(job);assert.equal(job.artifact_sha256,createHash('sha256').update(fs.readFileSync(original)).digest('hex'));assert.equal(job.company_id,'a');assert.equal(job.source_resource,'settings')
  assert.equal(job.operator,'实际调汇复核人 (reval-reviewer)','operator must come from the actual native session')
  const audit=async label=>{
    for(const theme of['light','dark'])for(const width of[1440,1024,390]){
      await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme);await page.addStyleTag({content:'*,*::before,*::after{transition:none!important;animation:none!important}'})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+' page overflow');assert.equal(await root.evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+' local overflow')
      const aa=await new AxeBuilder({page}).include('section[aria-label="账套下载中心"]').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(aa.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],label+' AA');scenes++
    }
    await page.setViewportSize({width:1440,height:1000})
  }
  await audit('native generated original')
  await page.screenshot({path:'output/playwright/export-native-list-1440.png',fullPage:true});await page.setViewportSize({width:390,height:1000});await page.screenshot({path:'output/playwright/export-native-list-390.png',fullPage:true});await page.setViewportSize({width:1440,height:1000})
  await button('核验原件',job.id).click();await expect(root.getByText('原件SHA-256与字节数校验通过。',{exact:true})).toBeVisible()
  const target=path.join(gateway.info.directory,'native-original-copy.xlsx')
  await page.evaluate(p=>window.__nativeSaveChoice=p,target)
  await button('再次下载',job.id).click();await expect.poll(()=>fs.existsSync(target)).toBe(true)
  assert.deepEqual(fs.readFileSync(target),fs.readFileSync(original),'native handler must write the archived bytes, not a current-page rebuild')
  await button('再次下载',job.id).click();await expect(root.getByRole('alert')).toContainText('不会覆盖已有文件');assert.deepEqual(fs.readFileSync(target),fs.readFileSync(original))
  const copies=gateway.calls.filter(c=>c==='download_export_artifact').length
  await page.evaluate(()=>window.__nativeSaveChoice=null);await button('再次下载',job.id).click();await expect(root.getByText('已取消另存，归档原件保持不变。',{exact:true})).toBeVisible();assert.equal(gateway.calls.filter(c=>c==='download_export_artifact').length,copies)
  await button('删除原件',job.id).click();await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'删除归档原件',exact:true}).click();await expect(dialog).not.toBeVisible();await expect(button('再次下载',job.id)).toBeDisabled()
  const after=(await gateway.request('get_export_jobs',{scopeKind:'account',companyId:'a',authToken:gateway.info.token})).find(r=>r.id===job.id)
  assert.equal(after.artifact_state,'deleted');assert.equal(after.artifact_sha256,job.artifact_sha256);assert.deepEqual(fs.readFileSync(target),fs.readFileSync(original),'deleting the archive must not delete a user-saved copy');await audit('native deleted original')
  await root.getByRole('button',{name:'规则与日志',exact:true}).click();await expect(dialog.getByText('删除归档原件',{exact:true})).toBeVisible()
  const actualActivity=await gateway.request('get_export_activity',{scopeKind:'account',companyId:'a',authToken:gateway.info.token})
  const deletionTime=actualActivity.find(r=>r.object_ref===job.id&&r.action==='删除归档原件').created_at
  assert.match(deletionTime,/Z$/,'the backend must return unambiguous UTC audit time')
  await expect(dialog).toContainText(new Date(deletionTime).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}))
  await dialog.getByRole('button',{name:'关闭窗口',exact:true}).click()
  const download2=page.waitForEvent('download');await root.getByRole('button',{name:'导出Excel',exact:true}).click();await(await download2).saveAs('output/playwright/export-native-current.xlsx')
  const current=(await gateway.request('get_export_jobs',{scopeKind:'account',companyId:'a',authToken:gateway.info.token})).find(r=>r.format==='Excel'&&r.artifact_state==='stored')
  const pdfDownload=page.waitForEvent('download');await root.getByRole('button',{name:'更多导出与打印',exact:true}).click();await page.getByRole('menuitem',{name:'导出PDF',exact:true}).click()
  const pdfPath='output/playwright/export-native-generated.pdf';await(await pdfDownload).saveAs(pdfPath)
  const pdfBytes=fs.readFileSync(pdfPath),pdfSha=createHash('sha256').update(pdfBytes).digest('hex');assert.equal(pdfBytes.subarray(0,5).toString(),'%PDF-')
  const pdf=(await gateway.request('get_export_jobs',{scopeKind:'account',companyId:'a',authToken:gateway.info.token})).find(r=>r.artifact_sha256===pdfSha);assert.ok(pdf);assert.equal(pdf.format,'PDF')
  const pdfTarget=path.join(gateway.info.directory,'native-original-copy.pdf');await page.evaluate(p=>window.__nativeSaveChoice=p,pdfTarget)
  await button('再次下载',pdf.id).click();await expect.poll(()=>fs.existsSync(pdfTarget)).toBe(true);assert.deepEqual(fs.readFileSync(pdfTarget),pdfBytes);await audit('actual native PDF original')
  await gateway.request('test_set_role',{role:'viewer'})
  if(process.env.EXPORT_NATIVE_UI_PRODUCTION!=='1')await page.evaluate(async()=>{const{useAuthStore}=await import('/src/stores/authStore.ts');await useAuthStore.getState().checkAuth()})
  else await page.reload()
  await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await expect(button('再次下载',current.id)).toBeDisabled();await audit('actual native viewer')
  await assert.rejects(gateway.request('download_export_artifact',{jobId:current.id,expectedSha256:current.artifact_sha256,targetPath:path.join(gateway.info.directory,'forbidden.xlsx'),authToken:gateway.info.token}),/无权/)
  assert.ok(!fs.existsSync(path.join(gateway.info.directory,'forbidden.xlsx')))
  await assert.rejects(gateway.request('get_export_activity',{scopeKind:'account',companyId:'b',authToken:gateway.info.token}),/无权访问账套/)
  await assert.rejects(gateway.request('get_export_jobs',{scopeKind:'agency',companyId:null,authToken:gateway.info.token}),/管理员/)
  await page.evaluate(()=>sessionStorage.setItem('auth_token','invalid-session'))
  await page.reload();await expect(page.getByRole('button',{name:'登录',exact:true})).toBeVisible();assert.equal(new URL(page.url()).pathname,'/login');assert.equal(await page.evaluate(()=>sessionStorage.getItem('auth_token')),null,'an invalid session must be cleared, not trusted from storage')
  assert.deepEqual(errors,[]);assert.deepEqual(external,[])
  console.log(JSON.stringify({scenes,actualNativeHandlers:true,generatedSha256:job.artifact_sha256,copyMatches:true,pdfOriginalMatches:true,overwriteBlocked:true,cancelDidNotSave:true,deletionKeptUserCopy:true,actualNativeRoles:true,localAuditTime:true,sessionReload:true,invalidSessionRejected:true,installedProtocol:false,realCompanyWrites:false,externalRequests:external.length}))
  await context.close()
}catch(error){
  if(lastPage){fs.mkdirSync('output/playwright',{recursive:true});await lastPage.screenshot({path:'output/playwright/export-native-failure.png',fullPage:true}).catch(()=>{});console.error(JSON.stringify({path:new URL(lastPage.url()).pathname,body:(await lastPage.locator('body').innerText().catch(()=>'' )).slice(0,2500),calls:gateway?.calls}))}
  throw error
}finally{await browser?.close();try{await gateway?.stop()}finally{await stopProcessTree(server)}}
