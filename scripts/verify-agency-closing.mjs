import assert from 'node:assert/strict'
import fs from 'node:fs'
import{execFileSync}from'node:child_process'
import{createHash}from'node:crypto'
import{chromium,expect}from'@playwright/test'
import AxeBuilder from'@axe-core/playwright'
import readXlsxFile from'read-excel-file/node'
import{validateAgencyClosingContext}from'../src/lib/agencyClosingWorkflow.js'
import{spawnNpm,stopProcessTree}from'./spawn-npm.mjs'

const dev=process.env.AGENCY_CLOSING_TEST_URL||'http://127.0.0.1:1514',production='http://127.0.0.1:1515',servers=[]
let browser,scenes=0,downloads=0
async function server(base,preview=false){try{if((await fetch(base)).ok)return}catch{}const u=new URL(base),child=spawnNpm(['run',preview?'preview':'dev','--','--host',u.hostname,'--port',u.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'});servers.push(child);for(let i=0;i<100;i++){try{if((await fetch(base)).ok)return}catch{}await new Promise(r=>setTimeout(r,200))}throw Error('Server did not start '+base)}
try{
  const native=process.cwd()+'/tmp/agency-closing-native.json',unknown=process.cwd()+'/tmp/agency-closing-unknown.json',interrupted=process.cwd()+'/tmp/agency-closing-interrupted.json',partial=process.cwd()+'/tmp/agency-closing-partial.json'
  execFileSync('cargo',['test','--offline','--manifest-path','src-tauri/Cargo.toml','agency_closing_tests','--','--test-threads=4'],{env:{...process.env,AGENCY_CLOSING_UI_FIXTURE_PATH:native,AGENCY_CLOSING_UNKNOWN_FIXTURE_PATH:unknown,AGENCY_CLOSING_INTERRUPTED_FIXTURE_PATH:interrupted,AGENCY_CLOSING_PARTIAL_FIXTURE_PATH:partial},stdio:'pipe'})
  const fixture={...JSON.parse(fs.readFileSync(native,'utf8')),unknown:JSON.parse(fs.readFileSync(unknown,'utf8')),...JSON.parse(fs.readFileSync(interrupted,'utf8')),...JSON.parse(fs.readFileSync(partial,'utf8'))}
  for(const [key,c]of Object.entries(fixture))if(key!=='items')validateAgencyClosingContext(c,c.task.id,'2026-02')
  await server(dev);await server(production,true);fs.mkdirSync('output/playwright',{recursive:true});browser=await chromium.launch({headless:true})
  const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true})
  await context.addInitScript(f=>{
    const companies=f.initial.current.companies.map(c=>({id:c.company_id,code:c.company_code,name:c.company_name,accounting_system:'small_enterprise',tax_type:'small',is_active:1,is_deleted:0,enable_year:2026,enable_month:1}))
    localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:'good',periodId:'good-feb'}));sessionStorage.setItem('auth_token',crypto.randomUUID());window.__closingStage='initial';window.__closingUnexpected=[];window.__closingDone=[];window.__closingExportJobs=[]
    const current=()=>{const c=structuredClone(f[window.__closingStage]);if(window.__closingStale){c.current.fingerprint='b'.repeat(64);c.current.companies[0].source_fingerprint='c'.repeat(64);c.current.companies[0].checks[0].detail='本次来源已变化';c.fresh=false}if(window.__closingLong)for(const r of c.current.companies){r.company_name+='长名称'.repeat(80);for(const v of r.checks)v.detail+='W'.repeat(300)}if(window.__closingLong&&c.snapshot){c.current.fingerprint='d'.repeat(64);c.fresh=false}return c}
    window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
      if(command==='get_companies')return companies
      if(['get_accounting_periods','ensure_periods'].includes(command))return [2,3].map(month=>({id:args.companyId+(month===2?'-feb':'-mar'),company_id:args.companyId,period_year:2026,period_month:month,start_date:month===2?'2026-02-01':'2026-03-01',end_date:month===2?'2026-02-28':'2026-03-31',status:'open',closed_at:null,closed_by:null,created_at:'2026-02-01',updated_at:'2026-02-01'}))
      if(command==='get_voucher_words')return[]
      if(command==='get_agency_batch_tasks')return args.period==='2026-02'?[current().task,...(window.__closingHasNext?[f.next_initial.task]:[])]:[]
      if(command==='get_agency_operation_overview')return{service_contracts:0,expiring_contracts:0,receivable_amount:0,arrears_amount:0,pending_collaboration:0,overdue_collaboration:0,open_tickets:0,blocked_tickets:0}
      if(command==='get_agency_closing_precheck'){
        if(window.__closingReadFail)throw Error('实际预检来源读取失败')
        const c=window.__closingHasNext&&args.taskId===f.next_initial.task.id?structuredClone(f.next_initial):current();if(window.__closingRunning)c.running=true;if(window.__closingBadRead)c.current.task_id='foreign';if(window.__closingDelayRead){window.__closingDelayRead=false;await new Promise(r=>window.__closingReleaseRead=r);window.__closingDone.push('read')}return c
      }
      if(command==='get_agency_batch_task_items')return current().results
      if(command==='create_agency_batch_tasks'){window.__closingHasNext=true;return{created:1,skipped:0}}
      if(['run_agency_batch_task_precheck','review_agency_batch_task','run_agency_batch_task'].includes(command)){
        if(window.__closingWriteFail)throw Error('实际事务重验失败，已回滚，请重新预检')
        const partial=window.__closingStage.startsWith('partial_')
        if(command==='review_agency_batch_task'&&args.input.decision==='approved'){
          const passing=current().snapshot.report.companies.filter(c=>c.can_close).map(c=>c.company_id),ids=args.input.approved_company_ids??passing
          if(!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!passing.includes(id)))throw Error('审批范围包含空、重复或阻断企业')
          if(partial&&JSON.stringify([...ids].sort())!==JSON.stringify(f.partial_approved.results.filter(r=>r.status==='prechecked').map(r=>r.company_id).sort()))throw Error('勾选范围不符合原生部分审批夹具')
        }
        const next=partial?(command==='review_agency_batch_task'?'partial_approved':'partial_completed'):command==='run_agency_batch_task_precheck'?'checked':command==='review_agency_batch_task'?'approved':args.input.resume?'resumed':'completed';window.__closingStage=next;const task=structuredClone(f[next].task);if(window.__closingBadReceipt)task.period='foreign';return task
      }
      if(command==='get_export_jobs')return window.__closingExportJobs
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if(command==='create_export_job'){const job={...args.input,id:crypto.randomUUID(),operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:new Date().toISOString(),expires_at:null};window.__closingExportJobs.unshift(job);return job}
      window.__closingUnexpected.push(command);throw Error('Unexpected agency closing IPC '+command)
    }}
  },fixture)
  const page=await context.newPage(),errors=[],external=[];page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message))
  await context.route('**/*',route=>{const u=new URL(route.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==new URL(dev).origin){external.push(u.origin);return route.abort()}return route.continue()})
  await page.route('**/__agency-closing-test',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import{injectIntoGlobalHook}from"/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>t=>t;const{useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"agency-reviewer",username:"ui-reviewer",realName:"界面验收",role:"admin",permissions:[]}});history.replaceState(null,"","/agency/batch-ops");await import("/src/main.tsx");</script></body></html>'}))
  await page.goto(dev+'/__agency-closing-test');await page.getByLabel('机构批量账期',{exact:true}).fill('2026-02');await page.getByRole('button',{name:'批量结账',exact:true}).click()
  const root=page.getByRole('region',{name:'逐企业结账财务预检',exact:true}),dialog=page.getByRole('dialog'),button=name=>root.getByRole('button',{name,exact:true}),flag=(key,value)=>page.evaluate(([k,v])=>window[k]=v,[key,value]),refresh=()=>button('刷新结账财务预检').click(),close=()=>dialog.getByRole('button',{name:'关闭窗口',exact:true}).click()
  const audit=async(label,modal=false)=>{for(const theme of['light','dark'])for(const width of[1440,1024,390]){await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+' page overflow');assert.equal(await(modal?dialog:root).evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+' local overflow');const aa=await new AxeBuilder({page}).include(modal?'dialog[open]':'[aria-label="逐企业结账财务预检"]').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(aa.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],label+' AA');if(theme==='dark'){assert.deepEqual(await(modal?dialog:root).evaluate(n=>[n,...n.querySelectorAll('*')].filter(e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);return r.width*r.height>10000&&c&&c.slice(1).every(v=>Number(v)>190)}).map(e=>e.tagName)),[],label+' bright surface');if([1440,390].includes(width)&&['checked','confirmation','completed','unknown'].includes(label))await page.screenshot({path:`output/playwright/agency-closing-${label}-${width}.png`,fullPage:true})}scenes++}await page.setViewportSize({width:1440,height:1000})}
  const stage=async value=>{await flag('__closingStage',value);await refresh();await expect(root.getByRole('article')).not.toHaveCount(0)}
  const confirm=async name=>{const b=dialog.getByRole('button',{name,exact:true});await expect(b).toBeDisabled();await dialog.getByRole('checkbox').check();await expect(b).toBeEnabled();await b.click();await expect(dialog).toHaveCount(0)}
  try{await expect(button('执行财务预检')).toBeEnabled()}catch(error){console.error((await root.innerText()).slice(0,5000));await page.screenshot({path:'output/playwright/agency-closing-initial-failure.png',fullPage:true});throw error}await expect(button('审批通过')).toBeDisabled();await audit('initial')
  await button('执行财务预检').click();await expect(root.getByText('第 1 版',{exact:true})).toBeVisible();await audit('checked')
  await button('审批通过').click();await audit('confirmation',true);await expect(dialog).toContainText('纳入1户，跳过2户');await confirm('确认审批通过');await expect(button('执行已审批结账')).toBeEnabled();await audit('approved')
  await button('执行已审批结账').click();await confirm('确认逐户结账');await expect(root.getByRole('article',{name:'结账通过企业结账检查',exact:true})).toContainText('该次执行已结账');await audit('completed')
  const download=page.waitForEvent('download');await button('导出Excel').click();const xlsx='output/playwright/agency-closing-saved.xlsx';await(await download).saveAs(xlsx);downloads++
  const sheet=(await readXlsxFile(xlsx))[0].data,rows=sheet.filter(r=>['结账通过企业','草稿待处理企业','未建账期企业'].includes(r[0]));assert.equal(rows.length,21);assert.deepEqual(rows.find(r=>r[0]==='未建账期企业').slice(7,10),[null,null,null]);assert.equal(rows.find(r=>r[0]==='结账通过企业')[14],'completed');assert.ok(rows.filter(r=>r[0]!=='结账通过企业').every(r=>r[14]==='blocked'));assert.deepEqual(rows.find(r=>r[0]==='结账通过企业'&&r[5]==='外币期末完整性').slice(7,10),[0,0,0])
  await button('规则与日志').click();await expect(dialog.getByText('本户结账完成',{exact:true})).toBeVisible();await audit('logs',true);await close()
  const meta=sheet.find(r=>r[0]==='编制单位');assert.equal(meta[1],'机构（名称未登记）');assert.equal(meta[3],'2026-02');assert.ok((await page.evaluate(()=>window.__closingExportJobs)).every(j=>j.scope_kind==='agency'&&j.company_id===null))
  await stage('interrupted');await expect(button('核对并继续未完成企业')).toBeEnabled();await audit('interrupted');await page.screenshot({path:'output/playwright/agency-closing-interrupted-1440.png',fullPage:true})
  await flag('__closingRunning',true);await refresh();await expect(button('核对并继续未完成企业')).toBeDisabled();await expect(root).toContainText('本进程正在执行此任务');await audit('running');await flag('__closingRunning',false);await refresh()
  await button('核对并继续未完成企业').click();await expect(dialog).toContainText('待续办1户，已提交1户不重复');await expect(dialog).toContainText('此前已提交，本次不重复');await audit('resume-confirmation',true);await page.screenshot({path:'output/playwright/agency-closing-resume-confirmation-1440.png',fullPage:true});await confirm('确认核对并续办');await expect(root.getByText('该次执行已结账',{exact:true})).toHaveCount(2);await audit('resumed')
  await stage('approved');await flag('__closingStale',true);await refresh();await expect(button('执行已审批结账')).toBeDisabled();await audit('stale');await flag('__closingStale',false)
  await stage('unknown');await expect(root).toContainText('来源 未取数 · 目标 未取数 · 差额 未取数');await expect(button('审批通过')).toBeDisabled();await audit('unknown')
  const unknownDownload=page.waitForEvent('download');await button('导出Excel').click();const unknownPath='output/playwright/agency-closing-unknown.xlsx';await(await unknownDownload).saveAs(unknownPath);downloads++
  const unknownSheet=(await readXlsxFile(unknownPath))[0].data;assert.deepEqual(unknownSheet.find(r=>r[0]==='结账通过企业'&&r[5]==='外币期末完整性').slice(7,10),[null,null,null])
  await stage('checked');await flag('__closingWriteFail',true);await button('审批通过').click();await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'确认审批通过',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('已回滚');await expect(dialog.getByRole('button',{name:'确认审批通过',exact:true})).toBeDisabled();await audit('failure',true);await close();await flag('__closingWriteFail',false);await refresh()
  await stage('initial');await flag('__closingBadReceipt',true);await button('执行财务预检').click();await expect(root.getByRole('alert')).toContainText('回读');await expect(button('审批通过')).toBeDisabled();await flag('__closingBadReceipt',false);await refresh()
  await page.evaluate(async()=>{const{useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(s=>({user:{...s.user,role:'viewer'}}))});await expect(button('审批通过')).toBeDisabled();await expect(button('重新预检')).toBeDisabled();await audit('viewer');await page.evaluate(async()=>{const{useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(s=>({user:{...s.user,role:'admin'}}))})
  await flag('__closingLong',true);await refresh();await audit('long');await flag('__closingLong',false)
  await flag('__closingBadRead',true);await refresh();await expect(root.getByRole('alert')).toContainText('范围');await expect(button('执行已审批结账')).toBeDisabled();await flag('__closingBadRead',false)
  await flag('__closingReadFail',true);await refresh();await expect(root.getByRole('alert')).toContainText('实际预检来源读取失败');await audit('read-failure');await flag('__closingReadFail',false);await refresh()
  await flag('__closingDelayRead',true);await refresh();await expect.poll(()=>page.evaluate(()=>typeof window.__closingReleaseRead)).toBe('function');await page.getByLabel('机构批量账期',{exact:true}).fill('2026-03');await expect(root).toContainText('2026-03');await page.evaluate(()=>window.__closingReleaseRead());await expect.poll(()=>page.evaluate(()=>window.__closingDone.includes('read'))).toBe(true);await expect(root.getByRole('article')).toHaveCount(0)
  await flag('__closingStage','completed');await page.getByLabel('机构批量账期',{exact:true}).fill('2026-02');await expect(button('新建结账任务')).toBeEnabled();await button('新建结账任务').click();await expect(root.getByRole('combobox',{name:'结账任务',exact:true})).toHaveValue(fixture.next_initial.task.id);await expect(button('执行财务预检')).toBeEnabled();await expect(button('审批通过')).toBeDisabled();await audit('new-after-partial')
  await flag('__closingHasNext',false);await stage('partial_checked')
  const included=root.getByRole('checkbox',{name:'纳入本批结账 结账通过企业',exact:true}),excluded=root.getByRole('checkbox',{name:'纳入本批结账 草稿待处理企业',exact:true})
  await expect(included).toBeChecked();await expect(excluded).toBeChecked();await expect(root.getByRole('checkbox',{name:/未建账期企业/})).toHaveCount(0)
  await included.uncheck();await excluded.uncheck();await expect(button('审批通过')).toBeDisabled();await expect(root).toContainText('至少勾选一户')
  await included.check();await button('审批通过').click();await expect(dialog).toContainText('纳入1户，审批排除1户，预检阻断跳过1户');await expect(dialog).toContainText('草稿待处理企业 · 审批排除不结账')
  const reviewDirectory='output/playwright/p3c-review';fs.mkdirSync(reviewDirectory,{recursive:true});const screenshots=[]
  for(const theme of ['light','dark']){
    await page.setViewportSize({width:1440,height:900});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);assert.equal(await dialog.evaluate(n=>n.scrollWidth>n.clientWidth+1),false)
    const aa=await new AxeBuilder({page}).include('dialog[open]').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(aa.violations,[])
    const file=`${reviewDirectory}/agency-closing-select-${theme}.png`;await page.screenshot({path:file,animations:'disabled'});const bytes=fs.readFileSync(file);assert.equal(bytes.readUInt32BE(16),1440);assert.equal(bytes.readUInt32BE(20),900);screenshots.push(file)
  }
  await audit('partial-confirmation',true);await confirm('确认审批通过');await expect(root).toContainText('审批时已排除，本次不结账');await audit('partial-approved')
  await button('执行已审批结账').click();await expect(dialog).toContainText('审批排除不结账');await confirm('确认逐户结账');await expect(root.getByText('该次执行已结账',{exact:true})).toHaveCount(1);await expect(root.getByText('审批时已排除，本次不结账',{exact:true})).toHaveCount(1);await audit('partial-completed')
  const partialDownload=page.waitForEvent('download');await button('导出Excel').click();const partialXlsx='output/playwright/agency-closing-partial.xlsx';await(await partialDownload).saveAs(partialXlsx);downloads++
  const partialSheet=(await readXlsxFile(partialXlsx))[0].data;assert.ok(partialSheet.filter(row=>row[0]==='草稿待处理企业').every(row=>row[14]==='excluded'))
  fs.writeFileSync(reviewDirectory+'/agency-report.json',JSON.stringify({screenshots,viewport:{width:1440,height:900},nativeLifecycleFixture:true,partialApproval:true,excludedExport:true,realDatabaseWrites:false,sourceModuleInjection:true},null,2)+'\n')
  assert.deepEqual(await page.evaluate(()=>window.__closingUnexpected),[]);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await context.close()
  const compiled=await browser.newContext({viewport:{width:1440,height:1000}});await compiled.addInitScript(f=>{if(localStorage.getItem('__agency-closing-seeded'))return;localStorage.setItem('__agency-closing-seeded','1');localStorage.setItem('accounting-preview-companies-v1',JSON.stringify([{id:'good',code:'G',name:'结账预览企业',accounting_system:'small_enterprise',is_active:1,is_deleted:0}]));localStorage.setItem('accounting-preview-periods-v1',JSON.stringify([{id:'good-feb',company_id:'good',period_year:2026,period_month:2,start_date:'2026-02-01',end_date:'2026-02-28',status:'open'}]));localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:'good',periodId:'good-feb'}));localStorage.setItem('accounting-agency-batch-period-v1','2026-02');localStorage.setItem('accounting-preview-agency-data-v1',JSON.stringify({batchTasks:[{...f.initial.task,id:'preview-close'}],batchTaskItems:[]}))},fixture)
  const prod=await compiled.newPage();for(const theme of['light','dark'])for(const width of[1440,390]){await prod.setViewportSize({width,height:1000});await prod.emulateMedia({colorScheme:theme});for(const reload of[false,true]){if(reload)await prod.reload();else await prod.goto(production+'/agency/batch-ops');await prod.getByRole('button',{name:'批量结账',exact:true}).click();const r=prod.getByRole('region',{name:'逐企业结账财务预检',exact:true});await expect(r.getByRole('alert')).toContainText('浏览器预览缺少完整原生账簿');await expect(r.getByRole('button',{name:'新建结账任务',exact:true})).toBeDisabled();await expect(r.getByRole('button',{name:'执行财务预检',exact:true})).toBeDisabled();assert.equal(await prod.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);scenes++}}await compiled.close()
  console.log(JSON.stringify({result:'passed',scenes,xlsxDownloads:downloads,nativeLifecycleFixture:true,sourceModuleInjectionForProduction:false,nativeIpcForProduction:false,runtimeErrors:errors,externalRequests:external.length,buildHash:createHash('sha256').update(fs.readFileSync('dist/index.html')).digest('hex').slice(0,16)}))
}finally{await browser?.close();for(const child of servers)await stopProcessTree(child)}
