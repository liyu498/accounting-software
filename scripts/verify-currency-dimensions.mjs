import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {chromium,expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import {currencyDimensionData} from '../tests/fixtures/currency-dimension-data.mjs'
import {accountingLayoutData} from '../tests/fixtures/accounting-layout-data.mjs'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'

const url=process.env.CURRENCY_DIMENSION_TEST_URL||'http://127.0.0.1:1502'
let browser,server,scenes=0,downloads=0
try{
  assert.ok(fs.existsSync('dist/index.html'),'Build before checking the production workflow')
  const buildHash=createHash('sha256').update(fs.readFileSync('dist/index.html')).digest('hex').slice(0,16)
  try{await fetch(url)}catch{
    const target=new URL(url);server=spawnNpm(['run','preview','--','--host',target.hostname,'--port',target.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'})
    let ready=false;for(let i=0;i<100;i++){try{if((await fetch(url)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,200))}assert.ok(ready,'Production preview did not start')
  }
  browser=await chromium.launch({headless:true});fs.mkdirSync('output/playwright',{recursive:true})
  const ctx=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true})
  const fixture=currencyDimensionData(),layout=accountingLayoutData()
  await ctx.addInitScript(({fixture,layout})=>{
    if(localStorage.getItem('__dimensionSeeded'))return
    localStorage.setItem('__dimensionSeeded','yes')
    const s=fixture.source,company={...layout.company,id:'a',code:'DIM-A'},period={...layout.period,id:'p',company_id:'a'}
    for(const[key,value]of Object.entries({
      'accounting-preview-companies-v1':[company],
      'accounting-preview-periods-v1':[period],
      'accounting-workspace-selection-v1':{companyId:'a',periodId:'p'},
      'accounting-preview-currencies-v1':s.currencies,
      'accounting-preview-account-code-data-v1':[s.control.account,{...s.control.account,code:'2001',name:'借款',account_type:'liability',normal_balance:'credit',has_auxiliary:0}],
      'accounting-preview-initial-balances-v2':[{companyId:'a',period:'2026-11',accountCode:'1002',accountName:s.control.account.name,openingDebit:100,openingCredit:0,sourceNote:'原财务期初',updatedAt:'original'},{companyId:'a',period:'2026-11',accountCode:'2001',accountName:'借款',openingDebit:0,openingCredit:100,sourceNote:'原财务期初',updatedAt:'original'}],
      'accounting-preview-currency-openings-v1':[s.parent],
      'accounting-preview-auxiliary-openings-v1':s.financial_auxiliary,
      'accounting-preview-auxiliary-archive-v1':{categories:s.categories,items:fixture.context.items.map(i=>({...i,remarks:null})),account_links:s.links,account_link_scopes:[{company_id:'a',account_code:'1002'}]},
    }))localStorage.setItem(key,JSON.stringify(value))
  },{fixture,layout})
  const page=await ctx.newPage(),errors=[],external=[];page.setDefaultTimeout(10000)
  page.on('pageerror',e=>errors.push(e.message));await ctx.route('**/*',route=>{const u=new URL(route.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==new URL(url).origin){external.push(u.origin);return route.abort()}return route.continue()})
  await page.goto(url+'/settings/initial-balances?view=foreign-dimensions&account=1002')
  const root=page.locator('main').last(),dialog=page.getByRole('dialog'),button=name=>root.getByRole('button',{name,exact:true})
  const refresh=()=>button('刷新辅助原币期初').click()
  const mutate=(key,change)=>page.evaluate(({key,source})=>{const value=JSON.parse(localStorage.getItem(key));const next=Function('value','return ('+source+')(value)')(value);localStorage.setItem(key,JSON.stringify(next))},{key,source:change.toString()})
  const audit=async(label,modal=false)=>{
    for(const theme of ['light','dark'])for(const width of [1440,1024,390]){
      await page.setViewportSize({width,height:1000});await page.evaluate(theme=>document.documentElement.classList.toggle('dark',theme==='dark'),theme)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+': document overflow')
      assert.equal(await(modal?dialog:root).evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+': local overflow')
      const result=await new AxeBuilder({page}).include(modal?'dialog[open]':'main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
      assert.deepEqual(result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],label+': accessibility')
      if(theme==='dark')assert.deepEqual(await(modal?dialog:root).evaluate(root=>[root,...root.querySelectorAll('*')].filter(n=>{const r=n.getBoundingClientRect(),rgb=getComputedStyle(n).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);return r.width*r.height>10000&&rgb&&rgb.slice(1).every(v=>Number(v)>190)}).map(n=>n.tagName)),[],label+': large bright background')
      if(!modal)await root.evaluate(n=>n.scrollTop=0)
      if(theme==='dark'&&[390,1440].includes(width)&&['joint editor','joint readonly','long source labels'].includes(label))await page.screenshot({path:`output/playwright/currency-dimensions-${label.replaceAll(' ','-')}-${width}.png`,fullPage:true})
      scenes++
    }await page.setViewportSize({width:1440,height:1000})
  }
  await expect(root.getByRole('heading',{name:'辅助原币期初',exact:true})).toBeVisible();await expect(button('登记分配')).toBeEnabled();await audit('unallocated joint source')
  const original=await page.evaluate(()=>localStorage.getItem('accounting-preview-initial-balances-v2'))
  await button('登记分配').click();await root.getByRole('textbox',{name:'分配来源',exact:true}).fill(fixture.draft.sourceNote)
  const selectItem=async(index,category,code)=>{const combo=root.getByRole('combobox',{name:`组合 ${index} ${category}`,exact:true});await combo.fill(code);await page.getByRole('option').filter({hasText:code}).click();await expect(combo).toHaveValue(new RegExp('^'+code+' · '))}
  for(const[index,c]of fixture.draft.cells.entries()){
    const n=index+1;await button('添加组合').click();await root.getByRole('combobox',{name:`组合 ${n} 币种`,exact:true}).selectOption(c.currencyId)
    await root.getByRole('spinbutton',{name:`组合 ${n} 原币净额`,exact:true}).fill(c.originalBalance);await root.getByRole('spinbutton',{name:`组合 ${n} 本币账面净额`,exact:true}).fill(c.baseBalance)
    await selectItem(n,'客户',index===2?'C2':'C1');await selectItem(n,'项目',index===2?'P2':'P1')
  }
  await expect(root.getByRole('combobox',{name:'辅助原币期初会计科目',exact:true})).toBeDisabled();await audit('joint editor')
  await selectItem(3,'项目','P1');await button('保存分配').click();await expect(root.getByRole('alert')).toContainText('辅助项目本币期初分配不一致')
  assert.equal(await page.evaluate(()=>localStorage.getItem('accounting-preview-currency-dimensions-v1')),null)
  await selectItem(3,'项目','P2');await button('保存分配').click();await expect(root.getByRole('form',{name:'辅助原币分配'})).toHaveCount(0)
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('accounting-preview-currency-dimensions-v1'))[0]);assert.equal(saved.cells.length,3);assert.equal(saved.version,1);assert.ok(saved.cells.some(c=>c.original_balance===4.123456&&c.base_balance===31.25))
  assert.equal(await page.evaluate(()=>localStorage.getItem('accounting-preview-initial-balances-v2')),original)
  await page.reload();await expect(button('原定义')).toBeEnabled();await audit('joint readonly')
  await button('原定义').click();await expect(dialog.locator('input,select,textarea')).toHaveCount(0);await expect(dialog.getByText('本机预览',{exact:true})).toBeVisible();await audit('joint source snapshot',true);await dialog.getByRole('button',{name:'关闭窗口'}).click()
  const event=page.waitForEvent('download');await button('导出Excel').click();const file='output/playwright/currency-dimensions.xlsx';await(await event).saveAs(file);downloads++
  const sheet=(await readXlsxFile(file))[0].data,row=sheet.find(r=>r[0]==='1002'&&r[2]==='USD'&&r[5]==='C2');assert.ok(row);assert.equal(row[3],4.123456);assert.equal(row[4],31.25);assert.equal(row[7],'P2')
  await button('重新核对 / 编辑').click();await mutate('accounting-preview-currency-openings-v1',v=>{v[0].version++;return v});await button('保存分配').click();await expect(root.getByRole('alert')).toContainText('来源已变化');await button('取消').click();await refresh();await expect(root.getByRole('status').filter({hasText:'来源已变化'})).toBeVisible();await expect(button('导出Excel')).toBeDisabled()
  await button('重新核对 / 编辑').click();await button('保存分配').click();await expect(button('原定义')).toBeEnabled()
  await mutate('accounting-preview-initial-balances-v2',v=>v.map(r=>({...r,openingDebit:r.openingCredit,openingCredit:r.openingDebit})))
  await mutate('accounting-preview-currency-openings-v1',v=>v.map(r=>({...r,version:r.version+1,base_currency_balance:-r.base_currency_balance,allocations:r.allocations.map(a=>({...a,original_balance:-a.original_balance,base_balance:-a.base_balance}))})))
  await mutate('accounting-preview-auxiliary-openings-v1',v=>v.map(r=>({...r,allocations:r.allocations.map(a=>({...a,openingDebit:undefined,openingCredit:undefined,opening_debit:a.opening_credit,opening_credit:a.opening_debit}))})))
  await refresh();await button('重新核对 / 编辑').click()
  for(let n=1;n<=3;n++)for(const name of ['原币净额','本币账面净额']){const field=root.getByRole('spinbutton',{name:`组合 ${n} ${name}`,exact:true});await field.fill(String(-Number(await field.inputValue())))}
  await audit('credit joint editor');await button('保存分配').click();await expect(button('原定义')).toBeEnabled()
  const creditEvent=page.waitForEvent('download');await button('导出Excel').click();const creditFile='output/playwright/currency-dimensions-credit.xlsx';await(await creditEvent).saveAs(creditFile);downloads++
  const creditSheet=(await readXlsxFile(creditFile))[0].data,creditRow=creditSheet.find(r=>r[0]==='1002'&&r[2]==='USD'&&r[5]==='C2');assert.equal(creditRow[3],-4.123456);assert.equal(creditRow[4],-31.25)
  await mutate('accounting-preview-auxiliary-archive-v1',v=>{v.items[0].code='C'.repeat(64);v.items[0].name='客户名称'.repeat(50);return v});await refresh();await audit('long source labels')
  await button('规则与日志').click();await audit('joint rules and logs',true);await dialog.getByRole('button',{name:'关闭窗口'}).click()
  await button('删除辅助原币分配').click();await expect(dialog.getByRole('button',{name:'确认删除',exact:true})).toBeDisabled();await dialog.getByRole('checkbox').check();await audit('joint removal',true);await dialog.getByRole('button',{name:'确认删除',exact:true}).click();await expect(dialog).toHaveCount(0);assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('accounting-preview-currency-dimensions-v1'))),[])
  await mutate('accounting-preview-currency-openings-v1',v=>{v[0].base_currency_balance=0;v[0].allocations[0].original_balance=0;v[0].allocations[0].base_balance=0;return v})
  await mutate('accounting-preview-initial-balances-v2',v=>v.map(r=>({...r,openingDebit:0,openingCredit:0})))
  await mutate('accounting-preview-auxiliary-openings-v1',v=>v.map(r=>({...r,allocations:[]})));await refresh();await button('登记分配').click();await root.getByRole('textbox',{name:'分配来源',exact:true}).fill('明确零余额');await button('保存分配').click();await expect(root.getByRole('alert')).toContainText('零余额')
  await root.getByRole('checkbox',{name:'CNY 确认无辅助余额'}).check();await root.getByRole('checkbox',{name:'USD 确认无辅助余额'}).check();await audit('explicit zero acknowledgment');await button('保存分配').click();await expect(root.getByText('USD · 已确认无辅助余额',{exact:true})).toBeVisible()
  const zeroEvent=page.waitForEvent('download');await button('导出Excel').click();const zeroFile='output/playwright/currency-dimensions-zero.xlsx';await(await zeroEvent).saveAs(zeroFile);downloads++;const zeroSheet=(await readXlsxFile(zeroFile))[0].data,zero=zeroSheet.find(r=>r[0]==='1002'&&r[2]==='USD');assert.equal(zero[3],0);assert.equal(zero[4],0)
  await page.evaluate(()=>localStorage.setItem('accounting-preview-initial-balance-finalizations-v1',JSON.stringify([{companyId:'a',period:'2026-11',finalizedAt:'confirmed',finalizedBy:'验收员'}])));await refresh();await expect(button('重新核对 / 编辑')).toBeDisabled();await expect(button('删除辅助原币分配')).toBeDisabled();await audit('locked joint definitions')
  assert.deepEqual(errors,[]);assert.deepEqual(external,[])
  console.log(JSON.stringify({result:'passed',buildHash,scenes,xlsxDownloads:downloads,sourceModuleInjection:false,nativeIpcInjection:false,realDatabaseWrites:false}))
}finally{await browser?.close();await stopProcessTree(server)}
