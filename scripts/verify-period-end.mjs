import assert from 'node:assert/strict'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
import {attachExportArchiveGateway,startNativeExportGateway} from './export-native-gateway.mjs'
const baseUrl=process.env.PERIOD_END_TEST_URL||'http://127.0.0.1:1445'
const currencyFixture=process.cwd()+'/tmp/currency-closing-native.json'
execFileSync('cargo',['test','--offline','--manifest-path','src-tauri/Cargo.toml','foreign_closing_controls_cover_actual_sources_and_export_ui_fixture','--','--test-threads=1'],{env:{...process.env,CURRENCY_CLOSE_UI_FIXTURE_PATH:currencyFixture},stdio:'pipe'})
let server
try{await fetch(baseUrl)}catch{const url=new URL(baseUrl);server=spawnNpm(['run','dev','--','--host',url.hostname,'--port',url.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'});let ready=false;for(let i=0;i<100;i++){try{if((await fetch(baseUrl)).ok){ready=true;break}}catch{}await new Promise(resolve=>setTimeout(resolve,200))}if(!ready){await stopProcessTree(server);throw new Error('Period-end server did not start')}}
const browser=await chromium.launch({headless:true});fs.mkdirSync('output/playwright',{recursive:true})
let gateway
try{
  gateway=await startNativeExportGateway()
  const data={...accountingLayoutData(),currencyChecks:JSON.parse(fs.readFileSync(currencyFixture,'utf8'))};const context=await browser.newContext({viewport:{width:1440,height:1000}})
  await attachExportArchiveGateway(context,gateway)
  await context.addInitScript(data=>{
    sessionStorage.setItem('auth_token',crypto.randomUUID());localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:data.company.id,periodId:data.period.id}));window.__endCalls=[];window.__endUnexpected=[];window.__endCompleted=[]
    window.__endPeriod={...data.period};window.__endRows=Array.from({length:205},(_,index)=>({id:'end-v'+(index+1),company_id:data.company.id,period_id:data.period.id,voucher_word_id:'word',voucher_number:'记字第'+String(index+1).padStart(3,'0')+'号',sequence_num:index+1,voucher_date:'2026-11-12',summary:'实际范围验收凭证',status:index===204?'draft':'approved',total_debit:0.29,total_credit:0.29,is_settlement:0,settlement_rule_id:null,is_deleted:0,attachment_count:0,version:1,created_by:'实际经办人',created_at:'2026-11-12',entries:[]}))
    window.__endRule={id:'rule',company_id:data.company.id,name:'损益结转',rule_type:'profit_loss',source_formula:null,target_account_code:'3031',voucher_word_id:null,summary_template:null,priority:10,is_enabled:1}
    window.__endInvoiceRows=[{id:'invoice-1',company_id:data.company.id,period_id:data.period.id,invoice_type:'input',invoice_no:'进项资料001',invoice_date:'2026-10-15',amount:1,tax_amount:0,total_amount:1,tax_rate:null,invoice_code:null,seller_name:'原销售方',seller_tax_id:null,buyer_name:null,buyer_tax_id:null,status:'rejected',voucher_id:null,remarks:'登记资料',created_at:'2026-11-01',updated_at:'2026-11-01'}]
    window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
      window.__endCalls.push({command,args})
      if(command==='get_companies')return[data.company,{...data.company,id:'company-b',name:'隔离期末账套乙'}]
      if(['get_accounting_periods','ensure_periods'].includes(command)){
        if(window.__endPeriodReadFail)throw new Error('模拟账期读取失败')
        if(args.companyId==='company-b')return[{...data.period,id:'period-b',company_id:'company-b'}]
        return[window.__endPeriod]
      }
      if(command==='query_vouchers'){
        const input=args.input;const all=input.company_id==='company-b'?[]:structuredClone(window.__endRows)
        if(window.__endDelayRead){window.__endDelayRead=false;if(all[0])Object.assign(all[0],{status:'draft',created_by:'过期读取操作者'});await new Promise(resolve=>window.__endReleaseRead=resolve);window.__endCompleted.push('old-read')}
        if(window.__endVoucherFail&&input.page===2)throw new Error('模拟第二页凭证读取失败')
        return{vouchers:all.slice((input.page-1)*100,input.page*100).map(row=>window.__endForeign?{...row,company_id:'foreign'}:row),total:all.length,page:input.page,page_size:100}
      }
      if(command==='get_invoices'){if(window.__endInvoiceFail)throw new Error('模拟发票读取失败');return args.companyId==='company-b'?[]:window.__endInvoiceRows}
      if(command==='get_accounting_reconciliation'){
        if(window.__endReconcileFail)throw new Error('模拟勾稽读取失败')
        const check={code:'book',name:'凭证与账表核对',source:'实际已审核凭证',target:'实际科目余额',source_amount:59.16,target_amount:59.16,difference:0,status:'passed',detail:'此为隔离显示夹具，不替代会计引擎验收'}
        if(window.__endBlocked)Object.assign(check,{target_amount:59.15,difference:0.01,status:'blocked',detail:'实际来源相差0.01元'})
        if(window.__endUnavailable)Object.assign(check,{available:false,status:'blocked',source_amount:0,target_amount:0,difference:1,detail:'当前环境缺少完整账簿'})
        const checks=window.__endMissingFx?[check]:[check,structuredClone(data.currencyChecks[window.__endFxScenario||'unused'])],blocked=checks.filter(c=>c.status==='blocked').length;return{period_id:args.periodId,company_id:args.periodId==='period-b'?'company-b':data.company.id,accounting_system:'small_enterprise',checks,passed_count:checks.length-blocked,blocked_count:blocked,is_reconciled:blocked===0}
      }
      if(command==='get_trial_balance')return{items:[],total_opening_debit:0,total_opening_credit:0,total_period_debit:59.16,total_period_credit:59.16,total_cumulative_debit:59.16,total_cumulative_credit:59.16,total_closing_debit:59.16,total_closing_credit:59.16,is_balanced:true}
      if(command==='get_balance_sheet')return{period_id:args.periodId,items:[],total_assets:59.16,total_liabilities:0,total_equity:59.16,is_balanced:true}
      if(command==='get_settlement_rules')return[{...window.__endRule,company_id:args.companyId}]
      if(command==='preview_settlement_rule'){
        if(!window.__endReadyRule)throw new Error('当前账期没有可结转的来源科目发生额')
        if(window.__endPreviewFail)throw new Error('模拟结转预览失败')
        return{ruleId:'rule',ruleName:'损益结转',periodId:args.periodId,periodLabel:'2026-11',voucherDate:'2026-11-30',voucherWordId:'word',voucherWordName:'记',targetAccountCode:'3031',summary:'独立结转预览',entries:[{accountCode:'5001',accountName:'收入',direction:'debit',amount:0.29,summary:'独立结转预览',auxiliaryItems:[{auxiliary_category_id:'department',auxiliary_item_id:'finance'},{auxiliary_category_id:'project',auxiliary_item_id:'project-a'}],auxiliaryLabel:'部门 / 财务部；项目 / 项目甲'},{accountCode:'3031',accountName:'本年利润',direction:'credit',amount:0.29,summary:'独立结转预览',auxiliaryItems:[],auxiliaryLabel:'未设置辅助'}],totalDebit:0.29,totalCredit:0.29,totalAmount:0.29}
      }
      if(command==='create_settlement_voucher_draft'){
        if(window.__endWriteFail)throw new Error('模拟结转写入失败')
        if(window.__endDelayWrite){window.__endDelayWrite=false;await new Promise(resolve=>window.__endReleaseWrite=resolve);window.__endCompleted.push('old-write')}
        window.__endRows.push({...window.__endRows[0],id:'end-settlement',voucher_number:'记字第206号',sequence_num:206,is_settlement:1,settlement_rule_id:'rule',status:'draft'})
        return{id:'end-settlement',voucherNumber:'记字第206号',ruleId:'rule',totalDebit:0.29,totalCredit:0.29}
      }
      if(command==='close_period'){if(window.__endWriteFail)throw new Error('模拟结账失败');if(data.currencyChecks[window.__endFxScenario||'unused'].status==='blocked')throw new Error('外币期末完整性未通过：'+data.currencyChecks[window.__endFxScenario].detail);if(window.__endDelayClose){window.__endDelayClose=false;await new Promise(resolve=>window.__endReleaseClose=resolve);window.__endCompleted.push('old-close')}window.__endPeriod={...window.__endPeriod,status:'closed',closed_by:'实际结账人',closed_at:'2026-11-30'};return window.__endPeriod}
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if(command==='create_export_job')return{...args.input,id:'end-export',operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z',expires_at:null}
      window.__endUnexpected.push(command);throw new Error('Unexpected period IPC: '+command)
    }}
    const original=window.__TAURI_INTERNALS__.invoke;window.__endPending=0;window.__TAURI_INTERNALS__.invoke=async(...args)=>{window.__endPending++;try{return await original(...args)}finally{window.__endPending--}}
  },data)
  const page=await context.newPage();page.setDefaultTimeout(8000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/__end-test',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"end-actor",username:"ui-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/period-closing");await import("/src/main.tsx");</script></body></html>'}))
  await page.goto(baseUrl+'/__end-test')
  let scenes=0,xlsxDownloads=0
  const root=page.locator('[data-operational-export-root]')
  const flag=(key,value)=>page.evaluate(([key,value])=>window[key]=value,[key,value])
  const refresh=()=>root.getByRole('button',{name:'刷新结账预检',exact:true}).click()
  const riskRefresh=()=>root.getByRole('button',{name:'刷新风险检查',exact:true}).click()
  const nav=label=>page.getByRole('navigation',{name:'期末处理视图',exact:true}).getByRole('button',{name:label,exact:true}).click()
  const selectCompany=id=>page.evaluate(async id=>{const{useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.getState().selectCompany(id)},id)
  const navigate=path=>page.evaluate(path=>{history.pushState(null,'',path);dispatchEvent(new PopStateEvent('popstate'))},path)
  const audit=async(label,dialog=false,view=page)=>{
    if(process.env.PERIOD_END_SKIP_AUDIT==='1')return
    for(const theme of ['light','dark']){
      await view.evaluate(theme=>document.documentElement.classList.toggle('dark',theme==='dark'),theme)
      for(const width of [1440,1024,390]){
        await view.setViewportSize({width,height:1000});await view.addStyleTag({content:'*,*::before,*::after{transition:none!important;animation:none!important}'})
        assert.equal(await view.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+': page overflow')
        if(dialog)assert.equal(await view.getByRole('dialog').evaluate(node=>node.scrollWidth>node.clientWidth+1),false,label+': dialog overflow')
        const result=await new AxeBuilder({page:view}).include(dialog?'dialog[open]':'main main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row=>({id:row.id,targets:row.nodes.map(node=>node.target)})),[],label)
        if(label.startsWith('currency-'))await view.getByRole('link',{name:'处理检查 foreign-currency',exact:true}).filter({visible:true}).scrollIntoViewIfNeeded()
        await view.screenshot({path:'output/playwright/period-end-'+label+'-'+theme+'-'+width+'.png',fullPage:true});scenes++
      }
    }
    await view.setViewportSize({width:1440,height:1000});await view.evaluate(()=>document.documentElement.classList.remove('dark'))
  }
  const download=async(name,predicate)=>{
    const pending=page.waitForEvent('download');await root.getByRole('button',{name:'导出Excel',exact:true}).click();const file=await pending
    await file.saveAs('output/playwright/period-end-'+name+'.xlsx');const result=await readXlsxFile(await file.path());const rows=Array.isArray(result[0]?.data)?result[0].data:result
    assert.ok(rows.some(predicate),name);xlsxDownloads++
  }
  const count=command=>page.evaluate(command=>window.__endCalls.filter(row=>row.command===command).length,command)
  const closeButton=root.getByRole('button',{name:'确认结账',exact:true})
  await expect(root.getByText('205 张',{exact:true}).first()).toBeVisible();await expect(closeButton).toBeDisabled();await expect(root.getByText('1 张草稿凭证待审核',{exact:true}).first()).toBeVisible()
  assert.deepEqual([...new Set(await page.evaluate(()=>window.__endCalls.filter(row=>row.command==='query_vouchers').map(row=>row.args.input.page)))],[1,2,3])
  await audit('checks');await download('checks',row=>row.includes('凭证审核与平衡')&&row.includes('205 张')&&row.includes('阻断'))
  await nav('结转执行');await expect(root.getByText('无发生额',{exact:true})).toBeVisible();await expect(root.getByRole('button',{name:'预览结转 损益结转',exact:true})).toHaveCount(0);await audit('no-activity')
  await flag('__endReadyRule',true);await refresh();await expect(root.getByRole('button',{name:'预览结转 损益结转',exact:true})).toBeVisible()
  await download('rules',row=>row.includes('损益结转')&&row.includes(0.29))
  const openPreview=()=>root.getByRole('button',{name:'预览结转 损益结转',exact:true}).click()
  const preview=page.getByRole('dialog',{name:'结转分录预览',exact:true})
  await openPreview();await expect(preview.getByRole('table',{name:'结转预览分录',exact:true})).toContainText('5001');await expect(preview).toContainText('部门 / 财务部；项目 / 项目甲');await expect(preview.getByRole('textbox')).toHaveCount(0);await audit('settlement-preview',true)
  await flag('__endWriteFail',true);await preview.getByRole('button',{name:'生成结转草稿',exact:true}).click();await expect(preview.getByRole('alert')).toContainText('模拟结转写入失败');await expect(preview).toBeVisible();await flag('__endWriteFail',false)
  await preview.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await count('create_settlement_voucher_draft'),1)
  await flag('__endPreviewFail',true);await refresh();await expect(root.getByText('模拟结转预览失败',{exact:true})).toBeVisible();await expect(closeButton).toBeDisabled();await expect(root.getByRole('button',{name:'预览结转 损益结转',exact:true})).toHaveCount(0)
  await flag('__endPreviewFail',false);await refresh();await openPreview();await flag('__endDelayWrite',true);await preview.getByRole('button',{name:'生成结转草稿',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>typeof window.__endReleaseWrite)).toBe('function')
  await selectCompany('company-b');await expect(root).toContainText('隔离期末账套乙');await expect(preview).toHaveCount(0)
  await selectCompany(data.company.id);await expect(root.getByText('205 张',{exact:true}).first()).toBeVisible();await nav('结转执行');await openPreview()
  await page.evaluate(()=>window.__endReleaseWrite());await expect.poll(()=>page.evaluate(()=>window.__endCompleted.includes('old-write'))).toBe(true);await expect(preview).toBeVisible();await expect(preview.getByRole('alert')).toHaveCount(0)
  await preview.getByRole('button',{name:'取消',exact:true}).click();await refresh();await expect(root.getByRole('link',{name:'查看结转凭证 损益结转',exact:true})).toHaveAttribute('href','/vouchers/detail/end-settlement');await expect(closeButton).toBeDisabled();await audit('linked-draft')
  await page.evaluate(()=>window.__endRows.forEach(row=>row.status='approved'));await refresh();await expect(closeButton).toBeEnabled()
  await nav('结账检查')
  for(const scenario of ['difference','opposite','missing_quote','unknown_original','incomplete_currency','ambiguous_base','manual','historical_cost','base_only','zero']){
    await flag('__endFxScenario',scenario);await refresh();const row=root.getByRole('row').filter({has:page.getByRole('link',{name:'处理检查 foreign-currency',exact:true})}).filter({visible:true})
    if(['zero','base_only','historical_cost'].includes(scenario))await expect(closeButton).toBeEnabled();else await expect(closeButton).toBeDisabled()
    await expect(root.getByRole('link',{name:'处理检查 foreign-currency',exact:true}).filter({visible:true})).toHaveAttribute('href','/settings/currencies?view=revaluation')
    await audit('currency-'+scenario)
    if(scenario==='opposite')await download('currency-gross-difference',row=>row.includes('外币期末完整性')&&row.includes(1.75))
    if(['missing_quote','unknown_original','incomplete_currency','ambiguous_base','manual'].includes(scenario))await expect(row).toContainText('未取数')
  }
  await flag('__endMissingFx',true);await refresh();await expect(closeButton).toBeDisabled();await expect(root.getByText('外币完整性检查未取数，不能视为无差额',{exact:true}).filter({visible:true})).toBeVisible();await flag('__endMissingFx',false);await flag('__endFxScenario','unused');await refresh();await expect(closeButton).toBeEnabled()
  await nav('账表勾稽');await flag('__endBlocked',true);await refresh();await expect(root).toContainText('实际来源相差0.01元');await expect(closeButton).toBeDisabled();await audit('controls');await download('controls',row=>row.includes('凭证与账表核对')&&row.includes(0.01))
  await flag('__endBlocked',false);await flag('__endUnavailable',true);await refresh();await expect(root.getByText('未取数',{exact:true})).toHaveCount(3);await expect(closeButton).toBeDisabled();await audit('controls-unavailable')
  await flag('__endUnavailable',false);await refresh();await expect(closeButton).toBeEnabled()
  for(const [key,message] of [['__endVoucherFail','模拟第二页凭证读取失败'],['__endReconcileFail','模拟勾稽读取失败'],['__endPeriodReadFail','模拟账期读取失败'],['__endForeign','凭证不属于当前账套']]){
    await flag(key,true);await refresh();await expect(root.getByRole('alert')).toContainText(message);await expect(closeButton).toBeDisabled();await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await expect(root.getByText('206 张',{exact:true})).toHaveCount(0)
    if(key==='__endVoucherFail')await audit('read-error')
    await flag(key,false);await refresh();await expect(closeButton).toBeEnabled()
  }
  await flag('__endReleaseRead',null);await flag('__endDelayRead',true);await refresh();await expect.poll(()=>page.evaluate(()=>typeof window.__endReleaseRead)).toBe('function')
  await selectCompany('company-b');await expect(root).toContainText('隔离期末账套乙');await selectCompany(data.company.id);await expect(closeButton).toBeEnabled();await page.evaluate(()=>window.__endReleaseRead());await expect.poll(()=>page.evaluate(()=>window.__endCompleted.includes('old-read'))).toBe(true);await expect.poll(()=>page.evaluate(()=>window.__endPending)).toBe(0);await expect(closeButton).toBeEnabled();await expect(root.getByText('206 张',{exact:true}).first()).toBeVisible()
  await nav('结账检查');await closeButton.click();const confirmation=page.getByRole('dialog',{name:'结账确认',exact:true});const lock=confirmation.getByRole('button',{name:'确认锁定账期',exact:true});const acknowledgement=confirmation.getByRole('checkbox',{name:'确认锁定本账期，后续更改须先受控反结账',exact:true})
  await expect(lock).toBeDisabled();await audit('close-confirmation',true);await confirmation.getByRole('button',{name:'取消',exact:true}).click(); await expect(page.getByRole('alertdialog')).toHaveCount(0);assert.equal(await count('close_period'),0)
  await closeButton.click();await acknowledgement.check();await flag('__endFxScenario','difference');await lock.click();await expect(confirmation.getByRole('alert')).toContainText('外币期末完整性未通过');assert.equal(await page.evaluate(()=>window.__endPeriod.status),'open');await confirmation.getByRole('button',{name:'取消',exact:true}).click(); await expect(page.getByRole('alertdialog')).toHaveCount(0);await refresh();await expect(closeButton).toBeDisabled();await flag('__endFxScenario','unused');await refresh();await expect(closeButton).toBeEnabled()
  await closeButton.click();await acknowledgement.check();await flag('__endWriteFail',true);await lock.click();await expect(confirmation.getByRole('alert')).toContainText('模拟结账失败');await expect(acknowledgement).toBeChecked();await flag('__endWriteFail',false)
  await flag('__endDelayClose',true);await lock.click();await expect.poll(()=>page.evaluate(()=>typeof window.__endReleaseClose)).toBe('function');await selectCompany('company-b');await expect(confirmation).toHaveCount(0);await page.evaluate(()=>window.__endReleaseClose());await expect.poll(()=>page.evaluate(()=>window.__endCompleted.includes('old-close'))).toBe(true)
  assert.equal(await page.evaluate(async()=>{const{usePeriodStore}=await import('/src/stores/periodStore.ts');return usePeriodStore.getState().periods.find(row=>row.company_id==='company-b')?.status}),'open')
  await selectCompany(data.company.id);await expect(page.getByRole('button',{name:'2026-11',exact:true})).toBeVisible()
  await expect(root).toContainText('已结账，只读');await expect(closeButton).toBeDisabled();await nav('结转执行');const previewCalls=await count('preview_settlement_rule');await refresh();await expect(root).toContainText('已审核');assert.equal(await count('preview_settlement_rule'),previewCalls);await audit('closed')

  await navigate('/risk-check');await expect(root.getByRole('heading',{name:'风险检查',exact:true})).toBeVisible();await expect(root.getByRole('button',{name:'查看风险 invoice-invoice-1 发票资料状态异常',exact:true}).first()).toBeVisible()
  const riskTab=label=>page.getByRole('navigation',{name:'风险来源分组',exact:true}).getByRole('button',{name:label,exact:true}).click()
  await flag('__endFxScenario','manual');await riskRefresh();await riskTab('账表控制');await root.getByRole('button',{name:'查看风险 control-foreign_currency_closing 外币期末完整性',exact:true}).filter({visible:true}).click()
  const fxRisk=page.getByRole('dialog',{name:'风险检查详情',exact:true});await expect(fxRisk.getByText('未提供',{exact:true})).toHaveCount(3);await expect(fxRisk.getByRole('link',{name:'打开外币核对',exact:true})).toHaveAttribute('href','/settings/currencies?view=revaluation');await audit('risk-foreign-currency',true);await fxRisk.getByRole('button',{name:'关闭窗口',exact:true}).click();await flag('__endFxScenario','unused');await riskRefresh();await riskTab('全部')
  await page.evaluate(()=>{window.__endRows[204].status='draft';window.__endRows[0].total_debit=-0.29;window.__endRows[0].total_credit=-0.28;window.__endBlocked=true});await riskRefresh();await expect(root.getByText('206 / 1 张',{exact:true})).toBeVisible();await audit('risk-register');await download('risks',row=>row.includes('记字第001号')&&row.includes(-0.29)&&row.includes(-0.01))
  const riskDetail=page.getByRole('dialog',{name:'风险检查详情',exact:true})
  await root.getByRole('button',{name:'查看风险 voucher-balance-end-v1 凭证借贷平衡异常',exact:true}).first().click();await expect(riskDetail.getByRole('link',{name:'查看原凭证',exact:true})).toHaveAttribute('href','/vouchers/detail/end-v1');await expect(riskDetail.getByRole('button',{name:/保存/})).toHaveCount(0);await expect(riskDetail).toContainText('-0.29');await audit('risk-voucher',true);await riskDetail.getByRole('button',{name:'关闭窗口',exact:true}).click()
  await riskTab('发票');await root.getByRole('button',{name:'查看风险 invoice-invoice-1 发票资料状态异常',exact:true}).first().click();await expect(riskDetail).toContainText('原销售方');await expect(riskDetail).toContainText('不作为结账阻断');await expect(riskDetail.getByRole('link',{name:'打开进项台账',exact:true})).toHaveAttribute('href','/invoices/input');await audit('risk-invoice',true);await riskDetail.getByRole('button',{name:'关闭窗口',exact:true}).click()
  await root.getByRole('combobox',{name:'筛选风险结果',exact:true}).selectOption('closing');await expect(root).toContainText('当前筛选没有检查事项');await root.getByRole('combobox',{name:'筛选风险结果',exact:true}).selectOption('all')
  await riskTab('全部');await root.getByRole('textbox',{name:'搜索风险依据',exact:true}).fill('记字第205');await expect(root.getByRole('button',{name:'查看风险 voucher-draft-end-v205 草稿凭证待审核',exact:true}).first()).toBeVisible();await expect(root.getByRole('button',{name:'查看风险 invoice-invoice-1 发票资料状态异常',exact:true})).toHaveCount(0);await root.getByRole('textbox',{name:'搜索风险依据',exact:true}).fill('')
  await riskTab('账表控制');await flag('__endUnavailable',true);await riskRefresh();await root.getByRole('button',{name:'查看风险 control-book 凭证与账表核对',exact:true}).first().click();await expect(riskDetail.getByText('未提供',{exact:true})).toHaveCount(3);await expect(riskDetail).toContainText('当前环境缺少完整账簿');await audit('risk-control',true);await riskDetail.getByRole('button',{name:'关闭窗口',exact:true}).click();await download('unknown-controls',row=>row.includes('凭证与账表核对')&&row.filter(value=>value==='未提供').length===3)
  await flag('__endUnavailable',false);await flag('__endInvoiceFail',true);await riskRefresh();await expect(root.getByRole('alert')).toContainText('模拟发票读取失败');await expect(root.getByRole('button',{name:'查看风险 control-book 凭证与账表核对',exact:true})).toHaveCount(0);await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await audit('risk-error');await flag('__endInvoiceFail',false);await riskRefresh();await expect(root.getByRole('button',{name:'查看风险 control-book 凭证与账表核对',exact:true}).first()).toBeVisible()
  await flag('__endReleaseRead',null);await flag('__endDelayRead',true);await riskRefresh();await expect.poll(()=>page.evaluate(()=>typeof window.__endReleaseRead)).toBe('function');await selectCompany('company-b');await expect(root).toContainText('隔离期末账套乙');await selectCompany(data.company.id)
  await expect(page.getByRole('button',{name:'2026-11',exact:true})).toBeVisible()
  await expect(root.getByText('206 / 1 张',{exact:true})).toBeVisible();await page.evaluate(()=>window.__endReleaseRead());await expect.poll(()=>page.evaluate(()=>window.__endCompleted.filter(value=>value==='old-read').length)).toBe(2);await expect.poll(()=>page.evaluate(()=>window.__endPending)).toBe(0);await expect(root).not.toContainText('过期读取操作者');await expect(root.getByText('206 / 1 张',{exact:true})).toBeVisible()
  await page.evaluate(()=>{window.__endRows=[];window.__endInvoiceRows=[];window.__endBlocked=false});await riskRefresh();await riskTab('全部');await expect(root.getByText('0 / 0 张',{exact:true})).toBeVisible();await expect(root.getByText('本期没有可检查凭证，不记为通过',{exact:true}).first()).toBeVisible();await audit('risk-empty')
  const previewContext=await browser.newContext({viewport:{width:1440,height:1000}})
  await previewContext.addInitScript(data=>{
    if(localStorage.getItem('__periodEndSeeded'))return
    localStorage.setItem('__periodEndSeeded','1');localStorage.setItem('accounting-preview-companies-v1',JSON.stringify([data.company]));localStorage.setItem('accounting-preview-periods-v1',JSON.stringify([data.period]));localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:data.company.id,periodId:data.period.id}));localStorage.setItem('accounting-preview-invoices-v1','[]');localStorage.setItem('accounting-preview-settlement-rules-v1','[]')
    localStorage.setItem('accounting-preview-vouchers-v1',JSON.stringify([{id:'preview-red',company_id:data.company.id,period_id:data.period.id,voucher_word_id:'word',voucher_number:'记字第001号',sequence_num:1,voucher_date:'2026-11-12',summary:'实际红字预览',status:'approved',total_debit:-0.29,total_credit:-0.29,is_settlement:0,settlement_rule_id:null,is_deleted:0,attachment_count:0,version:1,created_by:'原登记人',created_at:'2026-11-12',entries:[{id:'red-debit',voucher_id:'preview-red',line_number:1,account_code:'1002',account_name:'银行存款',direction:'debit',amount:-0.29,summary:'实际红字预览'},{id:'red-credit',voucher_id:'preview-red',line_number:2,account_code:'2203',account_name:'预收账款',direction:'credit',amount:-0.29,summary:'实际红字预览'}]}]))
  },data)
  const browserPreview=await previewContext.newPage();browserPreview.setDefaultTimeout(8000);browserPreview.on('pageerror',error=>errors.push(error.message));await browserPreview.goto(baseUrl+'/period-closing')
  const previewRoot=browserPreview.locator('[data-operational-export-root]');await expect(previewRoot.getByText('1 张',{exact:true}).first()).toBeVisible();await expect(previewRoot.getByRole('button',{name:'确认结账',exact:true})).toBeDisabled()
  const original=await browserPreview.evaluate(()=>localStorage.getItem('accounting-preview-periods-v1'))
  await browserPreview.getByRole('navigation',{name:'期末处理视图',exact:true}).getByRole('button',{name:'账表勾稽',exact:true}).click();await expect(previewRoot.getByText('未取数',{exact:true})).toHaveCount(12);await expect(previewRoot.getByText(/浏览器预览不保存完整科目余额账簿/)).toHaveCount(4);await audit('browser-unavailable',false,browserPreview)
  assert.equal(await browserPreview.evaluate(()=>localStorage.getItem('accounting-preview-periods-v1')),original)
  await browserPreview.evaluate(()=>{history.pushState(null,'','/risk-check');dispatchEvent(new PopStateEvent('popstate'))});await expect(previewRoot.getByRole('heading',{name:'风险检查',exact:true})).toBeVisible();await expect(previewRoot.getByRole('button',{name:'查看风险 voucher-balance-preview-red 凭证借贷平衡异常',exact:true})).toHaveCount(0);await audit('browser-risk',false,browserPreview)
  await browserPreview.evaluate(()=>localStorage.setItem('accounting-preview-periods-v1','{bad'));await previewRoot.getByRole('button',{name:'刷新风险检查',exact:true}).click();await expect(previewRoot.getByRole('alert')).toBeVisible();await expect(previewRoot.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await previewContext.close()
  assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>window.__endUnexpected),[])
  console.log(JSON.stringify({result:'passed',scenes,xlsxDownloads,allVoucherPages:true,signedAmounts:true,scopeIsolation:true,incompletePreviewBlocksClosing:true,realDatabaseWrites:false}));await context.close()
}finally{await browser.close();try{await gateway?.stop()}finally{if(server)await stopProcessTree(server)}}
