import { readArchivePreview } from './archiveProfileWorkflow.js'
const storageDefault = () => typeof window !== 'undefined' ? window.localStorage : null
const categoryKind = code => ({ CUST:'customer',CUSTOMER:'customer',SUPP:'supplier',SUPPLIER:'supplier',DEPT:'department',DEPARTMENT:'department',PROJ:'project',PROJECT:'project',EMP:'employee',EMPLOYEE:'employee',INV:'inventory',INVENTORY:'inventory' }[String(code).toUpperCase()] || code)
const CATEGORY_DEFINITIONS = [
  ["customer", "客户"],
  ["supplier", "供应商"],
  ["department", "部门"],
  ["project", "项目"],
  ["inventory", "存货"],
  ["employee", "人员"],
];

const ITEM_DEFINITIONS = {
  customer: [
    ["C001", "上海云启科技有限公司"],
    ["C002", "苏州材料供应链有限公司"],
  ],
  supplier: [
    ["S001", "北京渠道服务有限公司"],
    ["S002", "杭州设备服务有限公司"],
  ],
  department: [
    ["D001", "财务部"],
    ["D002", "销售部"],
    ["D003", "生产部"],
  ],
  project: [
    ["P001", "年度审计项目"],
    ["P002", "数字化升级项目"],
  ],
  inventory: [
    ["I001", "原材料"],
    ["I002", "产成品"],
  ],
  employee: [
    ["E001", "张三"],
    ["E002", "李四"],
  ],
};

const ACCOUNT_DEFINITIONS = {
  "1122": {
    name: "应收账款",
    categories: [
      ["customer", 1],
      ["project", 0],
    ],
  },
  "1405": {
    name: "库存商品",
    categories: [
      ["inventory", 1],
      ["project", 0],
    ],
  },
  "2202": {
    name: "应付账款",
    categories: [
      ["supplier", 1],
      ["project", 0],
    ],
  },
  "2211": {
    name: "应付职工薪酬",
    categories: [
      ["employee", 1],
      ["department", 0],
    ],
  },
  "6602": {
    name: "管理费用",
    categories: [
      ["department", 1],
      ["project", 0],
    ],
  },
};

function scopedId(companyId, kind, code) {
  return `${companyId || "browser-preview-company"}:aux-${kind}:${code}`;
}

export function browserPreviewAuxiliaryCategories(companyId, storage = storageDefault()) {
  const saved = storage ? readArchivePreview(storage) : null
  const categories = saved?.categories.filter(row => row.company_id === companyId)
  if (categories?.length) return categories
  return CATEGORY_DEFINITIONS.map(([code, name], index) => ({
    id: scopedId(companyId, "category", code),
    company_id: companyId,
    name,
    code,
    is_system: 1,
    sort_order: index + 1,
  }));
}

export function browserPreviewAuxiliaryItems(companyId, storage = storageDefault()) {
  const saved = storage ? readArchivePreview(storage) : null
  if (saved?.categories.some(row => row.company_id === companyId)) return saved.items.filter(row => row.company_id === companyId)
  return CATEGORY_DEFINITIONS.flatMap(([categoryCode]) =>
    ITEM_DEFINITIONS[categoryCode].map(([code, name]) => ({
      id: scopedId(companyId, "item", `${categoryCode}-${code}`),
      category_id: scopedId(companyId, "category", categoryCode),
      company_id: companyId,
      code,
      name,
      is_enabled: 1,
      remarks: null,
    })),
  );
}

