import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {chromium,expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import {buildValuationPositions} from '../src/lib/currencyValuationWorkflow.js'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'

const url=process.env.VALUATION_TEST_URL||'http://127.0.0.1:1503',productionUrl=process.env.VALUATION_PRODUCTION_URL||'http://127.0.0.1:1504'
const fixturePath='tmp/currency-valuation-native-fixture.json',servers=[]
let browser,scenes=0,downloads=0
async function server(base,production=false){try{if((await fetch(base)).ok)return}catch{}const u=new URL(base),child=spawnNpm(['run',production?'preview':'dev','--','--host',u.hostname,'--port',u.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'});servers.push(child);for(let i=0;i<100;i++){try{if((await fetch(base)).ok)return}catch{}await new Promise(r=>setTimeout(r,200))}throw new Error('Verification server did not start: '+base)}
try{
  execFileSync('cargo',['test','--offline','--manifest-path','src-tauri/Cargo.toml','valuation_reads_initial_and_cross_period_posted_originals_with_independent_carrying_amounts','--','--test-threads=1'],{env:{...process.env,VALUATION_UI_FIXTURE_PATH:process.cwd()+'/'+fixturePath},stdio:'pipe'})
  const fixture=JSON.parse(fs.readFileSync(fixturePath,'utf8'));assert.ok(fixture.precision_book)
  await server(url);await server(productionUrl,true);browser=await chromium.launch({headless:true});fs.mkdirSync('output/playwright',{recursive:true})
  const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true})
  await context.exposeBinding('__valuationRebuild',(_,source)=>({...buildValuationPositions(source),fingerprint:createHash('sha256').update(JSON.stringify(source)).digest('hex'),checked_at:new Date().toISOString()}))
  await context.addInitScript(fixture=>{
    const company={id:'a',code:'VAL-A',name:'累计原币验收（隔离数据）',accounting_system:'small_enterprise',tax_type:'small',is_active:1,is_deleted:0,enable_year:2026,enable_month:11}
    localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:'a',periodId:'current'}));sessionStorage.setItem('auth_token',crypto.randomUUID())
    window.__valFixture=fixture;window.__valPolicies=structuredClone(fixture.policies.policies);window.__valLogs=[];window.__valCalls=[];window.__valUnexpected=[];window.__valCompleted=[]
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),current=()=>({...fixture.policies.period,status:window.__valClosed?'closed':'open'})
    const policyContext=()=>({...structuredClone(fixture.policies),period:current(),periods:fixture.policies.periods.map(p=>p.id==='current'?current():p),policies:structuredClone(window.__valPolicies)})
    window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
      window.__valCalls.push({command,args})
      if(command==='get_companies')return [company,{...company,id:'b',code:'VAL-B',name:'隔离账套乙'}]
      if(['get_accounting_periods','ensure_periods'].includes(command))return args.companyId==='a'?policyContext().periods:fixture.policies.periods.map(p=>({...p,id:p.id+'-b',company_id:'b'}))
      if(command==='get_account_codes')return fixture.policies.accounts
      if(command==='get_currencies')return fixture.book.source.currencies
      if(command==='get_operation_audit_logs')return window.__valLogs.filter(l=>l.company_id===args.companyId&&l.module_name===args.moduleName)
      if(command==='get_currency_account_policies'){
        if(window.__valReadFail)throw new Error('模拟项目口径读取失败')
        if(args.companyId==='b')return {company_id:'b',period:fixture.policies.periods.find(p=>p.id==='current')&&{...fixture.policies.period,id:'current-b',company_id:'b'},periods:fixture.policies.periods.map(p=>({...p,id:p.id+'-b',company_id:'b'})),accounts:[],policies:[],opening_period_id:'opening-b'}
        const result=policyContext()
        if(window.__valDelayRead){window.__valDelayRead=false;result.accounts[0].name='迟到旧科目';await new Promise(r=>window.__valReleaseRead=r);window.__valCompleted.push('read')}
        if(window.__valForeign)result.company_id='wrong-owner'
        return result
      }
      if(command==='get_currency_valuation_sources'){
        if(window.__valReadFail)throw new Error('模拟累计来源读取失败')
        const source=structuredClone(window.__valPrecision?fixture.precision_book.source:fixture.book.source);source.policies=structuredClone(window.__valPolicies);source.period=current();source.periods=policyContext().periods
        if(window.__valMissingOriginal)source.entries.find(e=>e.id==='e-prior').original_amount=null
        if(window.__valUnassigned){const row=source.entries.find(e=>e.id==='e-prior');row.currency_id=null;row.original_amount=null;row.exchange_rate=null}
        if(window.__valLong)source.accounts[0].name='科目名称'.repeat(50)
        const result={source,...await window.__valuationRebuild(source)}
        if(window.__valBadBalance)result.positions.find(p=>p.currency_id==='usd').base_balance=999
        if(window.__valForeign)result.source.company_id='wrong-owner'
        return result
      }
      if(['save_currency_account_policy','delete_currency_account_policy'].includes(command)){
        if(window.__valWriteFail)throw new Error('模拟项目口径保存失败')
        if(window.__valDelayWrite){window.__valDelayWrite=false;await new Promise(r=>window.__valReleaseWrite=r);window.__valCompleted.push('write')}
        const i=args.input,old=window.__valPolicies.find(p=>p.period_id===i.period_id&&p.account_code===i.account_code)??null
        if(!same(old,i.expected_policy)||window.__valClosed)throw new Error('外币项目原定义已变化或账期已锁定')
        if(i.opening_mode==='zero_inception'&&i.account_code==='1002')throw new Error('起算前已有凭证或外币期初，不能声明零余额启用')
        let saved
        if(command==='save_currency_account_policy'){
          saved={...Object.fromEntries(['company_id','period_id','account_code','classification','treatment','opening_mode','balance_start_period_id','source'].map(k=>[k,i[k]])),id:old?.id||crypto.randomUUID(),version:(old?.version??0)+1,created_at:old?.created_at||'2026-12-05T01:00:00Z',updated_at:'2026-12-05T02:00:00Z',updated_by:'外币验收员 (valuation-reviewer)'}
        }
        window.__valPolicies=window.__valPolicies.filter(p=>p.id!==old?.id).concat(saved?[saved]:[])
        window.__valLogs.push({id:crypto.randomUUID(),company_id:'a',module_name:'外币项目口径',action:command,operator:'外币验收员 (valuation-reviewer)',created_at:'2026-12-05T02:00:00Z',detail:JSON.stringify({before:old,after:saved})})
        return saved&&window.__valReceipt?{...saved,treatment:'manual'}:saved||null
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if(command==='create_export_job')return {...args.input,id:crypto.randomUUID(),operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z',expires_at:null}
      window.__valUnexpected.push(command);throw new Error('Unexpected valuation IPC '+command)
    }}
  },fixture)
  const page=await context.newPage(),errors=[],external=[];page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message))
  await context.route('**/*',route=>{const u=new URL(route.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==new URL(url).origin){external.push(u.origin);return route.abort()}return route.continue()})
  await page.route('**/__valuation-test',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import{injectIntoGlobalHook}from"/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>t=>t;const{useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"valuation-actor",username:"valuation-reviewer",realName:"外币验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/settings/currencies?view=monetary");await import("/src/main.tsx");</script></body></html>'}))
  await page.goto(url+'/__valuation-test');const root=page.locator('main').last(),dialog=page.getByRole('dialog'),button=name=>root.getByRole('button',{name,exact:true}).filter({visible:true})
  const flag=(key,value)=>page.evaluate(([k,v])=>window[k]=v,[key,value]),refresh=()=>button('刷新外币核对').click(),close=()=>dialog.getByRole('button',{name:'关闭窗口'}).click()
  const audit=async(label,modal=false)=>{
    for(const theme of ['light','dark'])for(const width of [1440,1024,390]){
      await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+': document overflow');assert.equal(await(modal?dialog:root).evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+': local overflow')
      const result=await new AxeBuilder({page}).include(modal?'dialog[open]':'main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],label+': accessibility')
      if(theme==='dark')assert.deepEqual(await(modal?dialog:root).evaluate(root=>[root,...root.querySelectorAll('*')].filter(n=>{const r=n.getBoundingClientRect(),rgb=getComputedStyle(n).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);return r.width*r.height>10000&&rgb&&rgb.slice(1).every(v=>Number(v)>190)}).map(n=>n.tagName)),[],label+': bright dark surface')
      if(!modal)await root.evaluate(n=>n.scrollTop=0)
      if(theme==='dark'&&[1440,390].includes(width)&&['policy editor','cumulative balances','missing original source'].includes(label))await page.screenshot({path:`output/playwright/valuation-${label.replaceAll(' ','-')}-${width}.png`,fullPage:true});scenes++
    }await page.setViewportSize({width:1440,height:1000})
  }
  await expect(button('登记本期外币项目 1002')).toBeEnabled();await audit('inherited policy directory')
  await button('查看外币项目 1002').click();await expect(dialog.locator('input,textarea,select')).toHaveCount(0);await expect(dialog.getByText('政策复核员',{exact:true})).toBeVisible();await audit('readonly policy',true);await close()
  await button('登记本期外币项目 1002').click();const note=root.getByRole('textbox',{name:'项目口径来源',exact:true});await note.fill('本期合同独立确认');await audit('policy editor')
  await flag('__valWriteFail',true);await button('保存本期口径').click();await expect(root.getByRole('alert')).toContainText('模拟项目口径保存失败');await expect(note).toHaveValue('本期合同独立确认');await flag('__valWriteFail',false);await button('保存本期口径').click();await expect(root.getByRole('form',{name:'本期外币项目口径'})).toHaveCount(0)
  assert.equal(await page.evaluate(()=>window.__valPolicies.find(p=>p.period_id==='opening').source),'资金合同')
  const policyDownload=page.waitForEvent('download');await button('导出Excel').click();const policyFile='output/playwright/valuation-policies.xlsx';await(await policyDownload).saveAs(policyFile);downloads++;const policySheet=(await readXlsxFile(policyFile))[0].data;assert.equal(policySheet.find(r=>r[0]==='1002')[8],1)
  await button('登记本期外币项目 1002').click();await note.fill('过期窗口');await page.evaluate(()=>window.__valPolicies.find(p=>p.period_id==='current').version++);await button('保存本期口径').click();await expect(root.getByRole('alert')).toContainText('原定义已变化');await button('取消').click(); await chooseConfirmation(page);await refresh()
  await button('登记本期外币项目 1002').click();await note.fill('回读待核对');await flag('__valReceipt',true);await button('保存本期口径').click();await expect(root.getByRole('alert').filter({hasText:'回读不一致'})).toBeVisible();await expect(button('保存本期口径')).toBeDisabled();await flag('__valReceipt',false);await button('核对实际资料').click(); await chooseConfirmation(page);await expect(button('登记本期外币项目 1002')).toBeEnabled()
  await button('登记本期外币项目 1002').click();await root.getByRole('combobox',{name:'外币期初依据',exact:true}).selectOption('zero_inception');await expect(button('保存本期口径')).toBeDisabled();await root.getByRole('checkbox').check();await button('保存本期口径').click();await expect(root.getByRole('alert')).toContainText('起算前已有凭证');await audit('zero inception history blocker');await button('取消').click(); await chooseConfirmation(page);
  await button('删除本期外币项目 1002').click();await expect(dialog.getByRole('button',{name:'确认删除本期口径',exact:true})).toBeDisabled();await dialog.getByRole('checkbox').check();await audit('policy deletion',true);await dialog.getByRole('button',{name:'确认删除本期口径',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(button('删除本期外币项目 1002')).toBeDisabled()
  await button('规则与日志').click();await expect(dialog.getByText('外币验收员 (valuation-reviewer)',{exact:false}).first()).toBeVisible();await audit('policy logs',true);await close()
  await flag('__valDelayRead',true);await refresh();await expect.poll(()=>page.evaluate(()=>Boolean(window.__valReleaseRead))).toBe(true)
  const selectCompany=id=>page.evaluate(async id=>{const{useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.getState().selectCompany(id)},id)
  await selectCompany('b');await expect(root.getByText('暂无匹配的余额科目。',{exact:true})).toBeVisible();await selectCompany('a');await expect(button('登记本期外币项目 1002')).toBeEnabled();await page.evaluate(()=>window.__valReleaseRead());await expect.poll(()=>page.evaluate(()=>window.__valCompleted.includes('read'))).toBe(true);await expect(root.getByText('迟到旧科目',{exact:true})).toHaveCount(0)
  await flag('__valClosed',true);await refresh();await expect(button('登记本期外币项目 1002')).toBeDisabled();await audit('closed policy definitions');await flag('__valClosed',false);await refresh()
  await root.getByRole('link',{name:'累计余额',exact:true}).click();await expect(root.getByRole('heading',{name:'累计原币与期末核对',exact:true})).toBeVisible();await audit('cumulative balances')
  const usdKey=JSON.stringify(['1002','usd','[]']),sourceButton=()=>button('查看余额来源 '+usdKey)
  await sourceButton().click();await expect(dialog.getByText('记-prior',{exact:false}).first()).toBeVisible();await expect(dialog.locator('input,select,textarea')).toHaveCount(0);await audit('cumulative source trace',true);await close()
  const event=page.waitForEvent('download');await button('导出Excel').click();const file='output/playwright/valuation-balances.xlsx';await(await event).saveAs(file);downloads++;const sheet=(await readXlsxFile(file))[0].data,row=sheet.find(r=>r[0]==='1002'&&r[3]==='USD');assert.equal(row[4],10.5);assert.equal(row[5],74.75);assert.equal(row[6],75.6);assert.equal(row[7],0.85)
  await flag('__valPrecision',true);await refresh();const precisionEvent=page.waitForEvent('download');await button('导出Excel').click();const preciseFile='output/playwright/valuation-six-decimals.xlsx';await(await precisionEvent).saveAs(preciseFile);downloads++;const preciseSheet=(await readXlsxFile(preciseFile))[0].data,precise=preciseSheet.find(r=>r[0]==='1002'&&r[3]==='USD');assert.equal(precise[4],10.623456);assert.equal(precise[5],74.75);assert.equal(precise[6],76.49);assert.equal(precise[7],1.74);await flag('__valPrecision',false)
  await flag('__valMissingOriginal',true);await refresh();await sourceButton().click();await expect(dialog.getByText('凭证缺少原币金额 记-prior',{exact:true})).toBeVisible();await audit('missing original source',true);await close();await flag('__valMissingOriginal',false)
  await flag('__valUnassigned',true);await refresh();await sourceButton().click();await expect(dialog.getByText('存在未归属本币分录，外币账面来源未核清',{exact:true})).toBeVisible();await close();await flag('__valUnassigned',false)
  await flag('__valBadBalance',true);await refresh();await expect(root.getByRole('alert')).toContainText('回读不一致');await expect(button('导出Excel')).toBeDisabled();await flag('__valBadBalance',false);await flag('__valForeign',true);await refresh();await expect(root.getByRole('alert')).toContainText('范围');await flag('__valForeign',false)
  await flag('__valLong',true);await refresh();await audit('long cumulative labels');await flag('__valLong',false)
  await flag('__valReadFail',true);await refresh();await expect(root.getByRole('alert')).toContainText('模拟累计来源读取失败');await flag('__valReadFail',false);await refresh()
  assert.deepEqual(await page.evaluate(()=>window.__valUnexpected),[]);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await context.close()

  const preview=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true})
  await preview.addInitScript(fixture=>{
    if(localStorage.getItem('__valPreviewSeed'))return;localStorage.setItem('__valPreviewSeed','yes')
    const source=fixture.book.source,company={id:'a',code:'VAL-A',name:'原币核对预览（隔离数据）',accounting_system:'small_enterprise',tax_type:'small',is_active:1,is_deleted:0,enable_year:2026,enable_month:11}
    const fx={id:'fx',company_id:'a',period_id:'opening',account_code:'1002',base_currency_id:'cny',base_currency_balance:0,source:'原账簿',version:1,created_at:'original',updated_at:'original',updated_by:'期初复核员',allocations:[{id:'fx-usd',set_id:'fx',company_id:'a',currency_id:'usd',original_balance:10,base_balance:71.25}]}
    const vouchers=source.entries.filter(e=>e.account_code==='1002').map(e=>({id:e.voucher_id,company_id:'a',period_id:e.period_id,voucher_word_id:'word',voucher_number:e.voucher_number,sequence_num:1,voucher_date:e.voucher_date,status:e.status,total_debit:e.amount,total_credit:e.amount,is_deleted:0,version:1,entries:[{...e,account_name:'银行存款'},{id:'opposite-'+e.id,voucher_id:e.voucher_id,account_code:'2001',account_name:'借款',amount:e.amount,direction:e.direction==='debit'?'credit':'debit',currency_id:null,original_amount:null,exchange_rate:null,auxiliary_items:[]}]}))
    for(const[k,v]of Object.entries({'accounting-preview-companies-v1':[company],'accounting-preview-periods-v1':source.periods,'accounting-workspace-selection-v1':{companyId:'a',periodId:'current'},'accounting-preview-account-code-data-v1':source.accounts,'accounting-preview-currencies-v1':source.currencies,'accounting-preview-currency-account-policies-v1':source.policies,'accounting-preview-currency-openings-v1':[fx],'accounting-preview-currency-closing-rates-v1':source.closing_rates,'accounting-preview-initial-balances-v2':[{companyId:'a',period:'2026-11',accountCode:'1002',accountName:'银行存款',openingDebit:71.25,openingCredit:0,updatedAt:'original'}],'accounting-preview-initial-balance-finalizations-v1':[{companyId:'a',period:'2026-11',finalizedAt:'confirmed',finalizedBy:'期初复核员'}],'accounting-preview-vouchers-v1':vouchers}))localStorage.setItem(k,JSON.stringify(v))
  },fixture)
  const production=await preview.newPage();production.setDefaultTimeout(10000);await production.goto(productionUrl+'/settings/currencies?view=monetary');const main=production.locator('main').last();await main.getByRole('button',{name:'登记本期外币项目 1002',exact:true}).filter({visible:true}).click();await main.getByRole('textbox',{name:'项目口径来源',exact:true}).fill('生产构建预览确认');await main.getByRole('button',{name:'保存本期口径',exact:true}).click();await expect(main.getByRole('form',{name:'本期外币项目口径'})).toHaveCount(0);await production.reload();assert.equal(await production.evaluate(()=>JSON.parse(localStorage.getItem('accounting-preview-currency-account-policies-v1')).find(p=>p.period_id==='current').source),'生产构建预览确认')
  await main.getByRole('link',{name:'累计余额',exact:true}).click();await expect(main.getByRole('status').filter({hasText:'浏览器预览没有完整正式账面控制'})).toBeVisible();assert.equal(await production.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  for(const theme of ['light','dark'])for(const width of [1440,390]){await production.setViewportSize({width,height:1000});await production.evaluate(t=>localStorage.setItem('app-theme-mode',t),theme);await production.reload();await expect(main.getByRole('heading',{name:'累计原币与期末核对',exact:true})).toBeVisible();assert.equal(await production.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);scenes++}
  await preview.close();console.log(JSON.stringify({result:'passed',scenes,xlsxDownloads:downloads,nativeFixtureGenerated:true,nativeIpcFixture:true,productionPreview:true,runtimeErrors:errors,externalRequests:external.length,realCompanyWrites:false,buildHash:createHash('sha256').update(fs.readFileSync('dist/index.html')).digest('hex').slice(0,16)}))
}finally{await browser?.close();for(const child of servers)await stopProcessTree(child)}
