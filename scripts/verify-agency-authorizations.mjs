import assert from 'node:assert/strict'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {chromium,expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'
const base='http://127.0.0.1:1494',production='http://127.0.0.1:1495',servers=[]
let browser,scenes=0,downloads=0,compiledChecks=0
async function server(url,preview=false){try{if((await fetch(url)).ok)return}catch{}const u=new URL(url),child=spawnNpm(['run',preview?'preview':'dev','--','--host',u.hostname,'--port',u.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'});servers.push(child);for(let i=0;i<100;i++){try{if((await fetch(url)).ok)return}catch{}await new Promise(r=>setTimeout(r,200))}throw Error('Server did not start '+url)}
try{
  fs.mkdirSync('tmp',{recursive:true});fs.mkdirSync('output/playwright',{recursive:true})
  const target=process.cwd()+'/tmp/agency-authorization-native.json'
  execFileSync('cargo',['test','--offline','--manifest-path','src-tauri/Cargo.toml','adapter_metadata','--','--test-threads=2'],{env:{...process.env,AGENCY_AUTHORIZATION_UI_FIXTURE_PATH:target},stdio:'pipe'})
  const fixture=JSON.parse(fs.readFileSync(target,'utf8'));assert.equal(fixture.updated.region,'上海');assert.equal(fixture.created.last_checked_at,null);assert.equal(fixture.logs.length,2)
  await server(base);if(process.env.AGENCY_AUTHORIZATION_SKIP_PRODUCTION!=='1')await server(production,true)
  browser=await chromium.launch({headless:true});const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true})
  await context.addInitScript(f=>{
    if(localStorage.getItem('__authorization-seeded'))return;localStorage.setItem('__authorization-seeded','1')
    localStorage.setItem('accounting-preview-companies-v1',JSON.stringify(f.companies))
    localStorage.setItem('accounting-preview-agency-data-v1',JSON.stringify({authorizations:[]}))
  },fixture)
  const page=await context.newPage(),errors=[],external=[];page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message))
  await context.route('**/*',route=>{const u=new URL(route.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==new URL(base).origin){external.push(u.origin);return route.abort()}return route.continue()})
  await page.goto(base+'/agency/authorizations')
  const root=page.getByRole('region',{name:'机构授权登记',exact:true}),dialog=page.getByRole('dialog'),button=name=>root.getByRole('button',{name,exact:true}),refresh=()=>button('刷新授权记录').click(),close=()=>dialog.getByRole('button',{name:'关闭窗口',exact:true}).click()
  const audit=async(label,modal=false)=>{
    for(const theme of['light','dark'])for(const width of[1440,1024,390]){
      await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+' page overflow');assert.equal(await(modal?dialog:root).evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+' local overflow')
      const aa=await new AxeBuilder({page}).include(modal?'dialog[open]':'main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(aa.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],label+' AA')
      if(theme==='dark'){assert.deepEqual(await(modal?dialog:root).evaluate(n=>[n,...n.querySelectorAll('*')].filter(e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);return r.width*r.height>10000&&c&&c.slice(1).every(v=>Number(v)>190)}).map(e=>e.tagName)),[],label+' bright surface');if([1440,390].includes(width)&&['register','detail','editor','failure','legacy'].includes(label))await page.screenshot({path:`output/playwright/agency-authorization-${label}-${width}.png`,fullPage:true})}scenes++
    }await page.setViewportSize({width:1440,height:1000})
  }
  const records=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('accounting-preview-agency-data-v1')).authorizations),editButton=async()=>button('编辑授权 '+(await records())[0].id).filter({visible:true})
  const confirm=async()=>{const save=dialog.getByRole('button',{name:'保存授权登记',exact:true});await expect(save).toBeDisabled();await dialog.getByRole('checkbox').check();await save.click();await expect(dialog).toHaveCount(0)}
  await expect(page.getByRole('heading',{name:'授权登记与状态',exact:true})).toBeVisible({timeout:3000})
  await expect(root).toContainText('当前范围没有授权登记');await audit('empty')
  await button('新增授权登记').click();await dialog.getByLabel('登记企业',{exact:true}).selectOption('a');await dialog.getByLabel('登记授权类型',{exact:true}).selectOption('bank');await dialog.getByLabel('登记渠道编码',{exact:true}).fill('bank-local');await dialog.getByLabel('登记状态',{exact:true}).selectOption('configured');await dialog.getByLabel('登记账号掩码',{exact:true}).fill('****1234');await dialog.getByLabel('登记能力范围',{exact:true}).fill('流水导入');await audit('editor',true);await confirm();await audit('register')
  const[created]=await records();assert.equal(created.last_checked_at,null);assert.equal(created.auth_status,'configured');assert.equal(created.account_mask,fixture.created.account_mask)
  await button('查看授权 '+created.id).filter({visible:true}).click();await expect(dialog.locator('input,textarea,select')).toHaveCount(0);await expect(dialog).toContainText('流水导入');await audit('detail',true);await close()
  await(await editButton()).click();for(const label of['登记企业','登记授权类型','登记渠道编码'])await expect(dialog.getByLabel(label,{exact:true})).toBeDisabled();await dialog.getByLabel('登记地区',{exact:true}).fill('上海');await confirm();assert.equal((await records())[0].region,fixture.updated.region)
  const download=page.waitForEvent('download');await button('导出Excel').click();const xlsx='output/playwright/agency-authorization-register.xlsx';await(await download).saveAs(xlsx);downloads++
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('accounting_export_jobs_v1')??'[]').at(0)?.scopeKind)).toBe('agency')
  const jobs=await page.evaluate(()=>JSON.parse(localStorage.getItem('accounting_export_jobs_v1')));assert.equal(jobs[0].companyId,null)
  const sheet=(await readXlsxFile(xlsx))[0].data,row=sheet.find(r=>r[2]==='bank-local');assert.equal(row[3],'上海');assert.equal(row[6],'****1234');assert.equal(row[9],null);const meta=sheet.find(r=>r[0]==='编制单位');assert.equal(meta[1],'机构（名称未登记）');assert.equal(meta[3],'不限账期')
  await button('规则与日志').click();await expect(dialog.getByText('维护接口授权元数据',{exact:true})).toHaveCount(2);await audit('logs',true);await close()
  await(await editButton()).click();await page.evaluate(()=>{const k='accounting-preview-agency-data-v1',v=JSON.parse(localStorage.getItem(k));v.authorizations[0].region='另一个窗口';localStorage.setItem(k,JSON.stringify(v))});await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'保存授权登记',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('原定义已变化');await expect(dialog.getByRole('button',{name:'保存授权登记',exact:true})).toBeDisabled();await audit('failure',true);await dialog.getByRole('button',{name:'核对实际记录',exact:true}).click();await expect(dialog).toHaveCount(0);assert.equal((await records())[0].region,'另一个窗口')
  await page.evaluate(()=>{const k='accounting-preview-agency-data-v1',v=JSON.parse(localStorage.getItem(k));v.authorizations[0].account_mask='legacy-unmasked-value';localStorage.setItem(k,JSON.stringify(v))});await refresh();await expect(root).toContainText('历史账号未脱敏，已隐藏');assert.ok(!(await root.innerText()).includes('legacy-unmasked-value'));await audit('legacy')
  const legacyDownload=page.waitForEvent('download');await button('导出Excel').click();const legacyPath='output/playwright/agency-authorization-legacy.xlsx';await(await legacyDownload).saveAs(legacyPath);downloads++;assert.ok(!JSON.stringify(await readXlsxFile(legacyPath)).includes('legacy-unmasked-value'))
  await(await editButton()).click();await expect(dialog.getByLabel('登记账号掩码',{exact:true})).toHaveValue('');await dialog.getByLabel('登记账号掩码',{exact:true}).fill('****5678');await confirm()
  await page.evaluate(()=>{const k='accounting-preview-agency-data-v1',v=JSON.parse(localStorage.getItem(k));v.authorizations[0].auth_status='authorized';v.authorizations[0].last_checked_at='2026-12-10T12:00:00Z';localStorage.setItem(k,JSON.stringify(v))});await refresh();await expect(await editButton()).toBeDisabled();await audit('verified-readonly')
  await page.evaluate(()=>{window.__savedAuthorizationStorage=localStorage.getItem('accounting-preview-agency-data-v1');localStorage.setItem('accounting-preview-agency-data-v1','{broken')});await refresh();await expect(root.getByRole('alert')).toBeVisible();await expect(button('新增授权登记')).toBeDisabled();await audit('read-failure');await page.evaluate(()=>localStorage.setItem('accounting-preview-agency-data-v1',window.__savedAuthorizationStorage));await refresh()
  await page.evaluate(()=>{const k='accounting-preview-agency-data-v1',v=JSON.parse(localStorage.getItem(k)),row=v.authorizations[0];v.authorizations=Array.from({length:23},(_,i)=>({...row,id:'page-'+i,adapter_code:'bank-local-'+i,capability_scope:'W'.repeat(300)}));localStorage.setItem(k,JSON.stringify(v))});await refresh();await expect(button('下一页')).toBeEnabled();await button('下一页').click();await expect(root).toContainText('显示 21-23 / 23 条');await root.getByLabel('搜索授权登记',{exact:true}).fill('bank-local-22');await expect(root).toContainText('显示 1-1 / 1 条');await root.getByLabel('搜索授权登记',{exact:true}).fill('');await expect(root).toContainText('显示 1-20 / 23 条');await audit('long-paginated')
  await page.evaluate(()=>{const k='accounting-preview-agency-data-v1',v=JSON.parse(localStorage.getItem(k));v.authorizations[0].expires_at=new Date(Date.now()+7*86400000).toISOString().slice(0,10);localStorage.setItem(k,JSON.stringify(v))});await refresh();await root.getByLabel('筛选授权状态',{exact:true}).selectOption('due');await expect(root).toContainText('显示 1-1 / 1 条');await audit('expiry-reminder');await root.getByLabel('筛选授权状态',{exact:true}).selectOption('')
  await page.evaluate(async()=>{const{useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(s=>({user:{...s.user,role:'viewer'}}))});await expect(button('新增授权登记')).toBeDisabled();await audit('viewer')
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await context.close()
  if(process.env.AGENCY_AUTHORIZATION_SKIP_PRODUCTION!=='1'){
    const compiled=await browser.newContext({viewport:{width:1440,height:1000}});await compiled.addInitScript(f=>{localStorage.setItem('accounting-preview-companies-v1',JSON.stringify(f.companies));localStorage.setItem('accounting-preview-agency-data-v1',JSON.stringify({authorizations:f.records,operationAuditLogs:f.logs}))},fixture)
    const prod=await compiled.newPage();for(const theme of['light','dark'])for(const width of[1440,390]){await prod.setViewportSize({width,height:1000});await prod.emulateMedia({colorScheme:theme});for(const reload of[false,true]){if(reload)await prod.reload();else await prod.goto(production+'/agency/authorizations');const r=prod.getByRole('region',{name:'机构授权登记',exact:true});await expect(r).toContainText('bank-local');await expect(r).toContainText('****1234');assert.equal(await prod.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);compiledChecks++;scenes++}}await compiled.close()
  }
  console.log(JSON.stringify({result:'passed',scenes,xlsxDownloads:downloads,compiledChecks,nativeMetadataFixture:true,sourceModuleInjectionForProduction:false,nativeIpcForProduction:false,runtimeErrors:errors,externalRequests:external.length,buildHash:createHash('sha256').update(fs.readFileSync('dist/index.html')).digest('hex').slice(0,16)}))
}finally{await browser?.close();for(const child of servers)await stopProcessTree(child)}
