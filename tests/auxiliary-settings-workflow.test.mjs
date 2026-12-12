import assert from 'node:assert/strict'
import test from 'node:test'
import {assertAuxiliaryOriginal,auxiliaryCategoryInput,auxiliaryItemDraft,auxiliaryItemInput,persistAuxiliaryPreview,readAuxiliaryBundle,validateAuxiliaryBundle,validateAuxiliaryLinks,validateAuxiliaryReceipt} from '../src/lib/auxiliarySettingsWorkflow.js'
import {browserPreviewAccountAuxiliarySetup,browserPreviewAccountAuxiliaryLinks,browserPreviewAccountHasAuxiliary} from '../src/lib/browserPreviewAuxiliary.js'
const cat={id:'cat',company_id:'a',code:'TAG',name:'维度',is_system:0,sort_order:0}
const item={id:'item',company_id:'a',category_id:'cat',code:'P1',name:'原项目',is_enabled:1,remarks:null}
const account={company_id:'a',code:'A',name:'原科目',account_type:'asset',normal_balance:'debit',level:1,is_enabled:1,is_detail:1,parent_code:null}
const bundle={categories:[cat],items:[item],accounts:[account]}
const store=(doc={categories:[cat],items:[item]})=>{const map=new Map([['accounting-preview-auxiliary-archive-v1',JSON.stringify(doc)]]);return{map,getItem:key=>map.get(key)||null,setItem:(key,value)=>map.set(key,value)}}
test('auxiliary settings validate actual owners, categories, duplicate identifiers and link flags',()=>{
  assert.throws(()=>validateAuxiliaryBundle({...bundle,items:[{...item,company_id:'b'}]},'a'),/账套/)
  assert.throws(()=>validateAuxiliaryBundle({...bundle,categories:[cat,{...cat,id:'cat-2',code:'tag'}]},'a'),/重复/)
  assert.throws(()=>validateAuxiliaryLinks([{id:'l',company_id:'b',account_code:'A',auxiliary_category_id:'cat',is_required:1}],'a','A',[cat]),/账套/)
  assert.throws(()=>assertAuxiliaryOriginal('category',cat,{...cat,sort_order:1}),/原定义/)
  assert.throws(()=>validateAuxiliaryReceipt('item',item,{...item,name:'别的名称'}),error=>error.name==='AuxiliaryReceiptError')
})
test('category editing keeps actual raw identifiers and validates integer display order',()=>{
  const original={...cat,code:'Original-Mixed',name:' 原名称 '}
  assert.equal(auxiliaryCategoryInput({code:original.code,name:original.name,sortOrder:'0'},'a',[original],original).name,original.name)
  assert.throws(()=>auxiliaryCategoryInput({code:'NEW',name:'新增',sortOrder:''},'a',[cat]),/顺序/)
  assert.throws(()=>auxiliaryCategoryInput({code:'tag',name:'新增',sortOrder:'1'},'a',[cat]),/存在/)
  assert.throws(()=>auxiliaryCategoryInput({code:'NEW',name:'新增',sortOrder:'-1'},'a',[]),/顺序/)
  assert.throws(()=>auxiliaryCategoryInput({code:'TAG',name:'改名',sortOrder:'0'},'a',[cat],{...cat,is_system:1}),/系统/)
})
test('plain auxiliary editing changes the remark without replacing structured archive metadata',()=>{
  const original={...item,remarks:'@archive-profile:'+JSON.stringify({subject:'A',taxNo:'ORIGINAL',remark:'旧备注',extra:{keep:false}})}
  const draft=auxiliaryItemDraft(original)
  assert.equal(auxiliaryItemInput({...draft,name:'改名'},'a',{...bundle,items:[original]},original).remarks,original.remarks)
  const changed=auxiliaryItemInput({...draft,remarks:'新备注'},'a',bundle,original)
  assert.deepEqual(JSON.parse(changed.remarks.slice('@archive-profile:'.length)),{subject:'A',taxNo:'ORIGINAL',remark:'新备注',extra:{keep:false}})
  assert.throws(()=>auxiliaryItemInput({...draft,code:'OTHER'},'a',bundle,original),/结构化/)
  assert.throws(()=>auxiliaryItemDraft({...item,remarks:'@archive-profile:{broken'}),/损坏/)
})
test('canonical preview saves retain unknown metadata and foreign companies, reject stale and quota failures',()=>{
  const original={...item,extra:{keep:false}},other={...item,id:'b-item',company_id:'b'},storage=store({categories:[cat,{...cat,id:'b-cat',company_id:'b'}],items:[original,other],unknown:{keep:0}})
  persistAuxiliaryPreview(storage,bundle,'item',{...original,name:'修改'},original)
  const doc=JSON.parse(storage.getItem('accounting-preview-auxiliary-archive-v1'))
  assert.equal(doc.unknown.keep,0);assert.deepEqual(doc.items.find(row=>row.id==='b-item'),other);assert.deepEqual(doc.items.find(row=>row.id==='item').extra,{keep:false})
  assert.throws(()=>persistAuxiliaryPreview(storage,bundle,'item',{...original,name:'覆盖'},original),/原定义/)
  storage.setItem=()=>{throw new Error('QuotaExceeded')}
  assert.throws(()=>persistAuxiliaryPreview(storage,bundle,'item',{...doc.items[0],name:'失败'},doc.items[0]),/QuotaExceeded/)
  assert.equal(JSON.parse(storage.getItem('accounting-preview-auxiliary-archive-v1')).items[0].name,'修改')
})
test('deletion protects actual item references and custom categories with remaining projects',()=>{
  const storage=store();storage.map.set('accounting-preview-vouchers-v1',JSON.stringify([{company_id:'a',entries:[{auxiliary_items:[{auxiliary_item_id:'item'}]}]}]))
  assert.throws(()=>persistAuxiliaryPreview(storage,bundle,'item',item,item,{remove:true}),/引用/)
  assert.throws(()=>persistAuxiliaryPreview(storage,bundle,'category',cat,cat,{remove:true}),/项目/)
  storage.map.set('accounting-preview-vouchers-v1',JSON.stringify([{company_id:'b',entries:[{auxiliary_items:[{auxiliary_item_id:'item'}]}]}]))
  persistAuxiliaryPreview(storage,bundle,'item',item,item,{remove:true});assert.deepEqual(JSON.parse(storage.getItem('accounting-preview-auxiliary-archive-v1')).items,[])
})
test('preview mutations recheck duplicate item codes against actual stored rows before writing',()=>{
  const storage=store()
  const duplicate={...item,id:'new-id'}
  assert.throws(()=>persistAuxiliaryPreview(storage,{...bundle,items:[]},'item',duplicate,null),/编码已存在/)
  assert.deepEqual(JSON.parse(storage.getItem('accounting-preview-auxiliary-archive-v1')).items,[item])
})
test('voucher consumers use explicitly saved account links, including an intentionally cleared association',()=>{
  const link={id:'link',company_id:'a',account_code:'1122',auxiliary_category_id:'cat',is_required:1}
  const storage=store({categories:[cat],items:[item],account_links:[link],account_link_scopes:[{company_id:'a',account_code:'1122'}]})
  assert.deepEqual(browserPreviewAccountAuxiliaryLinks('a','1122',storage),[link])
  assert.equal(browserPreviewAccountAuxiliarySetup('a','1122',storage).categories[0].category_id,'cat')
  assert.equal(browserPreviewAccountHasAuxiliary('1122','a',storage),true)
  storage.map.set('accounting-preview-auxiliary-archive-v1',JSON.stringify({categories:[cat],items:[item],account_links:[],account_link_scopes:[{company_id:'a',account_code:'1122'}]}))
  assert.equal(browserPreviewAccountAuxiliarySetup('a','1122',storage),null)
  assert.equal(browserPreviewAccountHasAuxiliary('1122','a',storage),false)
})
test('unmerged legacy preview data is reported rather than silently replaced by the new catalog',async()=>{
  const storage=store();storage.map.set('accounting-preview-auxiliary-archives-v2',JSON.stringify({categories:[cat],items:[]}))
  await assert.rejects(()=>readAuxiliaryBundle('a',()=>{throw new Error('must not read fallback')},{storage}),/旧版/)
})
