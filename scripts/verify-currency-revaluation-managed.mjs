import assert from 'node:assert/strict'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {chromium,expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import {managedRevaluationEntries,validateManagedRevaluationContext,validateManagedRevaluationDetail} from '../src/lib/currencyRevaluationManagedWorkflow.js'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'

const dev=process.env.MANAGED_REVALUATION_TEST_URL||'http://127.0.0.1:1509',production='http://127.0.0.1:1510',servers=[]
const joint=process.env.MANAGED_REVALUATION_JOINT==='1',prefix=joint?'joint-revaluation':'managed-revaluation'
let browser,scenes=0,downloads=0
async function server(base,preview=false){
  try{if((await fetch(base)).ok)return}catch{}
  const u=new URL(base),child=spawnNpm(['run',preview?'preview':'dev','--','--host',u.hostname,'--port',u.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'});servers.push(child)
  for(let i=0;i<100;i++){try{if((await fetch(base)).ok)return}catch{}await new Promise(r=>setTimeout(r,200))}throw Error('Server did not start '+base)
}
try{
  const fixturePath=process.cwd()+'/tmp/'+prefix+'-native.json'
  execFileSync('cargo',['test','--offline','--manifest-path','src-tauri/Cargo.toml',joint?'managed_joint_revaluation_full_lifecycle':'managed_revaluation_actual_commands','--','--test-threads=1'],{env:{...process.env,[joint?'JOINT_REVALUATION_UI_FIXTURE_PATH':'MANAGED_REVALUATION_UI_FIXTURE_PATH']:fixturePath},stdio:'pipe'})
  const fixture=JSON.parse(fs.readFileSync(fixturePath,'utf8'))
  for(const value of Object.values(fixture)){if(value?.batch)validateManagedRevaluationDetail(value,'a','current',value.batch.id);else if(value?.period)validateManagedRevaluationContext(value,'a','current')}
  await server(dev);await server(production,true);fs.mkdirSync('output/playwright',{recursive:true});browser=await chromium.launch({headless:true})
  const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true})
  await context.addInitScript(f=>{
    const company={id:'a',code:'MANAGED-FX',name:'受管调汇隔离验收',accounting_system:'small_enterprise',tax_type:'small',is_active:1,is_deleted:0,enable_year:2026,enable_month:11}
    localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:'a',periodId:'current'}));sessionStorage.setItem('auth_token',crypto.randomUUID())
    window.__managedStage='before';window.__managedCalls=[];window.__managedUnexpected=[];window.__managedDone=[]
    const contextKeys={before:'before',created:'draft_context',approved:'approved_context',undone:'undone_context',cancelled:'cancelled_context',second:'second_context',second_approved:'second_approved_context',reversed:'reversed_context'}
    const current=()=>{
      const c=structuredClone(f[contextKeys[window.__managedStage]])
      if(window.__managedNoBook){c.book=null;c.source_error='期末报价待修复'}
      if(window.__managedClosed){c.period.status='closed';if(c.book){c.book.source.period.status='closed';c.book.source.periods=c.book.source.periods.map(p=>p.id==='current'?c.period:p)}}
      if(window.__managedFutureClosed&&c.book){const next=c.book.source.periods.find(p=>p.start_date==='2027-01-01');if(next)next.status='closed';else c.book.source.periods.push({...c.period,id:'future-closed',period_year:2027,period_month:1,start_date:'2027-01-01',end_date:'2027-01-31',status:'closed'})}
      if(window.__managedLong)for(const b of c.batches){b.source_note='W'.repeat(200);b.voucher_number='LONG'.repeat(60);b.updated_by='复核人'.repeat(80)}
      return c
    }
    const detail=id=>{
      const stage=window.__managedStage
      if(id===f.created.batch.id)return structuredClone(['second','second_approved','reversed'].includes(stage)?f.cancelled:f[stage])
      return structuredClone(f[stage])
    }
    window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
      window.__managedCalls.push({command,args})
      if (command === 'get_trial_balance') return { items: [], total_opening_debit: 0, total_opening_credit: 0, total_period_debit: 0, total_period_credit: 0, total_cumulative_debit: 0, total_cumulative_credit: 0, total_closing_debit: 0, total_closing_credit: 0, is_balanced: true }
      if(command==='get_companies')return[company,{...company,id:'b',code:'MANAGED-B',name:'隔离账套乙'}]
      if(['get_accounting_periods','ensure_periods'].includes(command))return f.before.book.source.periods.map(p=>args.companyId==='a'?p:{...p,id:p.id+'-b',company_id:'b'})
      if(command==='get_account_codes')return f.before.book.source.accounts
      if(command==='get_currencies')return f.before.book.source.currencies
      if(command==='get_voucher_words')return f.before.words
      if(['get_business_tags','get_voucher_tag_ids','get_voucher_logs','get_common_digests','get_voucher_template_types','get_all_auxiliary_items','get_account_auxiliary_links','get_local_file_records'].includes(command))return[]
      const journals=()=>{const d=detail(window.__managedStage==='reversed'?f.second.batch.id:f.created.batch.id);return[d.journal,...(d.reversal?[d.reversal]:[])]}
      if(command==='get_voucher'){const j=journals().find(j=>j.voucher.id===args.id);return j?{...j.voucher,entries:j.entries}:null}
      if(command==='get_voucher_entries')return journals().find(j=>j.voucher.id===args.voucherId)?.entries||[]
      if(command==='query_vouchers'){const rows=journals().map(j=>({...j.voucher,entries:j.entries}));return{vouchers:rows,total:rows.length}}
      if(command==='get_operation_audit_logs')return window.__managedStage==='before'?[]:f.logs
      if(command==='get_currency_revaluation_context'){
        if(args.companyId==='b')throw Error('账套乙无调汇来源')
        if(window.__managedReadFail)throw Error('实际台账读取失败')
        const c=current();if(window.__managedDelayRead){window.__managedDelayRead=false;await new Promise(r=>window.__managedReleaseRead=r);window.__managedDone.push('read')}return c
      }
      if(command==='get_currency_revaluation_batch'){
        if(window.__managedDetailFail)throw Error('实际批次读取失败')
        const d=detail(args.id);if(window.__managedBadDetail)d.journal.entries[0].amount=99
        return d
      }
      if(command==='preview_currency_revaluation')return JSON.parse(f[window.__managedStage==='cancelled'?'second':'created'].batch.preview_json)
      const stages={create_currency_revaluation_draft:window.__managedStage==='cancelled'?'second':'created',approve_voucher:window.__managedStage==='second'?'second_approved':'approved',reverse_approve_voucher:'undone',delete_voucher:'cancelled',reverse_voucher:'reversed'}
      if(stages[command]){
        if(window.__managedWriteFail)throw Error('原生事务校验失败，已回滚')
        const next=stages[command]
        if(window.__managedDelayWrite){window.__managedDelayWrite=false;await new Promise(r=>window.__managedReleaseWrite=r);window.__managedDone.push('write')}
        window.__managedStage=next
        const result=structuredClone(command==='create_currency_revaluation_draft'?f[next]:command==='delete_voucher'?null:command==='reverse_voucher'?f[next].reversal.voucher:f[next].journal.voucher)
        if(window.__managedBadReceipt&&result){if(result.batch)result.journal.entries[0].amount=99;else result.total_debit=99}return result
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if(command==='create_export_job')return{...args.input,id:crypto.randomUUID(),operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:new Date().toISOString(),expires_at:null}
      window.__managedUnexpected.push(command);throw Error('Unexpected managed revaluation IPC '+command)
    }}
  },fixture)
  const page=await context.newPage(),runtime=[],external=[];page.setDefaultTimeout(12000);page.on('pageerror',e=>runtime.push(e.message))
  await context.route('**/*',route=>{const u=new URL(route.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==new URL(dev).origin){external.push(u.origin);return route.abort()}return route.continue()})
  await page.route('**/__managed-test',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import{injectIntoGlobalHook}from"/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>t=>t;const{useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"managed-reviewer",username:"ui-session",realName:"界面验收",role:"admin",permissions:[]}});history.replaceState(null,"","/settings/currencies?view=revaluation");await import("/src/main.tsx");</script></body></html>'}))
  await page.goto(dev+'/__managed-test')
  const root=page.locator('main').last(),panel=root.getByRole('region',{name:'受管调汇批次'}),dialog=page.getByRole('dialog'),form=root.getByRole('form',{name:'期末调汇条件'}),button=name=>root.getByRole('button',{name,exact:true}).filter({visible:true}).first(),flag=(k,v)=>page.evaluate(([k,v])=>window[k]=v,[k,v]),refresh=()=>button('刷新调汇来源').click(),close=()=>dialog.getByRole('button',{name:'关闭窗口',exact:true}).click()
  const audit=async(label,modal=false)=>{
    for(const theme of ['light','dark'])for(const width of [1440,1024,390]){
      await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+' page overflow')
      assert.equal(await(modal?dialog:root).evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+' local overflow')
      const aa=await new AxeBuilder({page}).include(modal?'dialog[open]':'main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(aa.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],label+' AA')
      if(theme==='dark')assert.deepEqual(await(modal?dialog:root).evaluate(n=>[n,...n.querySelectorAll('*')].filter(e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);return r.width*r.height>10000&&c&&c.slice(1).every(v=>Number(v)>190)}).map(n=>n.tagName)),[],label+' bright surface')
      if(theme==='dark'&&[1440,390].includes(width)&&['approved','red-readonly','long-history'].includes(label))await page.screenshot({path:`output/playwright/${prefix}-${label}-${width}.png`,fullPage:true})
      scenes++
    }await page.setViewportSize({width:1440,height:1000})
  }
  const calculate=async()=>{
    await form.getByRole('combobox',{name:'调汇凭证字',exact:true}).selectOption('word')
    const account=form.getByRole('combobox',{name:'调汇损益科目',exact:true});await account.fill('汇兑');await account.press('ArrowDown');await account.press('Enter')
    for(const selection of JSON.parse(fixture.created.batch.preview_json).input.offset_auxiliary_items){const item=fixture.before.book.source.items.find(i=>i.id===selection.auxiliary_item_id),picker=form.getByRole('combobox',{name:'调汇对方辅助 '+selection.auxiliary_category_id,exact:true});await picker.fill(item.code);await picker.press('ArrowDown');await picker.press('Enter')}
    await form.getByRole('textbox',{name:'调汇依据',exact:true}).fill(JSON.parse(fixture.created.batch.preview_json).input.source)
    await button('预览调汇分录').click();await expect(root.getByRole('region',{name:'调汇待复核分录'})).toBeVisible()
  }
  const action=async(name)=>{await panel.getByRole('button',{name,exact:true}).filter({visible:true}).first().click();await expect(dialog).toBeVisible()}
  const confirm=async(label)=>{const submit=dialog.getByRole('button',{name:'确认'+label,exact:true});await expect(submit).toBeDisabled();await dialog.getByRole('checkbox').check();await expect(submit).toBeEnabled();await submit.click();await expect(dialog).toHaveCount(0);await expect(panel).toBeVisible()}
  const first=fixture.created.batch.id,second=fixture.second.batch.id
  await expect(panel.getByText('暂无调汇批次。',{exact:true})).toBeVisible();await calculate();await audit('reviewed-plan')
  await button('生成调汇草稿').click();await audit('creation-confirmation',true);await confirm('生成调汇草稿')
  await expect(panel.getByText('版本 1',{exact:true}).filter({visible:true})).toBeVisible();await expect(button('生成调汇草稿')).toBeDisabled();await audit('draft')
  await action('审核调汇 '+first);await audit('approval-confirmation',true);await confirm('审核调汇凭证');await audit('approved')
  await action('查看调汇批次 '+first);await expect(dialog.locator('input,textarea,select')).toHaveCount(0);await expect(dialog.getByText(fixture.approved.batch.updated_by,{exact:true})).toBeVisible();await close()
  await action('反审核调汇 '+first);await confirm('反审核调汇凭证');await expect(panel.getByRole('button',{name:'审核调汇 '+first,exact:true}).filter({visible:true})).toBeDisabled();await audit('stale-after-undo')
  await action('作废调汇 '+first);await confirm('作废调汇草稿');await expect(panel.getByRole('button',{name:'审核调汇 '+first,exact:true})).toHaveCount(0)
  await calculate();await button('生成调汇草稿').click();await confirm('生成调汇草稿');await action('审核调汇 '+second);await confirm('审核调汇凭证')
  await action('红冲调汇 '+second);await audit('red-confirmation',true);await confirm('红冲调汇凭证');await action('查看调汇批次 '+second)
  await expect(dialog.getByRole('heading',{name:'红字凭证分录',exact:true})).toBeVisible();await expect(dialog.locator('input,textarea,select')).toHaveCount(0)
  const redEntries=managedRevaluationEntries(fixture.reversed,true)
  for(const row of redEntries){const article=dialog.getByRole('article',{name:'红字凭证分录 第'+row.line_num+'行',exact:true});await expect(article).toContainText(row.source_currency_label);await expect(article).toContainText(row.entry_auxiliary_label);await expect(article.getByText(row.direction==='debit'?'借方金额':'贷方金额',{exact:true}).locator('..').getByText(row.amount.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}),{exact:true})).toHaveCount(1);if(row.role==='carrying')await expect(article).toContainText('原币数量变动');else{await expect(article).toContainText(row.source_auxiliary_label);await expect(article.getByText('原币数量变动',{exact:true})).toHaveCount(0)}}
  await audit('red-readonly',true)
  const entryDownload=page.waitForEvent('download');await dialog.getByRole('region',{name:'红字凭证分录',exact:true}).getByRole('button',{name:'导出Excel',exact:true}).click();const entryPath=`output/playwright/${prefix}-red-entries.xlsx`;await(await entryDownload).saveAs(entryPath);downloads++
  const entrySheet=(await readXlsxFile(entryPath))[0].data,actualRows=entrySheet.filter(r=>typeof r[1]==='number');assert.equal(actualRows.length,redEntries.length)
  for(const row of redEntries){const actual=actualRows.find(r=>r[1]===row.line_num);assert.equal(actual[0],row.voucher_number);assert.equal(actual[6],row.source_currency_label);assert.equal(actual[7],row.source_currency_id);assert.equal(actual[8],row.source_auxiliary_label);assert.equal(actual[9],row.entry_auxiliary_label);assert.equal(actual[10],row.debit);assert.equal(actual[11],row.credit);assert.equal(actual[12],row.role==='carrying'?0:null);assert.equal(actual[13],row.source_original_balance);assert.equal(actual[15],row.source_target_balance)}
  await close()
  const download=page.waitForEvent('download');await panel.getByRole('button',{name:'导出Excel',exact:true}).click();const xlsx=`output/playwright/${prefix}-history.xlsx`;await(await download).saveAs(xlsx);downloads++
  const sheet=(await readXlsxFile(xlsx))[0].data;const red=sheet.find(r=>r[0]===fixture.second.journal.voucher.voucher_number),cancelled=sheet.find(r=>r[0]===fixture.created.journal.voucher.voucher_number);assert.equal(red[2],fixture.created.batch.total_debit);assert.equal(red[4],fixture.reversed.reversal.voucher.voucher_number);assert.ok(cancelled[1].includes('作废'));assert.equal(sheet.filter(r=>typeof r[2]==='number').length,2,'history must not invent an accumulated balance')
  await button('规则与日志').click();await expect(dialog.getByText('红冲调汇凭证',{exact:true})).toBeVisible();await audit('native-logs',true);await close()
  const stage=async(value)=>{await flag('__managedStage',value);await refresh();await expect(panel).toBeVisible()}
  const role=async(value,permissions=[])=>page.evaluate(async([role,permissions])=>{const{useAuthStore}=await import('/src/stores/authStore.ts');useAuthStore.setState(s=>({user:{...s.user,role,permissions}}))},[value,permissions])
  await stage('created');await role('viewer');await expect(panel.getByRole('button',{name:'审核调汇 '+first,exact:true}).filter({visible:true})).toBeDisabled();await expect(panel.getByRole('button',{name:'作废调汇 '+first,exact:true}).filter({visible:true})).toBeDisabled();await action('查看调汇批次 '+first);await close();await audit('viewer')
  await role('accountant');await expect(panel.getByRole('button',{name:'审核调汇 '+first,exact:true}).filter({visible:true})).toBeDisabled();await stage('before');await calculate();await expect(button('生成调汇草稿')).toBeEnabled()
  await role('custom_fx',[{resource:'vouchers',action:'view'}]);await expect(button('生成调汇草稿')).toBeDisabled();await role('custom_fx',[{resource:'vouchers',action:'view'},{resource:'vouchers',action:'create'}]);await expect(button('生成调汇草稿')).toBeEnabled();await role('admin')
  const active=async(v)=>page.evaluate(async v=>{const{useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.setState(s=>({companies:s.companies.map(c=>c.id==='a'?{...c,is_active:v}:c)}))},v)
  await active(0);await expect(button('生成调汇草稿')).toBeDisabled();await active(1)
  await stage('approved');await flag('__managedFutureClosed',true);await refresh();await expect(panel.getByRole('button',{name:'反审核调汇 '+first,exact:true}).filter({visible:true})).toBeDisabled();await flag('__managedFutureClosed',false)
  await flag('__managedNoBook',true);await stage('created');await expect(root.getByRole('alert').filter({hasText:'期末报价待修复'})).toBeVisible();await expect(panel.getByRole('button',{name:'审核调汇 '+first,exact:true}).filter({visible:true})).toBeDisabled();await expect(panel.getByRole('button',{name:'作废调汇 '+first,exact:true}).filter({visible:true})).toBeEnabled();await audit('source-error-history');await stage('approved');await expect(panel.getByRole('button',{name:'反审核调汇 '+first,exact:true}).filter({visible:true})).toBeEnabled();await flag('__managedNoBook',false)
  await flag('__managedClosed',true);await refresh();await expect(panel.getByRole('button',{name:'红冲调汇 '+first,exact:true}).filter({visible:true})).toBeDisabled();await audit('closed');await flag('__managedClosed',false);await stage('created')
  await flag('__managedDetailFail',true);await panel.getByRole('button',{name:'查看调汇批次 '+first,exact:true}).filter({visible:true}).click();await expect(panel.getByRole('alert')).toContainText('实际批次读取失败');await flag('__managedDetailFail',false)
  await flag('__managedBadDetail',true);await panel.getByRole('button',{name:'审核调汇 '+first,exact:true}).filter({visible:true}).click();await expect(panel.getByRole('alert')).toContainText('回读');await expect(dialog).toHaveCount(0);await flag('__managedBadDetail',false)
  await action('审核调汇 '+first);await flag('__managedWriteFail',true);await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'确认审核调汇凭证',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('已回滚');await expect(dialog.getByRole('button',{name:'确认审核调汇凭证',exact:true})).toBeDisabled();await audit('transaction-failure',true);await flag('__managedWriteFail',false);await dialog.getByRole('button',{name:'核对实际批次',exact:true}).click();await expect(dialog).toHaveCount(0)
  await stage('before');await calculate();await button('生成调汇草稿').click();await flag('__managedBadReceipt',true);await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'确认生成调汇草稿',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('回读');await expect(dialog.getByRole('button',{name:'确认生成调汇草稿',exact:true})).toBeDisabled();await flag('__managedBadReceipt',false);await dialog.getByRole('button',{name:'核对实际批次',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(button('生成调汇草稿')).toBeDisabled()
  const select=async id=>{
    await page.evaluate(async id=>{const{useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.getState().selectCompany(id)},id)
    await expect.poll(()=>page.evaluate(async id=>{const{usePeriodStore}=await import('/src/stores/periodStore.ts');return usePeriodStore.getState().periods.some(p=>p.company_id===id)},id)).toBe(true)
    await page.evaluate(async id=>{const{usePeriodStore}=await import('/src/stores/periodStore.ts');usePeriodStore.getState().setCurrentPeriod(id==='a'?'current':'current-b')},id)
  }
  await stage('before');await calculate();await button('生成调汇草稿').click();await dialog.getByRole('checkbox').check();await flag('__managedDelayWrite',true);await dialog.getByRole('button',{name:'确认生成调汇草稿',exact:true}).click();await expect.poll(()=>page.evaluate(()=>typeof window.__managedReleaseWrite)).toBe('function');await select('b');await expect(root.getByRole('alert')).toContainText('账套乙');await select('a');await expect(form).toBeVisible();await form.getByRole('textbox',{name:'调汇依据',exact:true}).fill('返回后保留的新输入');await page.evaluate(()=>window.__managedReleaseWrite());await expect.poll(()=>page.evaluate(()=>window.__managedDone.includes('write'))).toBe(true);await expect(form.getByRole('textbox',{name:'调汇依据',exact:true})).toHaveValue('返回后保留的新输入');await expect(dialog).toHaveCount(0);await refresh();await expect(button('生成调汇草稿')).toBeDisabled()
  await flag('__managedDelayRead',true);await refresh();await expect.poll(()=>page.evaluate(()=>typeof window.__managedReleaseRead)).toBe('function');await select('b');await select('a');await expect(form).toBeVisible();await form.getByRole('textbox',{name:'调汇依据',exact:true}).fill('读取期间的新输入');await page.evaluate(()=>window.__managedReleaseRead());await expect.poll(()=>page.evaluate(()=>window.__managedDone.includes('read'))).toBe(true);await expect(form.getByRole('textbox',{name:'调汇依据',exact:true})).toHaveValue('读取期间的新输入')
  await flag('__managedLong',true);await stage('reversed');await audit('long-history');await flag('__managedLong',false)
  await flag('__managedReadFail',true);await refresh();await expect(root.getByRole('alert')).toContainText('实际台账读取失败');await expect(panel).toHaveCount(0);await flag('__managedReadFail',false);await refresh()
  const navigate=path=>page.evaluate(path=>{history.pushState(null,'',path);dispatchEvent(new PopStateEvent('popstate'))},path)
  await flag('__managedStage','created');await navigate('/vouchers');await expect(root.getByRole('table',{name:'会计凭证清单',exact:true})).toBeVisible()
  const operations=root.getByRole('group',{name:fixture.created.journal.voucher.voucher_number+'操作',exact:true}).filter({visible:true})
  await expect(operations.getByRole('button',{name:'调汇台账',exact:true})).toBeVisible();for(const name of ['复制','审核','反审核','删除','红冲'])await expect(operations.getByRole('button',{name,exact:true})).toHaveCount(0)
  await audit('managed-voucher-list');await operations.getByRole('button',{name:'查看',exact:true}).click();await expect(root.getByRole('heading',{name:'会计凭证详情',exact:true})).toBeVisible()
  for(const name of ['复制','编辑草稿','审核','反审核','删除','红冲'])await expect(root.getByRole('button',{name,exact:true})).toHaveCount(0)
  await expect(root.getByRole('button',{name:'调汇台账',exact:true})).toBeVisible();await audit('managed-voucher-detail')
  await navigate('/vouchers/edit/'+fixture.created.journal.voucher.id);await expect(page).toHaveURL(new RegExp('/vouchers/detail/'+fixture.created.journal.voucher.id+'$'));await expect(root.getByRole('heading',{name:'会计凭证详情',exact:true})).toBeVisible()
  await flag('__managedStage','reversed');await navigate('/vouchers/detail/'+fixture.reversed.reversal.voucher.id);await expect(root.getByRole('button',{name:'调汇台账',exact:true})).toBeVisible();for(const name of ['复制','编辑草稿','审核','反审核','删除','红冲'])await expect(root.getByRole('button',{name,exact:true})).toHaveCount(0);await audit('managed-red-voucher-detail')
  assert.deepEqual(await page.evaluate(()=>window.__managedUnexpected),[]);assert.deepEqual(runtime,[]);assert.deepEqual(external,[]);await context.close()
  const compiled=await browser.newContext({viewport:{width:1440,height:1000}})
  await compiled.addInitScript(f=>{if(localStorage.getItem('__managedSeed'))return;localStorage.setItem('__managedSeed','1');const s=f.before.book.source,c={id:'a',code:'FX-PREVIEW',name:'调汇只读浏览器验收',accounting_system:'small_enterprise',tax_type:'small',is_active:1,is_deleted:0,enable_year:2026,enable_month:11};for(const[k,v]of Object.entries({'accounting-preview-companies-v1':[c],'accounting-preview-periods-v1':s.periods,'accounting-workspace-selection-v1':{companyId:'a',periodId:'current'},'accounting-preview-account-code-data-v1':s.accounts,'accounting-preview-currencies-v1':s.currencies}))localStorage.setItem(k,JSON.stringify(v))},fixture)
  const prod=await compiled.newPage();for(const theme of ['light','dark'])for(const width of [1440,390]){await prod.setViewportSize({width,height:1000});await prod.emulateMedia({colorScheme:theme});for(const reload of [false,true]){if(reload)await prod.reload();else await prod.goto(production+'/settings/currencies?view=revaluation');const main=prod.locator('main').last();await expect(main.getByRole('heading',{name:'期末调汇',exact:true})).toBeVisible();await expect(main.getByRole('button',{name:'生成调汇草稿',exact:true})).toBeDisabled();await expect(main.getByText('暂无调汇批次。',{exact:true})).toBeVisible();assert.equal(await prod.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);scenes++}}await compiled.close()
  console.log(JSON.stringify({result:'passed',scenes,xlsxDownloads:downloads,jointAuxiliaryMultiCurrency:joint,nativeLifecycleFixture:true,sourceModuleInjectionForProduction:false,nativeIpcForProduction:false,runtimeErrors:runtime,externalRequests:external.length,buildHash:createHash('sha256').update(fs.readFileSync('dist/index.html')).digest('hex').slice(0,16)}))
}finally{await browser?.close();for(const child of servers)await stopProcessTree(child)}
