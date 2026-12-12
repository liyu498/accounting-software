import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { chromium, expect } from '@playwright/test'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const url=process.env.CURRENCY_OPENING_PRODUCTION_URL||'http://127.0.0.1:1501'
let server,browser
try{
  assert.ok(fs.existsSync('dist/index.html'),'Build the application before verifying the production workflow')
  const buildHash=createHash('sha256').update(fs.readFileSync('dist/index.html')).digest('hex').slice(0,16)
  try{await fetch(url)}catch{
    const target=new URL(url);server=spawnNpm(['run','preview','--','--host',target.hostname,'--port',target.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'})
    let ready=false;for(let i=0;i<100;i++){try{if((await fetch(url)).ok){ready=true;break}}catch{}await new Promise(resolve=>setTimeout(resolve,200))}assert.ok(ready,'Production preview did not start')
  }
  browser=await chromium.launch({headless:true});const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true})
  await context.addInitScript(({company,period})=>{
    if(localStorage.getItem('__openingProductionSeed'))return
    localStorage.setItem('__openingProductionSeed','yes')
    localStorage.setItem('accounting-preview-companies-v1',JSON.stringify([company]));localStorage.setItem('accounting-preview-periods-v1',JSON.stringify([period]));localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:company.id,periodId:period.id}))
    localStorage.setItem('accounting-preview-currencies-v1',JSON.stringify([{id:'cny',company_id:company.id,code:'CNY',name:'人民币',exchange_rate:1,is_base:1},{id:'usd',company_id:company.id,code:'USD',name:'美元',exchange_rate:7.9,is_base:0}]))
    const accounts=[['1002','银行存款','asset','debit'],['2001','借款','liability','credit']].map(([code,name,account_type,normal_balance])=>({company_id:company.id,code,name,account_type,normal_balance,level:1,parent_code:null,is_detail:1,is_enabled:1,has_quantity:0,has_auxiliary:0,default_unit:null}))
    localStorage.setItem('accounting-preview-account-code-data-v1',JSON.stringify(accounts))
    localStorage.setItem('accounting-preview-initial-balances-v2',JSON.stringify(accounts.map((account,i)=>({companyId:company.id,period:'2026-11',accountCode:account.code,accountName:account.name,openingDebit:i?0:100,openingCredit:i?100:0,sourceNote:'隔离产物验收',updatedAt:'original'}))))
  },accountingLayoutData())
  const page=await context.newPage(),errors=[],external=[];page.setDefaultTimeout(8000)
  page.on('pageerror',error=>errors.push(error.message))
  await context.route('**/*',route=>{const target=new URL(route.request().url());if(['http:','https:'].includes(target.protocol)&&target.origin!==new URL(url).origin){external.push(target.origin);return route.abort()}return route.continue()})
  await page.goto(url+'/settings/initial-balances?view=foreign');const root=page.locator('main').last(),dialog=page.getByRole('dialog')
  await expect(root.getByRole('heading',{name:'外币期初',exact:true})).toBeVisible()
  const original=await page.evaluate(()=>localStorage.getItem('accounting-preview-initial-balances-v2'))
  await root.getByRole('button',{name:'登记外币期初 1002',exact:true}).filter({visible:true}).click()
  await dialog.getByRole('spinbutton',{name:'本位币部分净额',exact:true}).fill('28.75');await dialog.getByRole('textbox',{name:'期初来源',exact:true}).fill('生产构建隔离原账簿')
  await dialog.getByRole('button',{name:'增加币种行',exact:true}).click();await dialog.getByRole('combobox',{name:'第1行币种',exact:true}).selectOption('usd');await dialog.getByRole('spinbutton',{name:'第1行原币净额',exact:true}).fill('10.123456');await dialog.getByRole('spinbutton',{name:'第1行本币账面净额',exact:true}).fill('71.25')
  await dialog.getByRole('button',{name:'保存分配',exact:true}).click();await expect(dialog).toHaveCount(0)
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('accounting-preview-currency-openings-v1'))[0]);assert.equal(saved.allocations[0].original_balance,10.123456);assert.equal(saved.allocations[0].base_balance,71.25);assert.equal(saved.base_currency_balance,28.75)
  assert.equal(await page.evaluate(()=>localStorage.getItem('accounting-preview-initial-balances-v2')),original)
  let scenes=0
  for(const theme of ['light','dark'])for(const width of [1440,390]){
    await page.setViewportSize({width,height:1000});await page.evaluate(theme=>localStorage.setItem('app-theme-mode',theme),theme)
    await page.goto(url+'/settings/initial-balances?view=foreign')
    for(const phase of ['direct','reload']){
      if(phase==='reload')await page.reload()
      await expect(root.getByRole('heading',{name:'外币期初',exact:true})).toBeVisible();await expect(root.getByRole('button',{name:'查看外币期初 1002',exact:true}).filter({visible:true})).toBeEnabled()
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);scenes++
    }
  }
  await page.setViewportSize({width:1440,height:1000});const event=page.waitForEvent('download');await root.getByRole('button',{name:'导出Excel',exact:true}).click()
  fs.mkdirSync('output/playwright',{recursive:true});const file='output/playwright/currency-openings-production.xlsx';await(await event).saveAs(file)
  const sheet=(await readXlsxFile(file))[0].data,row=sheet.find(row=>row[0]==='1002'&&row[3]==='USD');assert.ok(row);assert.equal(row[4],10.123456);assert.equal(row[5],71.25);assert.equal(row[7],0)
  assert.deepEqual(errors,[]);assert.deepEqual(external,[])
  console.log(JSON.stringify({result:'passed',buildHash,scenes,xlsxDownloads:1,sourceModuleInjection:false,nativeIpcInjection:false,realDatabaseWrites:false}))
}finally{await browser?.close();await stopProcessTree(server)}
