import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {jsPDF} from 'jspdf'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'

const base=process.env.ATTACHMENT_UI_URL||'http://127.0.0.1:1499'
const pdf=new jsPDF();pdf.setFillColor(31,101,167);pdf.rect(20,25,80,20,'F');pdf.text('Attachment original 2026-12',20,60);pdf.addPage();pdf.text('Original page two',20,30)
const bytes=Buffer.from(pdf.output('arraybuffer')),sha=createHash('sha256').update(bytes).digest('hex')
let browser,page,server,scenes=0,downloads=0
try{
  try{assert.ok((await fetch(base)).ok)}catch{const url=new URL(base);server=spawnNpm(['run','dev','--','--host',url.hostname,'--port',url.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'});let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,200))}assert.ok(ready,'attachment test server must start')}
  browser=await chromium.launch({headless:true})
  const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true,timezoneId:'Asia/Shanghai'})
  await context.addInitScript(()=>{
    if(sessionStorage.getItem('attachment-fixture'))return
    sessionStorage.setItem('attachment-fixture','1')
    localStorage.setItem('accounting-preview-companies-v1',JSON.stringify([{id:'a',code:'A',name:'附件验收企业',is_active:1,is_deleted:0,enable_year:2026,enable_month:12,accounting_system:'small_enterprise'},{id:'b',code:'B',name:'另一附件企业',is_active:1,is_deleted:0,enable_year:2026,enable_month:12,accounting_system:'small_enterprise'}]))
    localStorage.setItem('accounting-preview-periods-v1',JSON.stringify([{id:'p',company_id:'a',period_year:2026,period_month:12,start_date:'2026-12-01',end_date:'2026-12-31',status:'open'},{id:'q',company_id:'b',period_year:2026,period_month:12,start_date:'2026-12-01',end_date:'2026-12-31',status:'open'}]))
    localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:'a',periodId:'p'}))
    localStorage.setItem('accounting-preview-vouchers-v1',JSON.stringify([{id:'v1',company_id:'a',period_id:'p',voucher_number:'记-1',status:'draft',entries:[],total_debit:12,total_credit:12,is_deleted:0},{id:'v2',company_id:'a',period_id:'p',voucher_number:'记-2',status:'draft',entries:[],total_debit:24,total_credit:24,is_deleted:0},{id:'approved',company_id:'a',period_id:'p',voucher_number:'记-3',status:'approved',entries:[],is_deleted:0}]))
    localStorage.setItem('accounting_local_attachment_records_v1',JSON.stringify([{id:'legacy',companyId:'a',period:'2026-12',sourceModule:'旧来源',fileName:'legacy.pdf',fileSize:18,fileFormat:'PDF',checksum:'old-checksum',relatedDocument:'自由编号',status:'已关联',operator:'历史录入员',createdAt:'2026-12-01 09:00:00'}]))
  })
  page=await context.newPage();page.setDefaultTimeout(15000)
  const errors=[],external=[];page.on('pageerror',e=>errors.push(e.message))
  await context.route('**/*',r=>{const u=new URL(r.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==base){external.push(u.origin);return r.abort()}return r.continue()})
  await page.goto(base+'/attachments')
  const root=page.getByRole('region',{name:'附件原件台账',exact:true}),dialog=page.getByRole('dialog')
  const close=()=>dialog.getByRole('button',{name:'关闭窗口',exact:true}).click()
  const action=(label,id)=>root.getByRole('button',{name:label+' '+id,exact:true})
  const read=store=>page.evaluate(async store=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('accounting-attachment-originals-v1',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});try{return await new Promise((resolve,reject)=>{const r=db.transaction(store).objectStore(store).getAll();r.onsuccess=()=>resolve(store==='contents'?r.result.map(v=>({...v,storedByteLength:v.bytes?.byteLength??0,bytes:null})):r.result);r.onerror=()=>reject(r.error)})}finally{db.close()}},store)
  const audit=async(label,modal=false)=>{
    for(const theme of ['light','dark'])for(const width of [1440,1024,390]){
      await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+' page overflow')
      assert.equal(await(modal?dialog:root).evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+' local overflow')
      const result=await new AxeBuilder({page}).include(modal?'dialog[open]':'section[aria-label="附件原件台账"]').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
      assert.deepEqual(result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],label+' AA')
      if(theme==='dark')assert.equal(await(modal?dialog:root).evaluate(n=>[n,...n.querySelectorAll('*')].some(e=>{if(e.matches('canvas,img,[data-original-document]'))return false;const r=e.getBoundingClientRect(),c=getComputedStyle(e).backgroundColor.match(/rgba?\(([^)]+)\)/);if(!c||r.width*r.height<30000||r.bottom<0||r.top>innerHeight)return false;const v=c[1].split(',').map(Number);return(v[3]??1)>.95&&v.slice(0,3).every(x=>x>225)})),false,label+' bright UI surface')
      scenes++
    }
    await page.setViewportSize({width:1440,height:1000})
  }
  await expect(root).toContainText('显示 1-1 / 1 条');await expect(action('预览附件原件','legacy')).toBeDisabled();await audit('legacy metadata')
  await root.getByLabel('新附件归档来源',{exact:true}).selectOption('vouchers')
  await expect(root.getByRole('button',{name:'归档附件',exact:true})).toBeEnabled()
  await root.getByLabel('选择附件原文件',{exact:true}).setInputFiles({name:'original.pdf',mimeType:'application/pdf',buffer:bytes})
  await expect(root.getByText('已归档 1 份附件原件，待关联实际单据。',{exact:true})).toBeVisible()
  let records=await read('records');assert.equal(records.length,1);const original=records[0]
  assert.equal(original.original_sha256,sha);assert.equal(original.original_state,'stored');assert.equal(original.entity_id,null)
  await audit('actual original archive')
  await action('查看附件登记',original.id).click();assert.equal(await dialog.locator('input,select,textarea').count(),0);await expect(dialog).toContainText(sha);await audit('readonly original record',true);await close()
  await action('预览附件原件',original.id).click();await expect(dialog.locator('canvas')).toBeVisible();assert.ok(await dialog.locator('canvas').evaluate(c=>{const p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let colored=0;for(let i=0;i<p.length;i+=4)if(p[i+2]>p[i]+30&&p[i+2]>p[i+1])colored++;return colored>100}),'PDF must render its actual colored content')
  await dialog.getByRole('button',{name:'下一页原件',exact:true}).click();await expect(dialog).toContainText('第 2 / 2 页');await expect(dialog.locator('canvas')).toBeVisible();await audit('actual PDF canvas',true);await close()
  await action('关联实际单据',original.id).click();await dialog.getByLabel('搜索实际关联单据',{exact:true}).fill('记-1');await dialog.getByRole('radio',{name:'选择单据 v1',exact:true}).check();await dialog.getByRole('button',{name:'保存关联',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(root).toContainText('记-1')
  const before=await page.evaluate(()=>localStorage.getItem('accounting-preview-vouchers-v1'))
  await page.evaluate(async()=>{const {copyAttachmentAssociations}=await import('/src/lib/attachmentOriginals.ts');await copyAttachmentAssociations({companyId:'a',period:'2026-12'},'v1','v2');await copyAttachmentAssociations({companyId:'a',period:'2026-12'},'v1','v2')})
  records=await read('records');assert.equal(records.length,2);assert.equal((await read('contents')).length,1);assert.equal(await page.evaluate(()=>localStorage.getItem('accounting-preview-vouchers-v1')),before)
  const download=page.waitForEvent('download');await action('另存附件原件',original.id).click();const file=await download;fs.mkdirSync('output/playwright',{recursive:true});const path='output/playwright/attachment-original.pdf';await file.saveAs(path);downloads++;assert.equal(createHash('sha256').update(fs.readFileSync(path)).digest('hex'),sha)
  await audit('real entity and shared original')
  await action('删除本条原件',original.id).click();await dialog.getByLabel('确认删除本条原件',{exact:true}).check();await dialog.getByRole('button',{name:'删除本条原件',exact:true}).click();await expect(dialog).toHaveCount(0)
  const copy=records.find(r=>r.id!==original.id);assert.equal((await read('contents'))[0].storedByteLength,bytes.length);await expect(action('另存附件原件',original.id)).toBeDisabled();await expect(action('另存附件原件',copy.id)).toBeEnabled()
  await root.getByRole('button',{name:'规则与日志',exact:true}).click();await expect(dialog).toContainText('删除本条附件原件');await audit('real attachment logs',true);await close()
  await page.reload();await expect(root).toContainText('显示 1-3 / 3 条');await expect(action('另存附件原件',copy.id)).toBeEnabled()
  const png=Buffer.from(await page.evaluate(()=>{const c=document.createElement('canvas');c.width=80;c.height=50;const x=c.getContext('2d');x.fillStyle='#1f65a7';x.fillRect(0,0,80,50);x.fillStyle='#ec4646';x.fillRect(10,10,20,20);return c.toDataURL('image/png').split(',')[1]}),'base64')
  const imageName='evidence.'+'x'.repeat(140)
  await root.getByLabel('新附件归档来源',{exact:true}).selectOption('vouchers');await root.getByLabel('选择附件原文件',{exact:true}).setInputFiles({name:imageName,mimeType:'image/png',buffer:png});await expect(root).toContainText('显示 1-4 / 4 条');await audit('unbroken original file format')
  const image=(await read('records')).find(r=>r.record.file_name===imageName);await action('预览附件原件',image.id).click();await expect(dialog.getByRole('img',{name:imageName,exact:true})).toBeVisible();assert.deepEqual(await dialog.getByRole('img',{name:imageName,exact:true}).evaluate(n=>[n.naturalWidth,n.naturalHeight]),[80,50]);await audit('actual image original',true);await close()
  await page.evaluate(async id=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('accounting-attachment-originals-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});try{const tx=db.transaction('contents','readwrite'),table=tx.objectStore('contents'),done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});const r=table.get(id);r.onsuccess=()=>{const row=r.result;row.bytes=new Uint8Array(row.bytes.byteLength).buffer;table.put(row)};await done}finally{db.close()}},copy.original_id)
  await action('核验附件原件',copy.id).click();await expect(root.getByRole('alert')).toContainText('SHA-256');await action('预览附件原件',copy.id).click();await expect(dialog.getByRole('alert')).toContainText('SHA-256');assert.equal(await dialog.locator('canvas').count(),0);await audit('damaged original rejected',true);await close()
  await page.evaluate(async()=>{const {useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(s=>({user:{...s.user,role:'viewer',permissions:[]}}))});await expect(root).toContainText('显示 1-3 / 3 条');await expect(root.getByRole('button',{name:'归档附件',exact:true})).toBeDisabled();await expect(action('删除本条原件',image.id)).toBeDisabled();await expect(action('另存附件原件',image.id)).toBeDisabled();await audit('readonly source permissions')
  await page.evaluate(()=>document.documentElement.classList.add('dark'));await page.screenshot({path:'output/playwright/attachment-originals-1440.png',fullPage:true});await page.setViewportSize({width:390,height:1000});await page.screenshot({path:'output/playwright/attachment-originals-390.png',fullPage:true})
  assert.deepEqual(errors,[]);assert.deepEqual(external,[])
  console.log(JSON.stringify({scenes,downloads,actualOriginal:true,sha256:sha,realEntityIds:true,sharedContent:true,noFinancialWrites:true,readonlyDetails:true,externalRequests:0,pageErrors:0,installedProtocol:false}))
  await context.close()
}catch(error){if(page){fs.mkdirSync('output/playwright',{recursive:true});await page.screenshot({path:'output/playwright/attachment-originals-failure.png',fullPage:true}).catch(()=>{});console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-2300))}throw error}finally{await browser?.close();await stopProcessTree(server)}
