import assert from 'node:assert/strict'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {chromium,expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import {buildValuationPositions} from '../src/lib/currencyValuationWorkflow.js'
import {expectedRevaluationPlan,validateRevaluationPreviewReceipt} from '../src/lib/currencyRevaluationWorkflow.js'
import {spawnNpm,stopProcessTree} from './spawn-npm.mjs'

const dev=process.env.REVALUATION_TEST_URL||'http://127.0.0.1:1507',production='http://127.0.0.1:1508',servers=[],fixturePath=process.cwd()+'/tmp/currency-revaluation-native-fixture.json'
let browser,scenes=0,downloads=0
async function server(base,preview=false){try{if((await fetch(base)).ok)return}catch{}const u=new URL(base),child=spawnNpm(['run',preview?'preview':'dev','--','--host',u.hostname,'--port',u.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'});servers.push(child);for(let i=0;i<100;i++){try{if((await fetch(base)).ok)return}catch{}await new Promise(r=>setTimeout(r,200))}throw Error('Server did not start '+base)}
const rebuilt=source=>({source,...buildValuationPositions(source),fingerprint:createHash('sha256').update(JSON.stringify(source)).digest('hex'),checked_at:new Date().toISOString()})
try{
  execFileSync('cargo',['test','--offline','--manifest-path','src-tauri/Cargo.toml','revaluation_preview_preserves_source_quantity_and_posts_no_money','--','--test-threads=1'],{env:{...process.env,REVALUATION_UI_FIXTURE_PATH:fixturePath},stdio:'pipe'})
  const fixture=JSON.parse(fs.readFileSync(fixturePath,'utf8'))
  validateRevaluationPreviewReceipt(fixture.preview,fixture.preview.input,fixture.book,[fixture.preview.word])
  await server(dev);await server(production,true);fs.mkdirSync('output/playwright',{recursive:true});browser=await chromium.launch({headless:true})
  const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true})
  await context.exposeBinding('__revalRebuild',(_,source)=>rebuilt(source))
  await context.exposeBinding('__revalPlan',(_,input,book,words)=>{
    if(JSON.stringify(input)===JSON.stringify(fixture.preview.input)&&book.fingerprint===fixture.book.fingerprint)return fixture.preview
    const p=expectedRevaluationPlan(input,book,words);return {...p,plan_fingerprint:createHash('sha256').update(JSON.stringify(p)).digest('hex'),checked_at:new Date().toISOString()}
  })
  await context.addInitScript(fixture=>{
    const company={id:'a',code:'REV-A',name:'调汇预览验收（隔离数据）',accounting_system:'small_enterprise',tax_type:'small',is_active:1,is_deleted:0,enable_year:2026,enable_month:11}
    localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:'a',periodId:'current'}));sessionStorage.setItem('auth_token',crypto.randomUUID())
    window.__revalCalls=[];window.__revalUnexpected=[];window.__revalDone=[]
    const source=()=>{const s=structuredClone(fixture.book.source)
      if(window.__revalClosed){s.period.status='closed';s.periods=s.periods.map(p=>p.id==='current'?s.period:p)}
      if(window.__revalManual)s.policies[0].treatment='manual'
      if(window.__revalNegative)s.closing_rates[0].exchange_rate=7
      if(window.__revalZero)s.closing_rates[0].exchange_rate=7.11904762
      if(window.__revalMissing)s.entries.find(e=>e.id==='e-current').original_amount=null
      if(window.__revalAux){s.categories.push({id:'dept',company_id:'a',code:'DEP',name:'部门'});s.items.push({id:'actual-finance-id',company_id:'a',category_id:'dept',code:'FIN',name:'财务部',is_enabled:1});s.links.push({id:'dept-link',company_id:'a',account_code:'6603',auxiliary_category_id:'dept',is_required:1})}
      if(window.__revalLong){s.accounts.find(a=>a.code==='6603').name='W'.repeat(200);s.entries.find(e=>e.id==='e-current').voucher_number='LONG'.repeat(60)}
      return s
    }
    const current=async()=>{if(!['Closed','Manual','Negative','Zero','Missing','Aux','Long'].some(k=>window['__reval'+k]))return structuredClone(fixture.book);return window.__revalRebuild(source())}
    window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
      window.__revalCalls.push({command,args})
      if(command==='get_companies'){await new Promise(r=>setTimeout(r,100));return[company,{...company,id:'b',code:'REV-B',name:'隔离账套乙'}]}
      if(['get_accounting_periods','ensure_periods'].includes(command))return fixture.book.source.periods.map(p=>args.companyId==='a'?p:{...p,id:p.id+'-b',company_id:'b'})
      if(command==='get_account_codes')return source().accounts
      if(command==='get_currencies')return source().currencies
      if(command==='get_voucher_words')return[fixture.preview.word]
      if(command==='get_operation_audit_logs')return[]
      if(['get_currency_valuation_sources','get_currency_revaluation_context'].includes(command)){
        if(window.__revalReadFail)throw Error('模拟调汇来源读取失败');if(args.companyId==='b')throw Error('隔离账套乙无调汇来源')
        const result=await current()
        if(window.__revalDelayRead){window.__revalDelayRead=false;await new Promise(r=>window.__revalReleaseRead=r);window.__revalDone.push('read')}
        return command==='get_currency_revaluation_context'?{company_id:'a',period:result.source.period,book:result,words:[fixture.preview.word],batches:[],source_error:null}:result
      }
      if(command==='preview_currency_revaluation'){
        if(window.__revalFail)throw Error('模拟调汇预览失败')
        let book=await current()
        if(window.__revalStale)book={...book,fingerprint:'0'.repeat(64)}
        const result=await window.__revalPlan(args.input,book,[fixture.preview.word])
        if(window.__revalDelayPlan){window.__revalDelayPlan=false;await new Promise(r=>window.__revalReleasePlan=r);window.__revalDone.push('plan')}
        if(window.__revalBadReceipt){const changed=structuredClone(result);changed.lines[0].amount=99;return changed}
        return result
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if(command==='create_export_job')return{...args.input,id:crypto.randomUUID(),operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z',expires_at:null}
      window.__revalUnexpected.push(command);throw Error('Unexpected revaluation IPC '+command)
    }}
  },fixture)
  const page=await context.newPage(),runtime=[],external=[];page.setDefaultTimeout(10000);page.on('pageerror',e=>runtime.push(e.message))
  await context.route('**/*',route=>{const u=new URL(route.request().url());if(['http:','https:'].includes(u.protocol)&&u.origin!==new URL(dev).origin){external.push(u.origin);return route.abort()}return route.continue()})
  await page.route('**/__reval-test',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import{injectIntoGlobalHook}from"/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>t=>t;const{useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"reval-actor",username:"revaluation-reviewer",realName:"调汇复核员",role:"admin",permissions:[]}});history.replaceState(null,"","/settings/currencies?view=revaluation");await import("/src/main.tsx");</script></body></html>'}))
  await page.goto(dev+'/__reval-test')
  const root=page.locator('main').last(),dialog=page.getByRole('dialog'),button=name=>root.getByRole('button',{name,exact:true}).filter({visible:true}).first(),form=root.getByRole('form',{name:'期末调汇条件'}),plan=root.getByRole('region',{name:'调汇待复核分录'}),flag=(key,value)=>page.evaluate(([k,v])=>window[k]=v,[key,value]),refresh=()=>button('刷新调汇来源').click(),calculate=()=>button('预览调汇分录').click(),close=()=>dialog.getByRole('button',{name:'关闭窗口',exact:true}).click()
  const audit=async(label,modal=false)=>{for(const theme of ['light','dark'])for(const width of [1440,1024,390]){
    await page.setViewportSize({width,height:1000});await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+' page overflow')
    assert.equal(await(modal?dialog:root).evaluate(n=>n.scrollWidth>n.clientWidth+1),false,label+' local overflow')
    const result=await new AxeBuilder({page}).include(modal?'dialog[open]':'main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],label+' accessibility')
    if(theme==='dark'){assert.deepEqual(await(modal?dialog:root).evaluate(root=>[root,...root.querySelectorAll('*')].filter(n=>{const r=n.getBoundingClientRect(),c=getComputedStyle(n).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);return r.width*r.height>10000&&c&&c.slice(1).every(v=>Number(v)>190)}).map(n=>n.tagName)),[]);if([1440,390].includes(width)&&['conditions','ready','readonly'].includes(label))await page.screenshot({path:`output/playwright/revaluation-${label}-${width}.png`,fullPage:true})}
    scenes++
  }await page.setViewportSize({width:1440,height:1000})}
  await expect(button('预览调汇分录')).toBeEnabled();await audit('conditions')
  await form.getByRole('combobox',{name:'调汇凭证字',exact:true}).selectOption('word')
  const choose=async(name,text)=>{const box=form.getByRole('combobox',{name,exact:true});await box.fill(text);await box.press('ArrowDown');await box.press('Enter')}
  await choose('调汇损益科目','汇兑');await form.getByRole('textbox',{name:'调汇依据',exact:true}).fill(fixture.preview.input.source);await calculate();await expect(plan.getByRole('heading',{name:'待复核分录',exact:true})).toBeVisible();await audit('ready')
  const key=fixture.preview.positions[0].position_key
  await plan.getByRole('button',{name:'查看调汇来源 '+key,exact:true}).filter({visible:true}).first().click();await expect(dialog.locator('input,textarea,select')).toHaveCount(0);await expect(dialog.getByText('75.60',{exact:true})).toBeVisible();await expect(dialog.getByText('10.5',{exact:true})).toBeVisible();await audit('readonly',true);await close()
  const pending=page.waitForEvent('download');await button('导出Excel').click();const file='output/playwright/revaluation-preview.xlsx';await(await pending).saveAs(file);downloads++;const sheet=(await readXlsxFile(file))[0].data,sourceRow=sheet.find(r=>r[0]===1),offsetRow=sheet.find(r=>r[0]===2);assert.equal(sourceRow[5],'USD');assert.equal(sourceRow[6],0.85);assert.equal(sourceRow[8],0);assert.equal(offsetRow[7],0.85);assert.equal(offsetRow[8],null)
  await form.getByRole('textbox',{name:'调汇依据',exact:true}).fill('复核依据已修改');await expect(plan).toHaveCount(0);await expect(button('导出Excel')).toBeDisabled();await flag('__revalFail',true);await calculate();await expect(form.getByRole('alert')).toContainText('模拟调汇预览失败');await expect(form.getByRole('textbox',{name:'调汇依据',exact:true})).toHaveValue('复核依据已修改');await audit('failed conditions');await flag('__revalFail',false);await calculate();await expect(plan).toBeVisible()
  await flag('__revalBadReceipt',true);await calculate();await expect(form.getByRole('alert').filter({hasText:'回读不一致'}).first()).toBeVisible();await expect(button('预览调汇分录')).toBeDisabled();await expect(plan).toHaveCount(0);await flag('__revalBadReceipt',false);await button('重新读取实际来源').click();await expect(button('预览调汇分录')).toBeEnabled()
  await flag('__revalStale',true);await calculate();await expect(form.getByRole('alert')).toContainText('来源已变化');await expect(plan).toHaveCount(0);await flag('__revalStale',false)
  await flag('__revalAux',true);await refresh();await expect(form.getByRole('combobox',{name:'调汇对方辅助 dept',exact:true})).toBeVisible();await calculate();await expect(form.getByRole('alert')).toContainText('辅助');await choose('调汇对方辅助 dept','财务');await calculate();await expect(plan).toBeVisible();await audit('actual auxiliary');await flag('__revalAux',false);await refresh();await expect(form.getByRole('alert')).toContainText('原选择待重新确认');await button('重新确认辅助项目').click()
  await flag('__revalNegative',true);await refresh();await calculate();await expect(plan).toContainText('1.25');await audit('negative difference');await flag('__revalNegative',false);await flag('__revalZero',true);await refresh();await calculate();await expect(plan.getByRole('heading',{name:'无损益调汇差额',exact:true})).toBeVisible();await expect(button('导出Excel')).toBeDisabled();await audit('zero difference');await flag('__revalZero',false)
  await flag('__revalManual',true);await refresh();await calculate();await expect(form.getByRole('alert')).toContainText('专项');await form.getByRole('checkbox').check();await calculate();await expect(plan.getByRole('heading',{name:'仅有专项处理项目',exact:true})).toBeVisible();await plan.getByText(/^不纳入项目/).click();await expect(plan.getByText('无辅助项目 · 专项处理，不纳入',{exact:true})).toBeVisible();await audit('manual exclusion');await flag('__revalManual',false);await refresh()
  await flag('__revalMissing',true);await refresh();await expect(button('预览调汇分录')).toBeDisabled();await audit('missing original');await flag('__revalMissing',false);await flag('__revalClosed',true);await refresh();await expect(button('预览调汇分录')).toBeDisabled();await audit('closed period');await flag('__revalClosed',false);await refresh()
  const select=id=>page.evaluate(async id=>{const{useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.getState().selectCompany(id)},id)
  await flag('__revalDelayPlan',true);await calculate();await expect.poll(()=>page.evaluate(()=>typeof window.__revalReleasePlan)).toBe('function');await select('b');await expect(root.getByRole('alert')).toContainText('隔离账套乙');await select('a');await expect(button('预览调汇分录')).toBeEnabled();await form.getByRole('textbox',{name:'调汇依据',exact:true}).fill('新范围输入');await page.evaluate(()=>window.__revalReleasePlan());await expect.poll(()=>page.evaluate(()=>window.__revalDone.includes('plan'))).toBe(true);await expect(plan).toHaveCount(0);await expect(form.getByRole('textbox',{name:'调汇依据',exact:true})).toHaveValue('新范围输入')
  await flag('__revalDelayRead',true);await refresh();await expect.poll(()=>page.evaluate(()=>typeof window.__revalReleaseRead)).toBe('function');await select('b');await select('a');await expect(button('预览调汇分录')).toBeEnabled();await page.evaluate(()=>window.__revalReleaseRead());await expect.poll(()=>page.evaluate(()=>window.__revalDone.includes('read'))).toBe(true);await expect(form.getByRole('textbox',{name:'调汇依据',exact:true})).toHaveValue('')
  await flag('__revalLong',true);await refresh();await form.getByRole('combobox',{name:'调汇凭证字',exact:true}).selectOption('word');await choose('调汇损益科目','WWWW');await form.getByRole('textbox',{name:'调汇依据',exact:true}).fill('L'.repeat(200));await calculate();await expect(plan).toBeVisible();await audit('long original data');await flag('__revalLong',false);await refresh()
  await button('规则与日志').click();await expect(dialog.getByText('暂无操作记录。',{exact:true})).toBeVisible();await audit('rules and actual empty logs',true);await close()
  await flag('__revalReadFail',true);await refresh();await expect(root.getByRole('alert')).toContainText('来源读取失败');await audit('source read failure');await flag('__revalReadFail',false);await refresh();assert.deepEqual(await page.evaluate(()=>window.__revalUnexpected),[]);assert.equal(await page.evaluate(()=>window.__revalCalls.filter(c=>/^(create|save|approve|reverse|delete)_/.test(c.command)&&c.command!=='create_export_job').length),0,'preview must not write financial data');assert.deepEqual(runtime,[]);assert.deepEqual(external,[]);await context.close()
  const compiled=await browser.newContext({viewport:{width:1440,height:1000}})
  await compiled.addInitScript(fixture=>{if(localStorage.getItem('__revalSeed'))return;localStorage.setItem('__revalSeed','1');const s=fixture.book.source,c={id:'a',code:'REV-PREVIEW',name:'调汇预览只读验收',accounting_system:'small_enterprise',tax_type:'small',is_active:1,is_deleted:0,enable_year:2026,enable_month:11};for(const[k,v]of Object.entries({'accounting-preview-companies-v1':[c],'accounting-preview-periods-v1':s.periods,'accounting-workspace-selection-v1':{companyId:'a',periodId:'current'},'accounting-preview-account-code-data-v1':s.accounts,'accounting-preview-currencies-v1':s.currencies}))localStorage.setItem(k,JSON.stringify(v))},fixture)
  const prod=await compiled.newPage();for(const theme of ['light','dark'])for(const width of [1440,390]){await prod.setViewportSize({width,height:1000});await prod.emulateMedia({colorScheme:theme});for(const reload of [false,true]){if(reload)await prod.reload();else await prod.goto(production+'/settings/currencies?view=revaluation');const main=prod.locator('main').last();await expect(main.getByRole('heading',{name:'期末调汇',exact:true})).toBeVisible();await expect(main.getByRole('status').filter({hasText:'缺少完整正式账簿控制'})).toBeVisible();await expect(main.getByRole('button',{name:'预览调汇分录',exact:true})).toBeDisabled();assert.equal(await prod.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);scenes++}}await compiled.close()
  console.log(JSON.stringify({result:'passed',scenes,xlsxDownloads:downloads,nativeFixtureGenerated:true,nativePreviewReceiptMatched:true,sourceModuleInjectionForProduction:false,nativeIpcForProduction:false,runtimeErrors:runtime,externalRequests:external.length,financialWrites:false,buildHash:createHash('sha256').update(fs.readFileSync('dist/index.html')).digest('hex').slice(0,16)}))
}finally{await browser?.close();for(const child of servers)await stopProcessTree(child)}
