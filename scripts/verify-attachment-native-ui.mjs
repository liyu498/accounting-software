import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {jsPDF} from 'jspdf'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'
import {startNativeExportGateway,attachNativeExportGateway} from './export-native-gateway.mjs'

const base=process.env.ATTACHMENT_NATIVE_URL||'http://127.0.0.1:1501'
let gateway,server,browser,page,scenes=0,delayAssociation=false,releaseAssociation,associationCommitted
const associationCommit=new Promise(resolve=>{associationCommitted=resolve})
try{
  try{assert.ok((await fetch(base)).ok)}catch{const url=new URL(base);server=spawnNpm(['run','preview','--','--host',url.hostname,'--port',url.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'});let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,200))}assert.ok(ready)}
  gateway=await startNativeExportGateway();await gateway.request('test_seed_attachment_entities')
  const native=(command,args={})=>gateway.request(command,{...args,authToken:gateway.info.token})
  const before=await gateway.request('test_attachment_summary')
  const pdf=new jsPDF();pdf.setFillColor(31,101,167);pdf.rect(20,20,80,30,'F');pdf.text('Native attachment evidence',20,70)
  const bytes=Buffer.from(pdf.output('arraybuffer')),sha=createHash('sha256').update(bytes).digest('hex')
  browser=await chromium.launch({headless:true});const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'Asia/Shanghai'});await attachNativeExportGateway(context,{...gateway,request:async(command,args)=>{const value=await gateway.request(command,args);if(command==='associate_attachment_original'&&delayAssociation){delayAssociation=false;await new Promise(resolve=>{releaseAssociation=resolve;associationCommitted()})}return value}})
  page=await context.newPage();page.setDefaultTimeout(20000);const errors=[],external=[];page.on('pageerror',e=>errors.push(e.message))
  const pdfRequests=[];page.on('request',request=>{const pathname=new URL(request.url()).pathname;if(/\/(?:pdfjs-vendor-[^/]+\.js|pdf\.worker[^/]*)$/.test(pathname))pdfRequests.push(pathname)})
  await context.route('**/*',r=>{const u=new URL(r.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==base){external.push(u.origin);return r.abort()}return r.continue()})
  await page.goto(base+'/attachments');const root=page.getByRole('region',{name:'附件原件台账',exact:true}),dialog=page.getByRole('dialog')
  const action=(label,id)=>root.getByRole('button',{name:label+' '+id,exact:true}),close=()=>dialog.getByRole('button',{name:'关闭窗口',exact:true}).click()
  const audit=async(label,modal=false)=>{
    for(const theme of ['light','dark'])for(const width of [1440,1024,390]){
      await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+' page overflow');assert.equal(await(modal?dialog:root).evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+' local overflow')
      const aa=await new AxeBuilder({page}).include(modal?'dialog[open]':'section[aria-label="附件原件台账"]').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(aa.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],label+' AA');scenes++
    }
    await page.setViewportSize({width:1440,height:1000})
  }
  await expect(root).toContainText('显示 1-1 / 1 条');await audit('native legacy')
  await root.getByLabel('新附件归档来源',{exact:true}).selectOption('vouchers');await root.getByLabel('选择附件原文件',{exact:true}).setInputFiles({name:'native.pdf',mimeType:'application/pdf',buffer:bytes})
  await expect(root.getByText('已归档 1 份附件原件，待关联实际单据。',{exact:true})).toBeVisible()
  let rows=await native('get_attachment_records',{companyId:'a',period:null});let row=rows.find(r=>r.record.file_name==='native.pdf');assert.ok(row);assert.equal(row.original_sha256,sha);assert.equal(row.record.operator,'实际调汇复核人 (reval-reviewer)')
  await action('查看附件登记',row.record.id).click();await expect(dialog).toContainText(sha);assert.equal(await dialog.locator('input,select,textarea').count(),0);await audit('native readonly definition',true);await close()
  assert.deepEqual(pdfRequests,[],'PDF engine loaded before opening an original preview')
  await action('预览附件原件',row.record.id).click();await expect(dialog.locator('canvas')).toBeVisible();assert.ok(await dialog.locator('canvas').evaluate(c=>{const p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<p.length;i+=4)if(p[i+2]>p[i]+30)n++;return n>100}));await audit('native actual PDF',true);await close()
  assert.ok(pdfRequests.some(url=>url.includes('pdfjs-vendor-')),'Actual PDF engine chunk was not loaded');assert.ok(pdfRequests.some(url=>url.includes('pdf.worker')),'Actual local PDF worker was not loaded')
  await page.evaluate(()=>{const invoke=window.__TAURI_INTERNALS__.invoke;window.__TAURI_INTERNALS__.invoke=async(command,args)=>{const value=await invoke(command,args);if(command==='associate_attachment_original')window.__associationReplySeen=true;return value}})
  await action('关联实际单据',row.record.id).click();await dialog.getByLabel('搜索实际关联单据',{exact:true}).fill('记-1');await dialog.getByRole('radio',{name:'选择单据 attachment-source',exact:true}).check();delayAssociation=true;await dialog.getByRole('button',{name:'保存关联',exact:true}).click();await associationCommit
  await expect(dialog.getByLabel('附件关联单据类型',{exact:true})).toBeDisabled();await expect(dialog.getByLabel('搜索实际关联单据',{exact:true})).toBeDisabled()
  // Preserve the external scope-switch simulation while the modal write is pending.
  await page.evaluate(()=>{const header=[...document.querySelectorAll('button')].find(n=>n.textContent.includes('A · 原件联调企业甲'));if(!header)throw Error('Actual company selector not found');header.click()})
  await page.evaluate(()=>{const next=[...document.querySelectorAll('[role="listbox"][aria-label="客户账套列表"] [role="option"]')].find(n=>n.textContent.includes('原件联调企业乙'));if(!next)throw Error('Actual company switch option not found');next.click()})
  await expect(root).toContainText('原件联调企业乙');await expect(dialog).toHaveCount(0);releaseAssociation();await page.waitForFunction(()=>window.__associationReplySeen===true);await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await expect(root).toContainText('当前筛选没有附件记录。')
  await expect(root.getByText('附件已关联到实际单据，原件及财务数据保持不变。',{exact:true})).toHaveCount(0)
  await page.getByRole('button',{name:'B · 原件联调企业乙',exact:true}).click();await page.getByRole('listbox',{name:'客户账套列表',exact:true}).getByRole('option').filter({hasText:'原件联调企业甲'}).click();await expect(root).toContainText('记-1');assert.equal((await native('get_attachment_records',{companyId:'a',period:null})).find(r=>r.record.id===row.record.id).entity_id,'attachment-source');assert.equal((await native('get_attachment_records',{companyId:'b',period:null})).length,0)
  await native('copy_attachment_associations',{companyId:'a',period:'2026-12',sourceVoucherId:'attachment-source',targetVoucherId:'attachment-target'});await root.getByRole('button',{name:'刷新附件记录',exact:true}).click();await expect(root).toContainText('显示 1-3 / 3 条')
  const summary=await gateway.request('test_attachment_summary');assert.equal(summary.contents,1);assert.equal(summary.links,2);assert.equal(summary.vouchers,before.vouchers);assert.equal(summary.total_debit,before.total_debit)
  const copyPath=path.join(gateway.info.directory,'native-copy.pdf');await page.evaluate(p=>window.__nativeSaveChoice=p,copyPath);await action('另存附件原件',row.record.id).click();await expect(root).toContainText('已发起保存副本');assert.equal(createHash('sha256').update(fs.readFileSync(copyPath)).digest('hex'),sha)
  await action('另存附件原件',row.record.id).click();await expect(root.getByRole('alert')).toContainText('不会覆盖已有文件');assert.equal(createHash('sha256').update(fs.readFileSync(copyPath)).digest('hex'),sha)
  await page.evaluate(()=>window.__nativeSaveChoice=null);await action('另存附件原件',row.record.id).click();await expect(root).toContainText('已取消另存')
  await page.reload();await expect(root).toContainText('显示 1-3 / 3 条');await audit('native scope reload')
  await gateway.request('test_set_role',{role:'viewer'});await page.reload();await expect(root).toContainText('显示 1-2 / 2 条');await expect(root.getByRole('button',{name:'归档附件',exact:true})).toBeDisabled();await expect(action('删除本条原件',row.record.id)).toBeDisabled();await expect(action('另存附件原件',row.record.id)).toBeDisabled();await audit('actual native readonly role')
  await assert.rejects(native('get_attachment_records',{companyId:'b',period:null}),/无权访问/)
  await gateway.request('test_set_role',{role:'admin'});await page.reload();await expect(root).toContainText('显示 1-3 / 3 条');await action('删除本条原件',row.record.id).click();await dialog.getByLabel('确认删除本条原件',{exact:true}).check();await dialog.getByRole('button',{name:'删除本条原件',exact:true}).click();await expect(dialog).toHaveCount(0);assert.equal(createHash('sha256').update(fs.readFileSync(copyPath)).digest('hex'),sha)
  rows=await native('get_attachment_records',{companyId:'a',period:null});const copied=rows.find(r=>r.entity_id==='attachment-target');assert.ok(copied);await native('verify_attachment_original',{recordId:copied.record.id,expectedSha256:sha})
  await root.getByRole('button',{name:'规则与日志',exact:true}).click();await expect(dialog).toContainText('删除本条附件原件');await audit('native actual audit',true);await close()
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log(JSON.stringify({scenes,actualNativeHandlers:true,privateSQLite:true,originalSHA256:sha,pdfCanvasVerified:true,saveCopyVerified:true,noOverwrite:true,scopeAndRoleVerified:true,lateAssociationReplyIsolated:true,noFinancialChanges:true,installedProtocol:false,externalRequests:0,pageErrors:0}))
  await context.close()
}catch(error){if(page){fs.mkdirSync('output/playwright',{recursive:true});await page.screenshot({path:'output/playwright/attachment-native-failure.png',fullPage:true}).catch(()=>{});console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-2200))}throw error}finally{releaseAssociation?.();await browser?.close();try{await gateway?.stop()}finally{await stopProcessTree(server)}}