export function browserPreviewAccountAuxiliarySetup(companyId, accountCode, storage = storageDefault()) {
  const saved=storedLinks(companyId,accountCode,storage)
  if(saved){if(!saved.length)return null;const categories=new Map(browserPreviewAuxiliaryCategories(companyId,storage).map(row=>[row.id,row]));return{account_code:accountCode,account_name:ACCOUNT_DEFINITIONS[accountCode]?.name||accountCode,categories:saved.map(link=>{const category=categories.get(link.auxiliary_category_id);if(!category)throw new Error('保存的辅助关联类别缺失或不属于当前账套');return{link_id:link.id,category_id:category.id,category_name:category.name,category_code:category.code,is_required:link.is_required}})}}
  const definition = ACCOUNT_DEFINITIONS[String(accountCode || "")];
  if (!definition) return null;

  const categories = new Map(
    browserPreviewAuxiliaryCategories(companyId, storage).map((category) => [
      categoryKind(category.code),
      category,
    ]),
  );

  return {
    account_code: String(accountCode),
    account_name: definition.name,
    categories: definition.categories.flatMap(([categoryCode, isRequired]) => {
      const category = categories.get(categoryCode);
      if (!category) return []
      return [{
        link_id: scopedId(
          companyId,
          "link",
          `${accountCode}-${categoryCode}`,
        ),
        category_id: category.id,
        category_name: category.name,
        category_code: category.code,
        is_required: isRequired,
      }];
    }),
  };
}

function linkDocument(storage){
  const document=storage?readArchivePreview(storage):null
  if(!document)return null
  if(document.account_links!=null&&!Array.isArray(document.account_links)||document.account_link_scopes!=null&&!Array.isArray(document.account_link_scopes))throw new Error('保存的辅助关联资料无效')
  const rows=document.account_links||[],scopes=document.account_link_scopes||[]
  if(rows.some(row=>['id','company_id','account_code','auxiliary_category_id'].some(key=>typeof row?.[key]!=='string'||!row[key])||![0,1].includes(row.is_required))||new Set(rows.map(row=>row.id)).size!==rows.length||new Set(rows.map(row=>JSON.stringify([row.company_id,row.account_code,row.auxiliary_category_id]))).size!==rows.length||scopes.some(row=>typeof row?.company_id!=='string'||!row.company_id||typeof row.account_code!=='string'||!row.account_code))throw new Error('保存的辅助关联字段无效或重复')
  return document
}
export function browserPreviewAccountAuxiliaryFlags(companyId,storage=storageDefault()){
  const document=linkDocument(storage),flags=new Map()
  for(const scope of document?.account_link_scopes||[])if(scope.company_id===companyId)flags.set(scope.account_code,false)
  for(const link of document?.account_links||[])if(link.company_id===companyId)flags.set(link.account_code,true)
  return flags
}
function storedLinks(companyId,accountCode,storage){
  const document=linkDocument(storage)
  if(!document)return undefined
  const rows=document.account_links||[],scopes=document.account_link_scopes||[]
  const owned=rows.filter(row=>row.company_id===companyId&&row.account_code===accountCode)
  if(!owned.length&&!scopes.some(row=>row.company_id===companyId&&row.account_code===accountCode))return undefined
  if(new Set(owned.map(row=>row.auxiliary_category_id)).size!==owned.length)throw new Error('同科目辅助类别重复')
  return owned
}
export function browserPreviewAccountAuxiliaryLinks(companyId, accountCode, storage = storageDefault()) {
  const saved=storedLinks(companyId,accountCode,storage)
  if(saved)return saved
  const setup = browserPreviewAccountAuxiliarySetup(companyId, accountCode,storage);
  if (!setup) return [];
  return setup.categories.map((category) => ({
    id: category.link_id,
    account_code: setup.account_code,
    company_id: companyId,
    auxiliary_category_id: category.category_id,
    is_required: category.is_required,
  }));
}

export function browserPreviewAccountHasAuxiliary(accountCode,companyId,storage = storageDefault(),fallback=Object.prototype.hasOwnProperty.call(ACCOUNT_DEFINITIONS,String(accountCode||''))) {
  const saved=companyId?storedLinks(companyId,accountCode,storage):undefined
  if(saved)return saved.length>0
  return fallback;
}
