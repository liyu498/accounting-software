import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'

const baseUrl=process.env.INVENTORY_STOCKTAKE_TEST_URL || 'http://127.0.0.1:1443'
let server
try{await fetch(baseUrl)}catch{
  const url=new URL(baseUrl);server=spawnNpm(['run','dev','--','--host',url.hostname,'--port',url.port,'--strictPort'],{cwd:process.cwd(),stdio:'ignore'})
  let ready=false
  for(let i=0;i<100;i++){try{if((await fetch(baseUrl)).ok){ready=true;break}}catch{}await new Promise(resolve=>setTimeout(resolve,200))}
  if(!ready){await stopProcessTree(server);throw new Error('Stocktake server did not start')}
}
const browser=await chromium.launch({headless:true});fs.mkdirSync('output/playwright',{recursive:true})
try{
  const data=accountingLayoutData();const context=await browser.newContext({viewport:{width:1440,height:1000}})
  await context.addInitScript(data=>{
    sessionStorage.setItem('auth_token',crypto.randomUUID());localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:data.company.id,periodId:data.period.id}))
    window.__stockCalls=[];window.__stockUnexpected=[];window.__stockCompleted=[]
    const base={company_id:data.company.id,period_id:data.period.id,period:'2026-11',stocktake_date:'2026-11-30',warehouse_id:'w1',warehouse_name:'仓库快照甲',status:'草稿',note:'现场盘点',source_movement_max_rowid:2,voucher_id:null,confirmed_at:null,confirmed_by:null,voided_at:null,voided_by:null,created_by:'原登记人',updated_by:'原登记人',created_at:'2026-11-30',updated_at:'2026-11-30'}
    window.__stockHeaders=[{...base,id:'pd1',stocktake_no:'PD1'},{...base,id:'pd2',stocktake_no:'PD2',warehouse_id:'w2',warehouse_name:'仓库快照乙'}]
    const line={company_id:data.company.id,stocktake_id:'pd1',inventory_item_id:'i1',item_code:'I1',item_name:'盘点商品甲',unit:'箱',inventory_subject:'INV',book_quantity:10,book_amount:200,book_unit_cost:20,actual_quantity:null,actual_unit_cost:null,variance_quantity:0,variance_amount:0,reason:null,movement_id:null,created_at:'2026-11-30',updated_at:'2026-11-30'}
    window.__stockLines=[{...line,id:'l1'},{...line,id:'l2',inventory_item_id:'i2',item_code:'I2',item_name:'整笔盘亏商品',book_quantity:3000000,book_amount:1,book_unit_cost:1/3000000,actual_quantity:0,actual_unit_cost:1/3000000,variance_quantity:-3000000,variance_amount:-1,reason:'整笔盘亏'},{...line,id:'l4',stocktake_id:'pd2',item_name:'乙仓商品'}]
    const items=['i1','i2','i3'].map((id,index)=>({id,company_id:data.company.id,item_code:'I'+(index+1),item_name:['盘点商品甲','整笔盘亏商品','新发现商品'][index],unit:'箱',inventory_subject:'INV',cost_subject:'COGS',valuation_method:'移动加权',status:'启用',safety_stock:0}))
    const subjects=['INV','ADJ','PARENT','CHILD'].map(code=>({company_id:data.company.id,code,name:code==='ADJ'?'自定义盘点差异':code==='PARENT'?'非末级差异父科目':code,is_enabled:1,is_detail:1,parent_code:code==='CHILD'?'PARENT':null}))
    window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
      window.__stockCalls.push({command,args})
      if(command==='get_companies')return[data.company,{...data.company,id:'company-b',name:'隔离盘点账套乙'}]
      if(['ensure_periods','get_accounting_periods'].includes(command))return[{...data.period,company_id:args.companyId}]
      if(command==='get_account_codes')return subjects.map(row=>({...row,company_id:args.companyId}))
      if(command==='get_voucher_words')return[{id:'word',company_id:args.companyId,word_code:'记',word_name:'记',is_enabled:1}]
      if(command==='get_inventory_stocktakes'){
        if(window.__stockReadFail)throw new Error('模拟盘点来源读取失败')
        if(args.companyId==='company-b')return[]
        return window.__stockHeaders.map(row=>window.__stockForeign?{...row,company_id:'foreign'}:row)
      }
      if(command==='get_inventory_items')return args.companyId==='company-b'?[]:items
      if(command==='get_inventory_warehouses')return['w1','w2'].map((id,index)=>({id,company_id:args.companyId,warehouse_code:'W'+(index+1),warehouse_name:'仓库现名'+index,status:'启用',location:null,manager:null}))
      if(command==='get_inventory_stocktake_lines'){
        if(window.__stockLineFail)throw new Error('模拟盘点明细读取失败')
        const rows=structuredClone(window.__stockLines.filter(row=>row.stocktake_id===args.stocktakeId))
        if(window.__stockDelayRead){window.__stockDelayRead=false;rows.forEach(row=>row.item_name='过期旧明细');await new Promise(resolve=>setTimeout(resolve,600));window.__stockCompleted.push('old-read')}
        return rows
      }
      if(['create_inventory_stocktake','add_inventory_stocktake_line','save_inventory_stocktake_count','confirm_inventory_stocktake','void_inventory_stocktake'].includes(command)){
        if(window.__stockWriteFail)throw new Error('模拟盘点写入失败')
        if(window.__stockDelayWrite){window.__stockDelayWrite=false;await new Promise(resolve=>setTimeout(resolve,600));window.__stockCompleted.push('old-write')}
        if(command==='create_inventory_stocktake'){const input=args.input;const header={...base,...input,id:'pd-new',stocktake_no:'PD-NEW',warehouse_name:'仓库现名1',created_by:'隔离验收员'};window.__stockHeaders.push(header);window.__stockLines.push({...line,id:'ln',stocktake_id:header.id});return header}
        if(command==='add_inventory_stocktake_line'){const result={...line,id:'l3',inventory_item_id:'i3',item_code:'I3',item_name:'新发现商品',book_quantity:0,book_amount:0,book_unit_cost:0};window.__stockLines.push(result);return result}
        if(command==='save_inventory_stocktake_count'){
          const input=args.input;const row=window.__stockLines.find(row=>row.id===input.line_id);const cost=row.book_quantity?row.book_amount/row.book_quantity:input.actual_unit_cost;Object.assign(row,{actual_quantity:input.actual_quantity,actual_unit_cost:cost,variance_quantity:input.actual_quantity-row.book_quantity,variance_amount:Math.round((input.actual_quantity-row.book_quantity)*cost*100)/100,reason:input.reason});return row
        }
        const row=window.__stockHeaders.find(row=>row.id===args.id)
        if(command==='void_inventory_stocktake'){Object.assign(row,{status:'已作废',voided_by:'隔离验收员',voided_at:'2026-11-30'});return row}
        if(args.adjustmentAccountCode!=='ADJ')throw new Error('未使用显式选择的差异科目')
        Object.assign(row,{status:'已确认',voucher_id:'stock-voucher',confirmed_by:'隔离验收员',confirmed_at:'2026-11-30'});return row
      }
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if(command==='create_export_job')return{...args.input,id:'stock-export',operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z',expires_at:null}
      window.__stockUnexpected.push(command);throw new Error('Unexpected stocktake IPC: '+command)
    }}
  },data)
  const page=await context.newPage();page.setDefaultTimeout(8000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/__stocktake-test',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"stock-actor",username:"ui-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"","/inventory/stocktakes");await import("/src/main.tsx");</script></body></html>'}))
  await page.goto(baseUrl+'/__stocktake-test')
  const flag=(key,value)=>page.evaluate(([key,value])=>window[key]=value,[key,value]);const refresh=()=>page.locator('[data-operational-export-root]').getByRole('button',{name:'刷新盘点数据',exact:true}).click()
  const selectCompany=id=>page.evaluate(async id=>{const{useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.getState().selectCompany(id)},id)
  const open=id=>page.getByRole('button',{name:'查看盘点单 '+id,exact:true}).first().click();const back=()=>page.getByRole('button',{name:'盘点台账',exact:true}).click()
  const mode=()=>page.getByRole('group',{name:'盘点单模式'}).getByRole('button',{name:'实盘录入',exact:true}).click()
  const countEditor=page.getByRole('dialog',{name:'实盘数量录入',exact:true});const confirmDialog=page.getByRole('dialog',{name:'盘点确认',exact:true})
  let scenes=0;let xlsxDownloads=0
  const audit=async(label,dialog=false)=>{
    if(process.env.INVENTORY_STOCKTAKE_SKIP_AUDIT==='1')return
    for(const theme of ['light','dark']){await page.evaluate(theme=>document.documentElement.classList.toggle('dark',theme==='dark'),theme);for(const width of [1440,1024,390]){
      await page.setViewportSize({width,height:1000});await page.addStyleTag({content:'*,*::before,*::after{transition:none!important;animation:none!important}'})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+': overflow')
      if(dialog)assert.equal(await page.getByRole('dialog').evaluate(node=>node.scrollWidth>node.clientWidth+1),false,label+': dialog overflow')
      const result=await new AxeBuilder({page}).include(dialog?'dialog[open]':'main main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.deepEqual(result.violations.map(row=>({id:row.id,targets:row.nodes.map(node=>node.target)})),[],label)
      await page.screenshot({path:'output/playwright/inventory-stocktake-'+label+'-'+theme+'-'+width+'.png',fullPage:true});scenes++
    }}await page.setViewportSize({width:1440,height:1000});await page.evaluate(()=>document.documentElement.classList.remove('dark'))
  }
  const download=async(name,predicate)=>{const pending=page.waitForEvent('download');await page.getByRole('button',{name:'导出Excel',exact:true}).click();const file=await pending;await file.saveAs('output/playwright/inventory-stocktake-'+name+'.xlsx');const result=await readXlsxFile(await file.path());const rows=Array.isArray(result[0]?.data)?result[0].data:result;assert.ok(rows.some(predicate),name+': numeric XLSX');if(name==='unknown-and-zero')assert.ok(rows.some(row=>row.includes('I2')&&row.includes(0)&&row.includes(-1)));if(name==='counted')assert.ok(rows.some(row=>row.includes('I3')&&row.includes(1.23456789)&&row.includes(3.7)));xlsxDownloads++}
  await expect(page.getByRole('button',{name:'查看盘点单 PD1',exact:true}).first()).toBeVisible();await audit('register');await download('register',row=>row.includes('PD1')&&row.includes('原登记人'))
  await open('PD1');await expect(page.getByRole('button',{name:'录入实盘 I1',exact:true}).first()).toBeDisabled();await audit('readonly-sheet')
  await download('unknown-and-zero',row=>row.includes('I1')&&row.includes('未盘')&&row.includes(200))
  await page.getByRole('button',{name:'查看盘点存货 I2',exact:true}).first().click();const detail=page.getByRole('dialog',{name:'盘点存货详情',exact:true});await expect(detail.getByRole('button',{name:/保存/})).toHaveCount(0);await expect(detail).toContainText(/-\D?1\.00/);await audit('readonly-line',true);await detail.getByRole('button',{name:'关闭窗口',exact:true}).click()
  await mode();await page.getByRole('button',{name:'录入实盘 I1',exact:true}).first().click();await expect(countEditor.getByRole('spinbutton',{name:'实盘数量',exact:true})).toHaveValue('');await expect(countEditor.getByRole('spinbutton',{name:'新发现存货单位成本',exact:true})).toBeDisabled();await audit('uncounted-editor',true)
  await countEditor.getByRole('spinbutton',{name:'实盘数量',exact:true}).fill('8');await countEditor.getByRole('textbox',{name:'差异原因',exact:true}).fill('保管损耗');await flag('__stockWriteFail',true);await countEditor.getByRole('button',{name:'保存',exact:true}).click();await expect(countEditor.getByRole('alert')).toContainText('模拟盘点写入失败');await expect(countEditor.getByRole('spinbutton',{name:'实盘数量',exact:true})).toHaveValue('8');await audit('count-error',true);await flag('__stockWriteFail',false);await countEditor.getByRole('button',{name:'保存',exact:true}).click();await expect(countEditor).toHaveCount(0)
  await page.getByRole('button',{name:'增加存货',exact:true}).click();const add=page.getByRole('dialog',{name:'增加盘点存货',exact:true});await add.getByRole('combobox',{name:'存货档案',exact:true}).selectOption('i3');await audit('add-item',true);await add.getByRole('button',{name:'保存',exact:true}).click();await expect(add).toHaveCount(0)
  await page.getByRole('button',{name:'录入实盘 I3',exact:true}).first().click();await countEditor.getByRole('spinbutton',{name:'实盘数量',exact:true}).fill('3');await countEditor.getByRole('spinbutton',{name:'新发现存货单位成本',exact:true}).fill('1.23456789');await countEditor.getByRole('textbox',{name:'差异原因',exact:true}).fill('新发现盘盈');await audit('gain-editor',true);await countEditor.getByRole('button',{name:'保存',exact:true}).click();await expect(countEditor).toHaveCount(0)
  await page.getByRole('combobox',{name:'筛选盘点结果',exact:true}).selectOption('盘亏');await expect(page.getByRole('button',{name:'查看盘点存货 I3',exact:true})).toHaveCount(0);await audit('loss-filter');await page.getByRole('combobox',{name:'筛选盘点结果',exact:true}).selectOption('all')
  await download('counted',row=>row.includes('I2')&&row.includes(0)&&row.includes(-3000000)&&row.includes(-1))
  await page.getByRole('button',{name:'确认盘点并生成调整',exact:true}).click();await expect(confirmDialog.getByRole('combobox',{name:'盘点差异科目',exact:true})).toHaveValue('');await confirmDialog.getByRole('button',{name:'确认并生成调整',exact:true}).click();await expect(confirmDialog.getByRole('alert')).toContainText('请选择');const picker=confirmDialog.getByRole('combobox',{name:'盘点差异科目',exact:true});await picker.fill('差异');await expect(confirmDialog.getByRole('option',{name:/PARENT/})).toHaveCount(0);await expect(confirmDialog.getByRole('option',{name:/ADJ/})).toBeVisible();await audit('subject-picker',true);await confirmDialog.getByRole('option',{name:/ADJ/}).click()
  await flag('__stockWriteFail',true);await confirmDialog.getByRole('button',{name:'确认并生成调整',exact:true}).click();await expect(confirmDialog.getByRole('alert')).toContainText('模拟盘点写入失败');await audit('confirm-error',true);await flag('__stockWriteFail',false);await confirmDialog.getByRole('button',{name:'确认并生成调整',exact:true}).click();await expect(confirmDialog).toHaveCount(0);await expect(page.getByRole('link',{name:'调整凭证',exact:true}).last()).toHaveAttribute('href','/vouchers/detail/stock-voucher');await expect(page.getByRole('button',{name:'录入实盘 I1',exact:true}).first()).toBeDisabled();await audit('confirmed-sheet')
  await back();await flag('__stockLineFail',true);await open('PD2');await expect(page.getByRole('alert')).toContainText('模拟盘点明细读取失败');await expect(page.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await audit('line-read-error');await flag('__stockLineFail',false);await page.getByRole('button',{name:'重试盘点明细',exact:true}).click();await expect(page.getByRole('button',{name:'查看盘点存货 I1',exact:true}).first()).toBeVisible()
  await back();await open('PD1');await expect(page.getByRole('button',{name:'查看盘点存货 I3',exact:true}).first()).toBeVisible();await back();await flag('__stockDelayRead',true);await open('PD2');await page.waitForFunction(()=>window.__stockDelayRead===false);await back();await open('PD1');await back();await open('PD2');await page.waitForFunction(()=>window.__stockCompleted.includes('old-read'));await expect(page.getByText('过期旧明细')).toHaveCount(0)
  await mode();await page.getByRole('button',{name:'录入实盘 I1',exact:true}).first().click();await countEditor.getByRole('spinbutton',{name:'实盘数量',exact:true}).fill('10');await flag('__stockDelayWrite',true);await countEditor.getByRole('button',{name:'保存',exact:true}).click();await selectCompany('company-b');await expect(countEditor).toHaveCount(0);await selectCompany(data.company.id);await open('PD2');await mode();await page.getByRole('button',{name:'录入实盘 I1',exact:true}).first().click();await page.waitForFunction(()=>window.__stockCompleted.includes('old-write'));await expect(countEditor).toBeVisible();await countEditor.getByRole('button',{name:'取消',exact:true}).click()
  await page.getByRole('button',{name:'作废',exact:true}).click(); await chooseConfirmation(page);await expect(page.getByRole('heading',{name:'PD2 · 仓库快照乙',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'作废',exact:true})).toBeDisabled();await audit('voided-sheet');await back()
  await page.getByRole('button',{name:'新建盘点单',exact:true}).click();const create=page.getByRole('dialog',{name:'新建盘点单',exact:true});await create.getByRole('combobox',{name:'盘点仓库',exact:true}).selectOption('w2');await audit('create',true);await create.getByRole('button',{name:'保存',exact:true}).click();await expect(create).toHaveCount(0);await expect(page.getByRole('heading',{name:'PD-NEW · 仓库现名1',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'录入实盘 I1',exact:true}).first()).toBeEnabled();await back()
  await page.getByRole('textbox',{name:'搜索盘点单',exact:true}).fill('不存在');await expect(page.getByText('当前范围没有盘点单。')).toBeVisible();await audit('empty-filter');await page.getByRole('textbox',{name:'搜索盘点单',exact:true}).fill('')
  await flag('__stockReadFail',true);await refresh();await expect(page.getByRole('alert')).toContainText('模拟盘点来源读取失败');await expect(page.getByRole('button',{name:'新建盘点单',exact:true})).toBeDisabled();await audit('source-read-error');await flag('__stockReadFail',false);await flag('__stockForeign',true);await refresh();await expect(page.getByRole('alert')).toContainText('不属于当前账套');await flag('__stockForeign',false);await refresh()
  await page.evaluate(async()=>{const{usePeriodStore}=await import('/src/stores/periodStore.ts');usePeriodStore.setState({periods:usePeriodStore.getState().periods.map(row=>({...row,status:'closed'}))})});await expect(page.getByRole('button',{name:'新建盘点单',exact:true})).toBeDisabled();await open('PD-NEW');await expect(page.getByRole('button',{name:'作废',exact:true})).toBeDisabled();await audit('closed')

  const previewContext=await browser.newContext({viewport:{width:1440,height:1000}})
  await previewContext.addInitScript(data=>{
    if(localStorage.getItem('stocktake-fixture'))return;localStorage.setItem('stocktake-fixture','1')
    localStorage.setItem('accounting-preview-companies-v1',JSON.stringify([data.company]));localStorage.setItem('accounting-preview-periods-v1',JSON.stringify([data.period]));localStorage.setItem('accounting-workspace-selection-v1',JSON.stringify({companyId:data.company.id,periodId:data.period.id}))
    localStorage.setItem('accounting-preview-account-code-data-v1',JSON.stringify(['INV','ADJ'].map(code=>({company_id:data.company.id,code,name:code==='ADJ'?'自定义盘点差异':'库存商品',account_type:code==='ADJ'?'expense':'asset',normal_balance:'debit',level:1,has_auxiliary:0,has_quantity:0,is_detail:1,is_enabled:1,parent_code:null}))))
    localStorage.setItem('accounting-preview-inventory-item-data-v1',JSON.stringify([{id:'i',companyId:data.company.id,itemCode:'PI',itemName:'预览商品',unit:'箱',status:'启用',valuationMethod:'移动加权',inventorySubject:'INV',costSubject:'COGS',safetyStock:0}]))
    localStorage.setItem('accounting-preview-inventory-warehouse-data-v1',JSON.stringify([{id:'w',companyId:data.company.id,warehouseCode:'PW',warehouseName:'预览主仓',status:'启用',location:null,manager:null}]))
    localStorage.setItem('accounting-preview-inventory-movement-data-v1',JSON.stringify([{id:'pin',companyId:data.company.id,period:'2026-11',movementDate:'2026-11-01',billNo:'PIN',inventoryItemId:'i',inventoryName:'预览商品',warehouseId:'w',warehouse:'历史仓名',unit:'箱',movementType:'采购入库',direction:'inbound',quantity:10,amount:200,unitCost:20,status:'已核验',createdAt:'2026-11-01',updatedAt:'2026-11-01',confirmedAt:'2026-11-01',counterparty:null,sourceDocument:null}]))
  },data)
  const preview=await previewContext.newPage();preview.setDefaultTimeout(8000);preview.on('pageerror',error=>errors.push(error.message));await preview.goto(baseUrl+'/inventory/stocktakes')
  await preview.getByRole('button',{name:'新建盘点单',exact:true}).click();const pc=preview.getByRole('dialog',{name:'新建盘点单',exact:true});await pc.getByRole('combobox',{name:'盘点仓库',exact:true}).selectOption('w');await pc.getByRole('button',{name:'保存',exact:true}).click();await expect(pc).toHaveCount(0);await expect(preview.getByRole('heading',{name:/PD-202611-001/})).toBeVisible();await preview.getByRole('button',{name:'录入实盘 PI',exact:true}).first().click();const pe=preview.getByRole('dialog',{name:'实盘数量录入',exact:true});await pe.getByRole('spinbutton',{name:'实盘数量',exact:true}).fill('8');await pe.getByRole('textbox',{name:'差异原因',exact:true}).fill('预览保管损耗');await pe.getByRole('button',{name:'保存',exact:true}).click();await expect(pe).toHaveCount(0)
  await preview.getByRole('button',{name:'确认盘点并生成调整',exact:true}).click();const pd=preview.getByRole('dialog',{name:'盘点确认',exact:true});await pd.getByRole('combobox',{name:'盘点差异科目',exact:true}).fill('自定义');await pd.getByRole('option',{name:/ADJ/}).click()
  const keys=['inventory-movement-data','inventory-stocktake-data','inventory-stocktake-line-data','vouchers'];const snapshot=()=>preview.evaluate(keys=>keys.map(key=>localStorage.getItem('accounting-preview-'+key+'-v1')),keys);const before=await snapshot()
  await preview.evaluate(()=>{const original=Storage.prototype.setItem;let failed=false;window.__restoreStockStorage=()=>Storage.prototype.setItem=original;Storage.prototype.setItem=function(key,value){if(!failed&&key==='accounting-preview-vouchers-v1'){failed=true;throw new Error('模拟盘点存储失败')}return original.call(this,key,value)}})
  await pd.getByRole('button',{name:'确认并生成调整',exact:true}).click();await expect(pd.getByRole('alert')).toContainText('模拟盘点存储失败');assert.deepEqual(await snapshot(),before);await preview.evaluate(()=>window.__restoreStockStorage());await pd.getByRole('button',{name:'确认并生成调整',exact:true}).click();await expect(pd).toHaveCount(0)
  const persisted=await preview.evaluate(()=>({header:JSON.parse(localStorage.getItem('accounting-preview-inventory-stocktake-data-v1'))[0],voucher:JSON.parse(localStorage.getItem('accounting-preview-vouchers-v1'))[0],movements:JSON.parse(localStorage.getItem('accounting-preview-inventory-movement-data-v1')),line:JSON.parse(localStorage.getItem('accounting-preview-inventory-stocktake-line-data-v1'))[0]}))
  assert.equal(persisted.header.status,'已确认');assert.equal(persisted.voucher.status,'draft');assert.equal(persisted.voucher.total_debit,40);assert.equal(persisted.voucher.created_by,persisted.header.confirmedBy);assert.notEqual(persisted.header.confirmedBy,'admin');assert.equal(persisted.movements.length,2);assert.equal(persisted.movements[1].warehouseId,'w');assert.equal(persisted.movements[1].amount,40);assert.equal(persisted.line.varianceAmount,-40);assert.ok(persisted.voucher.entries.some(row=>row.account_code==='ADJ'&&row.direction==='debit'&&row.amount===40));await preview.reload();await expect(preview.getByRole('button',{name:'查看盘点单 PD-202611-001',exact:true}).first()).toBeVisible();await previewContext.close()
  assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>window.__stockUnexpected),[]);assert.ok(await page.evaluate(()=>window.__stockCalls.some(row=>row.command==='confirm_inventory_stocktake'&&row.args.adjustmentAccountCode==='ADJ')))
  console.log(JSON.stringify({result:'passed',scenes,xlsxDownloads,isolatedPreviewWrites:true,realDatabaseWrites:false,sourceScopeIsolation:true}));await context.close()
}finally{await browser.close();if(server)await stopProcessTree(server)}
