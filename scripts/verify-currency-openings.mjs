import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const url=process.env.CURRENCY_OPENING_TEST_URL||'http://127.0.0.1:1500'
let browser,server,scenes=0,downloads=0
try{
  try{await fetch(url)}catch{
    const target=new URL(url);server=spawnNpm(['run','dev','--','--host',target.hostname,'--port',target.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'})
    let ready=false;for(let i=0;i<100;i++){try{if((await fetch(url)).ok){ready=true;break}}catch{}await new Promise(resolve=>setTimeout(resolve,200))}assert.ok(ready,'foreign opening test server did not start')
  }
  browser=await chromium.launch({headless:true});fs.mkdirSync('output/playwright',{recursive:true})
  const data=accountingLayoutData(),context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true})
  const initialize=({company,period,preview})=>{
    const account=(code,name)=>({company_id:company.id,code,name,account_type:code==='2001'?'liability':'asset',normal_balance:code==='2001'?'credit':'debit',level:1,parent_code:null,is_detail:1,is_enabled:1,has_quantity:0,has_auxiliary:0,default_unit:null})
    const accounts=[account('1002','银行存款'),account('2001','借款'),account('A'.repeat(64),'科目名称'.repeat(50))]
    const currencies=[{id:'cny',company_id:company.id,code:'CNY',name:'人民币',exchange_rate:1,is_base:1},{id:'usd',company_id:company.id,code:'USD',name:'美元',exchange_rate:7.9,is_base:0}]
    const controls=accounts.map((account,i)=>({account,initial_id:'initial-'+i,opening_debit:i===0?100:0,opening_credit:i===1?100:0,updated_at:'original',financial_source:'draft'}))
    if(preview){
      if(localStorage.getItem('__openingSeeded'))return
      localStorage.setItem('__openingSeeded','yes');localStorage.setItem('accounting-preview-companies-v1',JSON.stringify([company]));localStorage.setItem('accounting-preview-periods-v1',JSON.stringify([period]))
      localStorage.setItem('accounting-preview-account-code-data-v1',JSON.stringify(accounts));localStorage.setItem('accounting-preview-currencies-v1',JSON.stringify(currencies))
      localStorage.setItem('accounting-preview-initial-balances-v2',JSON.stringify(controls.slice(0,2).map(row=>({companyId:company.id,period:'2026-11',accountCode:row.account.code,accountName:row.account.name,openingDebit:row.opening_debit,openingCredit:row.opening_credit,sourceNote:'预览原账簿',updatedAt:'original'}))))
    }
    localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:company.id,periodId:period.id}));sessionStorage.setItem('auth_token',crypto.randomUUID())
    window.__openingSets=[];window.__openingCalls=[];window.__openingUnexpected=[];window.__openingLogs=[];window.__openingCompleted=[];window.__openingControls=controls
    const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
    if(!preview)window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
      window.__openingCalls.push({command,args})
      if(command==='get_companies')return [company,{...company,id:'b',name:'隔离账套乙'}]
      if(['ensure_periods','get_accounting_periods'].includes(command))return [{...period,id:args.companyId==='b'?'b-period':period.id,company_id:args.companyId,status:window.__openingClosed?'closed':'open'}]
      if(command==='get_account_codes')return structuredClone(accounts)
      if(command==='get_currencies')return structuredClone(currencies)
      if(command==='get_initial_balances')return {rows:window.__openingControls.map(row=>({account_code:row.account.code,account_name:row.account.name,account_type:row.account.account_type,account_level:1,is_detail:true,is_enabled:true,opening_debit:row.opening_debit,opening_credit:row.opening_credit,updated_at:row.updated_at})),finalized_at:window.__openingFinalized?'confirmed':null,finalized_by:null,period_status:'open',opening_period_id:period.id,opening_period_label:'2026-11'}
      if(command==='get_currency_opening_context'){
        if(window.__openingReadFail)throw new Error('模拟外币期初读取失败')
        const own=args.companyId===company.id
        const result={company_id:args.companyId,period_id:args.periodId,opening_period_id:args.periodId,opening_period_label:'2026-11',period_status:window.__openingClosed?'closed':'open',financial_finalized_at:window.__openingFinalized?'confirmed':null,base_currency:{...currencies[0],company_id:args.companyId},currencies:currencies.map(row=>({...row,company_id:args.companyId})),controls:own?structuredClone(window.__openingControls).map(row=>({...row,financial_source:window.__openingFinalized?'posted':'draft'})):[],sets:own?structuredClone(window.__openingSets):[]}
        if(window.__openingForeign)result.company_id='wrong-owner'
        if(window.__openingDelayRead){window.__openingDelayRead=false;if(result.controls[0])result.controls[0].account.name='迟到旧科目';await new Promise(resolve=>window.__openingReleaseRead=resolve);window.__openingCompleted.push('read')}
        return result
      }
      if(command==='get_operation_audit_logs')return structuredClone(window.__openingLogs.filter(row=>row.company_id===args.companyId&&row.module_name===args.moduleName))
      if(['save_currency_opening','delete_currency_opening'].includes(command)){
        if(window.__openingWriteFail)throw new Error('模拟期初保存失败')
        if(window.__openingDelayWrite){window.__openingDelayWrite=false;await new Promise(resolve=>window.__openingReleaseWrite=resolve);window.__openingCompleted.push('write')}
        const input=args.input,current=window.__openingSets.find(row=>row.company_id===input.company_id&&row.period_id===input.period_id&&row.account_code===input.account_code)
        if(!equal(current||null,input.expected_set))throw new Error('外币期初原定义已变化')
        if(!equal(input.expected_control,{...window.__openingControls.find(row=>row.account.code===input.account_code),financial_source:window.__openingFinalized?'posted':'draft'}))throw new Error('财务期初控制原定义已变化')
        if(window.__openingFinalized&&current)throw new Error('外币期初已确认锁定')
        let saved
        if(command==='save_currency_opening'){
          const {expected_set,expected_control,expected_base_currency,expected_currencies,expected_finalized_at,...fields}=input,id=current?.id||crypto.randomUUID()
          saved={...fields,id,version:(current?.version||0)+1,created_at:current?.created_at||'2026-12-04T01:00:00Z',updated_at:'2026-12-04T02:00:00Z',updated_by:'隔离验收员 (opening-reviewer)',allocations:fields.allocations.map(line=>({...line,id:current?.allocations.find(row=>row.currency_id===line.currency_id)?.id||crypto.randomUUID(),set_id:id,company_id:input.company_id}))}
        }
        window.__openingSets=window.__openingSets.filter(row=>row.id!==current?.id).concat(saved?[saved]:[])
        window.__openingLogs.push({id:crypto.randomUUID(),company_id:input.company_id,module_name:'外币期初',action:command,operator:'隔离验收员 (opening-reviewer)',created_at:'2026-12-04T02:00:00Z',object_ref:input.account_code,detail:JSON.stringify({control:input.expected_control,before:current,after:saved})})
        return saved&&window.__openingMismatch?{...saved,base_currency_balance:999}:saved||null
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if(command==='create_export_job')return {...args.input,id:'export',operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z',expires_at:null}
      window.__openingUnexpected.push(command);throw new Error('Unexpected opening IPC: '+command)
    }}
  }
  await context.addInitScript(initialize,data)
  const page=await context.newPage();page.setDefaultTimeout(8000);const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/__opening-test',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"opening-actor",username:"opening-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/settings/initial-balances?view=foreign");await import("/src/main.tsx");</script></body></html>'}))
  await page.goto(url+'/__opening-test');const root=page.locator('main').last(),dialog=page.getByRole('dialog')
  const visible=name=>root.getByRole('button',{name,exact:true}).filter({visible:true})
  const flag=(key,value)=>page.evaluate(([key,value])=>window[key]=value,[key,value])
  const refresh=()=>root.getByRole('button',{name:'刷新外币期初',exact:true}).click()
  const close=()=>dialog.getByRole('button',{name:'关闭窗口'}).click()
  const selectCompany=id=>page.evaluate(async id=>{const{useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.getState().selectCompany(id)},id)
  const audit=async(label,modal=false)=>{
    for(const theme of ['light','dark']){await page.evaluate(theme=>document.documentElement.classList.toggle('dark',theme==='dark'),theme)
      for(const width of [1440,1024,390]){await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+': document overflow');assert.equal(await(modal?dialog:root).evaluate(node=>node.scrollWidth>node.clientWidth+1),false,label+': local overflow')
        const result=await new AxeBuilder({page}).include(modal?'dialog[open]':'main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(result.violations.map(row=>({id:row.id,nodes:row.nodes.map(node=>node.target)})),[],label+': accessibility')
        if(width===390&&theme==='dark'&&['readonly opening','failed opening edit'].includes(label))await page.screenshot({path:'output/playwright/'+label.replaceAll(' ','-')+'-mobile-dark.png',fullPage:true});scenes++
      }
    }await page.setViewportSize({width:1440,height:1000})
  }
  await expect(visible('登记外币期初 1002')).toBeVisible();await audit('opening control directory')
  await visible('登记外币期初 1002').click();await dialog.getByRole('textbox',{name:'期初来源',exact:true}).fill('原账簿来源'.repeat(40));await dialog.getByRole('spinbutton',{name:'本位币部分净额',exact:true}).fill('28.74')
  await dialog.getByRole('button',{name:'增加币种行',exact:true}).click();await dialog.getByRole('combobox',{name:'第1行币种',exact:true}).selectOption('usd')
  await dialog.getByRole('spinbutton',{name:'第1行原币净额',exact:true}).fill('10.123456');await dialog.getByRole('spinbutton',{name:'第1行本币账面净额',exact:true}).fill('71.25')
  await dialog.getByRole('button',{name:'保存分配',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('差额 -0.01')
  assert.equal(await page.evaluate(()=>window.__openingCalls.filter(row=>row.command==='save_currency_opening').length),0,'inconsistent allocation must not be sent')
  await dialog.getByRole('spinbutton',{name:'本位币部分净额',exact:true}).fill('28.75');await audit('opening allocation editor',true)
  await flag('__openingWriteFail',true);await dialog.getByRole('button',{name:'保存分配',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('模拟期初保存失败');await expect(dialog.getByRole('spinbutton',{name:'第1行原币净额',exact:true})).toHaveValue('10.123456');await audit('failed opening edit',true)
  await flag('__openingWriteFail',false);await dialog.getByRole('button',{name:'保存分配',exact:true}).click();await expect(dialog).toHaveCount(0)
  const saved=await page.evaluate(()=>window.__openingSets[0]);assert.equal(saved.allocations[0].original_balance,10.123456);assert.equal(saved.allocations[0].base_balance,71.25);assert.equal(saved.base_currency_balance,28.75);assert.equal(saved.version,1)
  await page.screenshot({path:'output/playwright/foreign-opening-register-dark.png',fullPage:true})
  await visible('查看外币期初 1002').click();await expect(dialog.locator('input,select,textarea')).toHaveCount(0);await expect(dialog.getByText('隔离验收员 (opening-reviewer)',{exact:true})).toBeVisible();await audit('readonly opening',true);await close()
  const downloadEvent=page.waitForEvent('download');await root.getByRole('button',{name:'导出Excel',exact:true}).click();const file='output/playwright/currency-openings.xlsx';await(await downloadEvent).saveAs(file);downloads++
  const sheet=(await readXlsxFile(file))[0].data,head=sheet.findIndex(row=>row[0]==='科目编码'),lines=sheet.slice(head+1);assert.ok(head>=0)
  const usd=lines.find(row=>row[0]==='1002'&&row[3]==='USD');assert.equal(usd[4],10.123456);assert.equal(usd[5],71.25);assert.equal(usd[6],100);assert.equal(usd[7],0);assert.equal(usd[9],1)
  assert.equal(lines.find(row=>row[0]==='2001')[4],null,'unallocated original balances must stay unknown')
  await visible('编辑外币期初 1002').click();await dialog.getByRole('textbox',{name:'期初来源',exact:true}).fill('过期编辑');await page.evaluate(()=>window.__openingSets[0].version++)
  await dialog.getByRole('button',{name:'保存分配',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('原定义已变化');await close(); await chooseConfirmation(page);await refresh()
  await visible('编辑外币期初 1002').click();await dialog.getByRole('textbox',{name:'期初来源',exact:true}).fill('真实已保存、待核对');await flag('__openingMismatch',true);await dialog.getByRole('button',{name:'保存分配',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('回读不一致');await expect(dialog.getByRole('button',{name:'保存分配',exact:true})).toBeDisabled()
  await flag('__openingMismatch',false);await dialog.getByRole('button',{name:'核对实际资料',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(visible('编辑外币期初 1002')).toBeVisible()
  await visible('删除外币期初 1002').click();await expect(dialog.getByRole('button',{name:'确认删除',exact:true})).toBeDisabled();await dialog.getByRole('checkbox').check();await audit('acknowledged opening deletion',true);await dialog.getByRole('button',{name:'确认删除',exact:true}).click();await expect(dialog).toHaveCount(0)
  await root.getByRole('button',{name:'登记分配',exact:true}).click();const combo=dialog.getByRole('combobox',{name:'外币期初会计科目',exact:true});await combo.fill('银行');await dialog.getByRole('option').filter({hasText:'1002'}).click();await expect(combo).toHaveValue('1002 · 银行存款')
  await dialog.getByRole('spinbutton',{name:'本位币部分净额',exact:true}).fill('100');await dialog.getByRole('textbox',{name:'期初来源',exact:true}).fill('明确全部本位币');await dialog.getByRole('button',{name:'保存分配',exact:true}).click();await expect(dialog).toHaveCount(0)
  assert.equal(await page.evaluate(()=>window.__openingSets[0].allocations.length),0)
  await root.getByRole('button',{name:'规则与日志',exact:true}).click();await expect(dialog.getByText('隔离验收员 (opening-reviewer)',{exact:false}).first()).toBeVisible();await audit('opening source logs',true);await close()
  await flag('__openingReadFail',true);await refresh();await expect(root.getByRole('alert')).toContainText('模拟外币期初读取失败');await expect(root.getByRole('button',{name:'登记分配',exact:true})).toBeDisabled()
  await flag('__openingReadFail',false);await flag('__openingForeign',true);await refresh();await expect(root.getByRole('alert')).toContainText('不属于当前账套');await flag('__openingForeign',false);await refresh()
  await flag('__openingDelayRead',true);await refresh();await expect.poll(()=>page.evaluate(()=>Boolean(window.__openingReleaseRead))).toBe(true);await selectCompany('b');await expect(root.getByText('暂无财务期初控制资料。',{exact:false})).toBeVisible();await selectCompany(data.company.id);await expect(visible('编辑外币期初 1002')).toBeVisible();await page.evaluate(()=>window.__openingReleaseRead());await expect.poll(()=>page.evaluate(()=>window.__openingCompleted.includes('read'))).toBe(true);await expect(root.getByText('迟到旧科目',{exact:true})).toHaveCount(0)
  await visible('编辑外币期初 1002').click();await dialog.getByRole('textbox',{name:'期初来源',exact:true}).fill('迟到已保存');await flag('__openingDelayWrite',true);await dialog.getByRole('button',{name:'保存分配',exact:true}).click();await expect.poll(()=>page.evaluate(()=>Boolean(window.__openingReleaseWrite))).toBe(true)
  await selectCompany('b');await expect(dialog).toHaveCount(0);await selectCompany(data.company.id);await expect(visible('编辑外币期初 1002')).toBeVisible();await visible('编辑外币期初 1002').click();await dialog.getByRole('textbox',{name:'期初来源',exact:true}).fill('新窗口未保存');await page.evaluate(()=>window.__openingReleaseWrite());await expect.poll(()=>page.evaluate(()=>window.__openingCompleted.includes('write'))).toBe(true);await expect(dialog.getByRole('textbox',{name:'期初来源',exact:true})).toHaveValue('新窗口未保存');await close(); await chooseConfirmation(page);
  await flag('__openingFinalized',true);await refresh();await expect(visible('编辑外币期初 1002')).toBeDisabled();await expect(visible('登记外币期初 2001')).toBeEnabled();await audit('locked and legacy supplement states')
  await visible('登记外币期初 2001').click();await dialog.getByRole('spinbutton',{name:'本位币部分净额',exact:true}).fill('-28.75');await dialog.getByRole('textbox',{name:'期初来源',exact:true}).fill('原已确认账簿一次补录');await dialog.getByRole('button',{name:'增加币种行',exact:true}).click();await dialog.getByRole('combobox',{name:'第1行币种',exact:true}).selectOption('usd');await dialog.getByRole('spinbutton',{name:'第1行原币净额',exact:true}).fill('-10');await dialog.getByRole('spinbutton',{name:'第1行本币账面净额',exact:true}).fill('-71.25');await audit('credit supplement editor',true);await dialog.getByRole('button',{name:'保存分配',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(visible('编辑外币期初 2001')).toBeDisabled()
  assert.equal(await page.evaluate(()=>window.__openingSets.find(row=>row.account_code==='2001').allocations[0].original_balance),-10)
  await visible('查看外币期初 2001').click();await expect(dialog.getByText('-71.25',{exact:true})).toBeVisible();await audit('readonly credit supplement',true);await close()
  const creditEvent=page.waitForEvent('download');await root.getByRole('button',{name:'导出Excel',exact:true}).click();const creditFile='output/playwright/currency-opening-credit.xlsx';await(await creditEvent).saveAs(creditFile);downloads++
  const creditSheet=(await readXlsxFile(creditFile))[0].data,creditRow=creditSheet.find(row=>row[0]==='2001'&&row[3]==='USD');assert.ok(creditRow);assert.equal(creditRow[4],-10);assert.equal(creditRow[5],-71.25);assert.equal(creditRow[6],-100);assert.equal(creditRow[7],0)
  await flag('__openingClosed',true);await refresh();await expect(visible('登记外币期初 '+ 'A'.repeat(64))).toBeDisabled()
  assert.deepEqual(await page.evaluate(()=>window.__openingUnexpected),[]);assert.deepEqual(errors,[]);await context.close()

  const preview=await browser.newContext({viewport:{width:1440,height:1000}});await preview.addInitScript(initialize,{...data,preview:true});const view=await preview.newPage();await view.goto(url+'/settings/initial-balances?view=foreign');const main=view.locator('main').last(),modal=view.getByRole('dialog')
  await main.getByRole('button',{name:'登记外币期初 1002',exact:true}).filter({visible:true}).click();await modal.getByRole('spinbutton',{name:'本位币部分净额',exact:true}).fill('100');await modal.getByRole('textbox',{name:'期初来源',exact:true}).fill('预览期初持久化');await modal.getByRole('button',{name:'保存分配',exact:true}).click();await expect(modal).toHaveCount(0);await view.reload();await expect(main.getByRole('button',{name:'编辑外币期初 1002',exact:true}).filter({visible:true})).toBeVisible()
  assert.equal(await view.evaluate(()=>JSON.parse(localStorage.getItem('accounting-preview-initial-balances-v2'))[0].openingDebit),100)
  await view.evaluate(()=>{const raw=JSON.parse(localStorage.getItem('accounting-preview-initial-balances-v2'));raw[0].openingDebit=101;localStorage.setItem('accounting-preview-initial-balances-v2',JSON.stringify(raw))});await main.getByRole('button',{name:'刷新外币期初',exact:true}).click();await expect(main.getByText('有差额',{exact:true}).filter({visible:true}).first()).toBeVisible()
  await main.getByRole('link',{name:'财务期初',exact:true}).click();await main.getByRole('button',{name:'试算平衡',exact:true}).click();await expect(main.getByRole('status').filter({hasText:'外币期初'})).toBeVisible()
  await main.getByRole('button',{name:'删除期初 1002',exact:true}).filter({visible:true}).click(); await chooseConfirmation(view);await expect(main.getByRole('status').filter({hasText:'请先显式删除'})).toBeVisible()
  assert.equal(await view.evaluate(()=>JSON.parse(localStorage.getItem('accounting-preview-initial-balances-v2')).length),2);assert.equal(await view.evaluate(()=>JSON.parse(localStorage.getItem('accounting-preview-currency-openings-v1')).length),1)
  await preview.close();console.log(JSON.stringify({result:'passed',scenes,xlsxDownloads:downloads,scopeIsolation:true,previewPersistence:true,financialConfirmationGuard:true,nativeIpcFixture:true,realDatabaseWrites:false}))
}finally{await browser?.close();await stopProcessTree(server)}
