import { chooseConfirmation } from './confirm-dialog.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import readXlsxFile from 'read-excel-file/node'
import { accountingLayoutData } from '../tests/fixtures/accounting-layout-data.mjs'
import { spawnNpm, stopProcessTree } from './spawn-npm.mjs'
const baseUrl = process.env.ARCHIVE_PROFILE_TEST_URL || 'http://127.0.0.1:1467'
let server
try { await fetch(baseUrl) } catch {
  const url = new URL(baseUrl); server = spawnNpm(['run', 'dev', '--', '--host', url.hostname, '--port', url.port, '--strictPort'], { cwd: process.cwd(), stdio: 'ignore' })
  let ready = false
  for (let i = 0; i < 100; i++) { try { if ((await fetch(baseUrl)).ok) { ready = true; break } } catch {} await new Promise(resolve => setTimeout(resolve, 200)) }
  if (!ready) { await stopProcessTree(server); throw new Error('Archive server did not start') }
}
const browser = await chromium.launch({ headless: true })
let observedPage
fs.mkdirSync('output/playwright', { recursive: true })
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
  const initialize = data => {
    sessionStorage.setItem('auth_token', crypto.randomUUID()); localStorage.setItem('accounting-workspace-selection-v1', JSON.stringify({ companyId: data.company.id, periodId: data.period.id }))
    const categoryCodes = ['CUST','SUPP','EMP','PROJ','DEPT']
    const names = ['客户','供应商','职员','项目','部门']
    window.__archiveCalls = []; window.__archiveUnexpected = []; window.__archiveNotes = []; window.__archiveCompleted = []
    window.__archiveCategories = categoryCodes.map((code,index) => ({ id: 'cat-' + code, company_id: data.company.id, code, name: names[index], is_system: 1, sort_order: index }))
    window.__archiveItems = categoryCodes.map((code,index) => ({ id: 'item-' + code, category_id: 'cat-' + code, company_id: data.company.id, code: code + '001', name: names[index] + '原始名称', is_enabled: 1, remarks: '@archive-profile:' + JSON.stringify({ subject: '6602', taxNo: 'ORIGINAL-TAX', alias: '原始别名', taxRate: '13%', bank: '原登记银行', contract: '原合同登记', contactType: '股东往来', idNo: 'masked-id', owner: '原负责人', start: '2026-11-01', budget: '0', parent: '原上级部门登记', people: '0', remark: '原登记备注', extra: { keep: false } }) }))
    window.__archiveAccounts = [{ company_id: data.company.id, code: '6602', name: '管理费用', is_enabled: 1, is_detail: 1, parent_code: null, account_type: 'expense', normal_balance: 'debit', level: 1, has_auxiliary: 0, has_quantity: 0 }]
    window.__archiveAccounts.push({...window.__archiveAccounts[0],code:'1122',name:'应收账款',account_type:'asset'})
    if (data.preview) {
      if (!localStorage.getItem('__archiveSeeded')) { localStorage.setItem('__archiveSeeded','1'); localStorage.setItem('accounting-preview-companies-v1',JSON.stringify([data.company])); localStorage.setItem('accounting-preview-periods-v1',JSON.stringify([data.period])); localStorage.setItem('accounting-preview-account-code-data-v1',JSON.stringify(window.__archiveAccounts)); localStorage.setItem('accounting-preview-auxiliary-archive-v1',JSON.stringify({ categories:window.__archiveCategories,items:window.__archiveItems,unknown:'保留未知资料' })) }
      return
    }
    window.__TAURI_INTERNALS__ = { invoke: async (command,args) => {
      window.__archiveCalls.push({command,args})
      if (command === 'get_companies') return [data.company,{...data.company,id:'company-b',name:'档案隔离账套乙'}]
      if (['get_accounting_periods','ensure_periods'].includes(command)) return [{...data.period,id:args.companyId==='company-b'?'period-b':data.period.id,company_id:args.companyId}]
      if (command === 'get_auxiliary_categories') return structuredClone(window.__archiveCategories.map(row=>({...row,company_id:args.companyId})))
      if (command === 'get_all_auxiliary_items') { if(window.__archiveReadFail) throw new Error('模拟档案读取失败'); const rows=structuredClone(window.__archiveItems.filter(row=>row.company_id===args.companyId)); if(window.__archiveDelayRead){window.__archiveDelayRead=false;if(rows[0])rows[0].name='迟到旧档案';await new Promise(resolve=>window.__archiveReleaseRead=resolve);window.__archiveCompleted.push('old-read')} return window.__archiveForeign?rows.map(row=>({...row,company_id:'foreign'})):rows }
      if (command === 'get_account_codes') return window.__archiveAccounts.map(row=>({...row,company_id:args.companyId}))
      if (['create_auxiliary_item','update_auxiliary_item','toggle_auxiliary_item'].includes(command)) {
        if(window.__archiveWriteFail)throw new Error('模拟档案保存失败')
        if(window.__archiveDelayWrite){window.__archiveDelayWrite=false;await new Promise(resolve=>window.__archiveReleaseWrite=resolve);window.__archiveCompleted.push('old-write')}
        const input=args.input,id=args.id,original=id?window.__archiveItems.find(row=>row.id===id):null,expected=input?.expected_item||args.expectedItem
        if(id&&(!expected||JSON.stringify(expected)!==JSON.stringify(original)))throw new Error('原档案已变化')
        const {expected_item,...values}=input||{},saved=command==='toggle_auxiliary_item'?{...original,is_enabled:original.is_enabled===1?0:1}:{...original,...values,id:original?.id||crypto.randomUUID(),is_enabled:original?.is_enabled??1}
        if(original)window.__archiveItems[window.__archiveItems.indexOf(original)]=saved;else window.__archiveItems.push(saved)
        window.__archiveNotes.unshift({id:crypto.randomUUID(),company_id:data.company.id,module_name:'基础档案',action:'保存档案',object_ref:saved.id,result:'success',risk_level:'normal',detail:JSON.stringify({before:original,after:saved}),operator:'隔离档案员',created_at:''})
        return window.__archiveReplyMismatch?{...saved,name:'错误回读'}:structuredClone(saved)
      }
      if(command==='get_operation_audit_logs')return window.__archiveNotes
      if (command === 'get_local_backup_status') return { scope: 'instance', currentSchemaVersion: 1, automaticIntervalHours: 24, automaticRetention: 7, unreadableVerifications: 0, verifications: [], pendingRestore: null, lastRestoreEvent: null }
      if(command==='create_export_job')return {...args.input,id:'export',operator: '隔离验收员', artifact_state: args.input.artifact ? 'stored' : 'print', artifact_sha256: args.input.artifact?.sha256 ?? null, artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null, created_at:'2026-11-30T00:00:00Z',expires_at:null}
      if(['get_voucher_words','get_export_jobs'].includes(command))return []
      window.__archiveUnexpected.push(command);throw new Error('Unexpected archive IPC: '+command)
    } }
  }
  await context.addInitScript(initialize,accountingLayoutData('enterprise'))
  const page=await context.newPage();observedPage=page;page.setDefaultTimeout(8000)
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  const routePage=route=>{const target=new URL(route.request().url()).searchParams.get('page');return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import {injectIntoGlobalHook} from "/@react-refresh";injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;const {useAuthStore}=await import("/src/stores/authStore.ts");useAuthStore.setState({isAuthenticated:true,user:{id:"archive-actor",username:"archive-reviewer",realName:"隔离验收员",role:"admin",roleId:null,permissions:[]}});history.replaceState(null,"",'+JSON.stringify(target)+');await import("/src/main.tsx");</script></body></html>'})}
  await page.route('**/__archive-test?**',routePage)
  const root=page.locator('main').last(),modal=page.getByRole('dialog')
  const readButton=(view,code)=>view.getByRole('button',{name:new RegExp('^查看档案 .+ '+code+'$')})
  const pages=[['customers','CUST','客户档案'],['suppliers','SUPP','供应商档案'],['other-contacts','EMP','其他往来'],['projects','PROJ','项目档案'],['departments','DEPT','部门档案']]
  const go=path=>page.goto(baseUrl+'/__archive-test?page=/settings/'+path)
  let scenes=0,xlsxDownloads=0
  const audit=async(label,dialog=false,view=page)=>{
    if(process.env.ARCHIVE_SKIP_AUDIT==='1')return
    for(const theme of ['light','dark']){
      await view.evaluate(theme=>document.documentElement.classList.toggle('dark',theme==='dark'),theme)
      for(const width of [1440,1024,390]){
        await view.setViewportSize({width,height:1000})
        assert.equal(await view.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,label+': page overflow')
        const target=dialog?view.getByRole('dialog'):view.locator('main').last()
        assert.equal(await target.evaluate(node=>node.scrollWidth>node.clientWidth+1),false,label+': content overflow')
        const result=await new AxeBuilder({page:view}).include(dialog?'dialog[open]':'main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
        assert.deepEqual(result.violations.map(row=>({id:row.id,nodes:row.nodes.map(node=>node.target)})),[],label+': accessibility')
        const screenshot={'customers failed editor':'archive-editor-mobile-dark.png','projects read-only document':'archive-project-mobile-dark.png','departments register':'archive-departments-mobile-dark.png','keyword subject chooser':'archive-subject-mobile-dark.png'}[label]
        if(theme==='dark'&&width===390&&screenshot)await view.screenshot({path:'output/playwright/'+screenshot,fullPage:true})
        scenes++
      }
    }
    await view.setViewportSize({width:1440,height:1000})
  }
  for(const [path,code,title] of pages){
    await go(path);await expect(root.getByText(title,{exact:true}).first()).toBeVisible()
    if(process.env.ARCHIVE_BASELINE==='1'){await page.screenshot({path:'output/playwright/archive-before-'+path+'.png',fullPage:true});continue}
    await readButton(root,code+'001').click();await expect(modal.locator('input,select,textarea')).toHaveCount(0);await expect(modal).toContainText('原始名称');await audit(path+' read-only document',true);await modal.getByRole('button',{name:'关闭窗口',exact:true}).click()
    await audit(path+' register');const event=page.waitForEvent('download');await root.getByRole('button',{name:'导出Excel',exact:true}).click();const download=await event,workbook=await readXlsxFile(await download.path()),rows=Array.isArray(workbook[0]?.data)?workbook[0].data:workbook;assert.ok(rows.flat().includes(code+'001'));if(['PROJ','DEPT'].includes(code))assert.ok(rows.flat().includes(0),'zero budget/headcount must be numeric');xlsxDownloads++
    await page.screenshot({path:'output/playwright/archive-current-'+path+'.png',fullPage:true})
    await root.getByRole('button',{name:'编辑档案 '+code+'001',exact:true}).click()
    await modal.getByRole('textbox',{name:'档案名称',exact:true}).fill(title+'仅修改名称')
    await modal.getByRole('combobox',{name:'档案默认科目',exact:true}).fill(code==='CUST'?'应收':'管理');if(code==='CUST')await audit('keyword subject chooser',true);await modal.getByRole('combobox',{name:'档案默认科目',exact:true}).press('Enter')
    await page.evaluate(()=>window.__archiveWriteFail=true);await modal.getByRole('button',{name:'保存档案',exact:true}).click();await expect(modal.getByRole('alert')).toContainText('保存失败');await expect(modal.getByRole('textbox',{name:'档案名称',exact:true})).toHaveValue(title+'仅修改名称');await audit(path+' failed editor',true)
    await page.evaluate(()=>window.__archiveWriteFail=false);await modal.getByRole('button',{name:'保存档案',exact:true}).click();await expect(modal).toHaveCount(0)
    await readButton(root,code+'001').click();await expect(modal).toContainText(title+'仅修改名称');if(code==='CUST')await expect(modal).toContainText('1122 · 应收账款');await modal.getByText('其他登记与原始备注',{exact:true}).click();await expect(modal.getByText(/"keep":false/).first()).toBeVisible();await modal.getByRole('button',{name:'关闭窗口',exact:true}).click()
    await root.getByRole('button',{name:'停用档案 '+code+'001',exact:true}).click();await expect(modal.getByRole('button',{name:'确认变更',exact:true})).toBeDisabled();await modal.getByRole('checkbox',{name:'已核对本次状态变更',exact:true}).check();await modal.getByRole('button',{name:'确认变更',exact:true}).click();await expect(modal).toHaveCount(0);await expect(root.getByRole('button',{name:'启用档案 '+code+'001',exact:true})).toBeVisible()
    await root.getByRole('button',{name:'启用档案 '+code+'001',exact:true}).click();await modal.getByRole('checkbox',{name:'已核对本次状态变更',exact:true}).check();await page.evaluate(()=>window.__archiveWriteFail=true);await modal.getByRole('button',{name:'确认变更',exact:true}).click();await expect(modal.getByRole('alert')).toContainText('保存失败');await page.evaluate(()=>window.__archiveWriteFail=false);await modal.getByRole('button',{name:'确认变更',exact:true}).click();await expect(modal).toHaveCount(0);await expect(root.getByRole('button',{name:'停用档案 '+code+'001',exact:true})).toBeVisible()
    await root.getByRole('button',{name:'新增'+title,exact:true}).click();await modal.getByRole('textbox',{name:'档案编码',exact:true}).fill(code+'002');await modal.getByRole('textbox',{name:'档案名称',exact:true}).fill(title+'新增保存')
    if(['CUST','SUPP'].includes(code))await modal.getByRole('textbox',{name:'纳税人识别号',exact:true}).fill('NEW-TAX')
    await modal.getByRole('combobox',{name:'档案默认科目',exact:true}).fill('管理');await modal.getByRole('combobox',{name:'档案默认科目',exact:true}).press('Enter');await modal.getByRole('button',{name:'保存档案',exact:true}).click();await expect(modal).toHaveCount(0);await expect(readButton(root,code+'002')).toBeVisible()
  }
  if(process.env.ARCHIVE_BASELINE!=='1'){
    const flag=(key,value)=>page.evaluate(([key,value])=>window[key]=value,[key,value])
    const close=()=>modal.getByRole('button',{name:'关闭窗口',exact:true}).click()
    const companyA=accountingLayoutData('enterprise').company.id
    const selectCompany=id=>page.evaluate(async id=>{const{useCompanyStore}=await import('/src/stores/companyStore.ts');useCompanyStore.getState().selectCompany(id)},id)
    await go('customers');await expect(readButton(root,'CUST001')).toBeVisible()
    await flag('__archiveReadFail',true);await root.getByRole('button',{name:'刷新档案',exact:true}).click();await expect(root.getByRole('alert')).toContainText('读取失败');await expect(readButton(root,'CUST001')).toHaveCount(0);await expect(root.getByRole('button',{name:'导出Excel',exact:true})).toBeDisabled();await audit('failed sources cleared')
    await flag('__archiveReadFail',false);await flag('__archiveForeign',true);await root.getByRole('button',{name:'刷新档案',exact:true}).click();await expect(root.getByRole('alert')).toContainText('账套');await flag('__archiveForeign',false);await root.getByRole('button',{name:'刷新档案',exact:true}).click();await expect(readButton(root,'CUST001')).toBeVisible()
    await flag('__archiveDelayRead',true);await root.getByRole('button',{name:'刷新档案',exact:true}).click();await page.waitForFunction(()=>typeof window.__archiveReleaseRead==='function');await selectCompany('company-b');await expect(root.getByText(/档案隔离账套乙/)).toBeVisible();await selectCompany(companyA);await expect(readButton(root,'CUST001')).toBeVisible();await page.evaluate(()=>window.__archiveReleaseRead());await page.waitForFunction(()=>window.__archiveCompleted.includes('old-read'));await expect(root.getByText('迟到旧档案',{exact:true})).toHaveCount(0)
    await root.getByRole('button',{name:'编辑档案 CUST001',exact:true}).click();await modal.getByRole('textbox',{name:'档案名称',exact:true}).fill('迟到旧保存');await flag('__archiveDelayWrite',true);await modal.getByRole('button',{name:'保存档案',exact:true}).click();await page.waitForFunction(()=>typeof window.__archiveReleaseWrite==='function');await selectCompany('company-b');await expect(root.getByText(/档案隔离账套乙/)).toBeVisible();await selectCompany(companyA);await expect(root.getByRole('button',{name:'新增客户档案',exact:true})).toBeEnabled();await root.getByRole('button',{name:'新增客户档案',exact:true}).click();await modal.getByRole('textbox',{name:'档案名称',exact:true}).fill('新范围保留输入');await page.evaluate(()=>window.__archiveReleaseWrite());await page.waitForFunction(()=>window.__archiveCompleted.includes('old-write'));await expect(modal.getByRole('textbox',{name:'档案名称',exact:true})).toHaveValue('新范围保留输入');await modal.getByRole('button',{name:'取消',exact:true}).click(); await chooseConfirmation(page);
    await root.getByRole('button',{name:'规则与日志',exact:true}).click();await expect(modal).toContainText('隔离档案员');await audit('actual archive audit records',true);await close()
    await go('customers');await root.getByRole('button',{name:'编辑档案 CUST001',exact:true}).click();await modal.getByRole('textbox',{name:'档案名称',exact:true}).fill('待核对回读');await flag('__archiveReplyMismatch',true);await modal.getByRole('button',{name:'保存档案',exact:true}).click();await expect(modal.getByRole('alert')).toContainText('回读不一致');await expect(modal.getByRole('button',{name:'保存档案',exact:true})).toBeDisabled();await modal.getByRole('button',{name:'取消',exact:true}).click(); await chooseConfirmation(page);await expect(root.getByRole('button',{name:'新增客户档案',exact:true})).toBeDisabled();await flag('__archiveReplyMismatch',false);await root.getByRole('button',{name:'刷新档案',exact:true}).click();await expect(root.getByRole('button',{name:'新增客户档案',exact:true})).toBeEnabled()
    await page.evaluate(()=>window.__archiveItems[0].remarks='@archive-profile:{broken');await root.getByRole('button',{name:'刷新档案',exact:true}).click();await readButton(root,'CUST001').click();await expect(modal.getByRole('alert')).toContainText('损坏');await modal.getByText('其他登记与原始备注',{exact:true}).click();await expect(modal).toContainText('@archive-profile:{broken');await audit('damaged original document',true);await close();await expect(root.getByRole('button',{name:'编辑档案 CUST001',exact:true})).toBeDisabled()
    const previewContext=await browser.newContext({viewport:{width:1440,height:1000}});await previewContext.addInitScript(initialize,{...accountingLayoutData('enterprise'),preview:true});const previewPage=await previewContext.newPage();previewPage.setDefaultTimeout(8000);previewPage.on('pageerror',error=>errors.push(error.message));await previewPage.route('**/__archive-test?**',routePage);await previewPage.goto(baseUrl+'/__archive-test?page=/settings/projects')
    const previewRoot=previewPage.locator('main').last(),previewModal=previewPage.getByRole('dialog')
    await previewRoot.getByRole('button',{name:'编辑档案 PROJ001',exact:true}).click();await previewModal.getByRole('textbox',{name:'档案名称',exact:true}).fill('预览项目真实改名');await previewPage.evaluate(()=>{const original=Storage.prototype.setItem;window.__restoreArchiveStorage=()=>Storage.prototype.setItem=original;Storage.prototype.setItem=function(key,value){if(key==='accounting-preview-auxiliary-archive-v1')throw new Error('QuotaExceeded');return original.call(this,key,value)}});await previewModal.getByRole('button',{name:'保存档案',exact:true}).click();await expect(previewModal.getByRole('alert')).toContainText('QuotaExceeded');await audit('preview quota failure',true,previewPage)
    await previewPage.evaluate(()=>window.__restoreArchiveStorage());await previewModal.getByRole('button',{name:'保存档案',exact:true}).click();await expect(previewModal).toHaveCount(0);await previewPage.reload();await readButton(previewRoot,'PROJ001').click();await expect(previewModal).toContainText('预览项目真实改名');await previewModal.getByText('其他登记与原始备注',{exact:true}).click();await expect(previewModal).toContainText('"keep":false');await previewModal.getByRole('button',{name:'关闭窗口',exact:true}).click()
    const actual=await previewPage.evaluate(async()=>{const{invoke}=await import('/src/lib/tauri.ts');const document=JSON.parse(localStorage.getItem('accounting-preview-auxiliary-archive-v1'));return{document,shared:await invoke('get_all_auxiliary_items',{companyId:document.items[0].company_id})}});assert.equal(actual.document.unknown,'保留未知资料');assert.equal(actual.shared.find(row=>row.id==='item-PROJ').name,'预览项目真实改名')
    await previewPage.evaluate(()=>localStorage.setItem('accounting-preview-auxiliary-archive-v1','{broken'));await previewRoot.getByRole('button',{name:'刷新档案',exact:true}).click();await expect(previewRoot.getByRole('alert')).toContainText('损坏');await expect(previewRoot.getByRole('button',{name:'新增项目档案',exact:true})).toBeDisabled();assert.equal(await previewPage.evaluate(()=>localStorage.getItem('accounting-preview-auxiliary-archive-v1')),'{broken');await previewContext.close()
  }
  assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>window.__archiveUnexpected),[])
  console.log(JSON.stringify({result:'passed',scenes,xlsxDownloads,realDatabaseWrites:false}))
  await context.close()
}catch(failure){if(observedPage&&!observedPage.isClosed())await observedPage.screenshot({path:'output/playwright/archive-failure-current.png',fullPage:true});throw failure}finally{await browser.close();await stopProcessTree(server)}
