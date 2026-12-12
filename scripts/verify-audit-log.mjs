import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'
import {attachNativeExportGateway,startNativeExportGateway} from './export-native-gateway.mjs'

const base=process.env.AUDIT_LOG_UI_URL||'http://127.0.0.1:1498'
let server,browser,gateway,lastPage,scenes=0
try{
  try{assert.ok((await fetch(base)).ok)}catch{
    const url=new URL(base);server=spawnNpm(['run',process.env.AUDIT_LOG_UI_PRODUCTION==='1'?'preview':'dev','--','--host',url.hostname,'--port',url.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'})
    let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,200))}assert.ok(ready)
  }
  gateway=await startNativeExportGateway()
  const native=(command,args={})=>gateway.request(command,{...args,authToken:gateway.info.token})
  const before=await native('get_operation_audit_logs',{companyId:'a'})
  const fixture=Array.from({length:225},(_,i)=>({id:'audit-ui-'+i,company_id:'a',module_name:i===0?'凭证':'审计验收',action:i===0?'未知结果复核':i===224?'历史末条核对':'审核凭证',object_ref:i===0?'原始对象'+'W'.repeat(220):'凭证-'+i,risk_level:i===0?'UNCLASSIFIED':i===1?'high':'normal',result:i===0?'UNRECOGNIZED':i===1?'failed':'success',detail:JSON.stringify({before:null,after:{amount:0.29,api_key:'REDACTION_SENTINEL'}}),operator:i===0?null:'原实际操作人',created_at:i===0?'legacy-unverified-time':'2026-12-01 18:30:00'}))
  await gateway.request('test_seed_audit',[...fixture,{...fixture[1],id:'other-company-audit',company_id:'b',action:'另一账套独有记录'}])
  browser=await chromium.launch({headless:true})
  const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'Asia/Shanghai',acceptDownloads:true})
  await attachNativeExportGateway(context,gateway)
  const page=await context.newPage(),errors=[],external=[];lastPage=page;page.setDefaultTimeout(15000)
  page.on('pageerror',e=>errors.push(e.message))
  await context.route('**/*',r=>{const u=new URL(r.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==base){external.push(u.origin);return r.abort()}return r.continue()})
  await page.goto(base+'/settings/audit-log')
  const root=page.getByRole('region',{name:'账套审计日志',exact:true}),dialog=page.getByRole('dialog'),search=root.getByLabel('搜索审计记录',{exact:true})
  const reset=()=>root.getByRole('button',{name:'重置审计筛选',exact:true}).click()
  const refresh=()=>root.getByRole('button',{name:'刷新审计记录',exact:true}).click()
  const audit=async(label,modal=false)=>{
    for(const theme of ['light','dark'])for(const width of [1440,1024,390]){
      await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme);await page.addStyleTag({content:'*,*::before,*::after{transition:none!important;animation:none!important}'})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+' page overflow');assert.equal(await(modal?dialog:root).evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+' local overflow')
      const aa=await new AxeBuilder({page}).include(modal?'dialog[open]':'section[aria-label="账套审计日志"]').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(aa.violations.map(v=>({id:v.id,targets:v.nodes.map(n=>n.target)})),[],label+' AA')
      if(theme==='dark')assert.equal(await(modal?dialog:root).evaluate(n=>[n,...n.querySelectorAll('*')].some(e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e).backgroundColor.match(/rgba?\(([^)]+)\)/);if(!c||r.width*r.height<30000||r.bottom<0||r.top>innerHeight)return false;const v=c[1].split(',').map(Number);return(v[3]??1)>.95&&v.slice(0,3).every(x=>x>225)})),false,label+' large bright surface')
      scenes++
    }
    await page.setViewportSize({width:1440,height:1000})
  }
  await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeEnabled();await expect(root).toContainText('显示 1-20 / '+(before.length+225)+' 条');await audit('full native history')
  await root.getByRole('button',{name:'下一页',exact:true}).click();await expect(root).toContainText('21-40')
  await search.fill('历史末条核对');await expect(root).toContainText('显示 1-1 / 1 条')
  await search.fill('未知结果复核');await expect(root.getByText('结果未识别',{exact:true}).filter({visible:true}).last()).toBeVisible();await expect(root.getByText('操作人未记录',{exact:true}).filter({visible:true}).last()).toBeVisible();await expect(root).toContainText('时间未核清');await audit('unknown long original')
  fs.mkdirSync('output/playwright',{recursive:true});await page.screenshot({path:'output/playwright/audit-log-1440.png',fullPage:true});await page.setViewportSize({width:390,height:1000});await page.screenshot({path:'output/playwright/audit-log-390.png',fullPage:true});await page.setViewportSize({width:1440,height:1000})
  await root.getByRole('button',{name:'查看审计记录 audit-ui-0',exact:true}).click();assert.equal(await dialog.locator('input,textarea,select').count(),0);await expect(dialog).toContainText('UNRECOGNIZED');await expect(dialog).toContainText('0.29');await expect(dialog).not.toContainText('REDACTION_SENTINEL');await audit('read-only redacted detail',true);await dialog.getByRole('button',{name:'关闭窗口',exact:true}).click()
  const pending=page.waitForEvent('download');await root.getByRole('button',{name:'导出Excel',exact:true}).click();const file=await pending,path='output/playwright/audit-log-filtered.xlsx';await file.saveAs(path)
  const sheet=await readXlsxFile(path),cells=JSON.stringify(sheet);assert.ok(cells.includes('UNRECOGNIZED'));assert.ok(cells.includes('0.29'));assert.ok(!cells.includes('REDACTION_SENTINEL'));assert.ok(!cells.includes('另一账套独有记录'))
  const archive=(await native('get_export_jobs',{scopeKind:'account',companyId:'a'})).find(r=>r.module_name==='审计日志');assert.ok(archive);assert.equal(archive.artifact_sha256,createHash('sha256').update(fs.readFileSync(path)).digest('hex'))
  await page.reload();await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeEnabled();await search.fill('未知结果复核');await expect(root).toContainText('UNRECOGNIZED')
  await reset();await root.getByLabel('审计起始日期',{exact:true}).fill('2026-12-10');await root.getByLabel('审计截止日期',{exact:true}).fill('2026-12-01');await expect(root.getByRole('alert')).toContainText('起始日期不能晚于截止日期');await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await audit('invalid date range');await reset()
  await root.getByLabel('审计模块',{exact:true}).selectOption('审计验收');await root.getByLabel('审计结果',{exact:true}).selectOption('failed');await expect(root).toContainText('显示 1-1 / 1 条');await reset()
  await gateway.request('test_audit_read_unavailable',true);await refresh();await expect(root.getByRole('alert')).toContainText('审计记录读取失败');await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await expect(root.getByText('当前筛选没有审计记录。',{exact:true})).toHaveCount(0);await audit('real database read failure')
  await gateway.request('test_audit_read_unavailable',false);await refresh();await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeEnabled()
  await page.evaluate(()=>{const original=window.__TAURI_INTERNALS__.invoke;window.__auditDelay=true;window.__TAURI_INTERNALS__.invoke=async(command,args)=>{const result=await original(command,args);if(command==='get_operation_audit_logs'&&args.companyId==='a'&&window.__auditDelay){window.__auditDelay=false;window.__auditWaiting=true;await new Promise(resolve=>window.__auditRelease=resolve);window.__auditCompleted=true}return result}})
  await refresh();await expect.poll(()=>page.evaluate(()=>window.__auditWaiting)).toBe(true)
  await page.getByRole('button',{name:/A \| 原件联调企业甲/}).click();await page.getByText('原件联调企业乙',{exact:true}).click();await expect(root).toContainText('另一账套独有记录');await page.evaluate(()=>window.__auditRelease());await expect.poll(()=>page.evaluate(()=>window.__auditCompleted)).toBe(true);await expect(root).not.toContainText('未知结果复核');await audit('late response cannot cross company')
  await page.getByRole('button',{name:/B \| 原件联调企业乙/}).click();await page.getByText('原件联调企业甲',{exact:true}).click();await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeEnabled()
  await gateway.request('test_set_role',{role:'viewer'});await page.reload();await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await expect(root.getByRole('button',{name:/查看审计记录/}).first()).toBeEnabled();await audit('actual native read-only role')
  await assert.rejects(native('get_operation_audit_logs',{companyId:'b'}),/无权访问账套/);await assert.rejects(native('get_operation_audit_logs',{}),/管理员/)
  assert.deepEqual(errors,[]);assert.deepEqual(external,[])
  console.log(JSON.stringify({scenes,history:225,xlsxDownloads:1,actualNativeHandlers:true,sourceErrorsNotEmpty:true,unknownNotSuccess:true,scopeIsolation:true,readOnlyDetails:true,redactedExport:true,installedProtocol:false,realCompanyWrites:false,externalRequests:external.length}))
  await context.close()
}catch(error){if(lastPage){fs.mkdirSync('output/playwright',{recursive:true});await lastPage.screenshot({path:'output/playwright/audit-log-failure.png',fullPage:true}).catch(()=>{});console.error(JSON.stringify({path:new URL(lastPage.url()).pathname,body:(await lastPage.locator('body').innerText().catch(()=>'' )).slice(0,2200),calls:gateway?.calls}))}throw error
}finally{await browser?.close();try{await gateway?.stop()}finally{await stopProcessTree(server)}}
