import Decimal from 'decimal.js';
import { parseSettlementSources, resolveSettlementTarget } from './settlementRuleWorkflow.js';
const MONEY_EPSILON = 0.005;

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function extractSettlementSourceAccountCodes(formula) {
  return parseSettlementSources(formula);
}

function isExistingSettlementVoucher(voucher, ruleId) {
  return (
    String(voucher?.settlement_rule_id ?? "") === String(ruleId) &&
    Number(voucher?.is_deleted ?? 0) !== 1 &&
    String(voucher?.status ?? "") !== "reversed"
  );
}

function isEligibleSourceVoucher(voucher) {
  return (
    ["approved", "reversed"].includes(String(voucher?.status ?? "")) &&
    Number(voucher?.is_deleted ?? 0) !== 1 &&
    Number(voucher?.is_settlement ?? 0) !== 1 &&
    !voucher?.settlement_rule_id
  );
}

export function buildSettlementRulePreview({
  rule,
  periodLabel,
  accounts = [],
  vouchers = [],
  existingVouchers = vouchers,
  auxiliary = {links:[],categories:[],items:[]},
}) {
  if (!rule || Number(rule.is_enabled ?? 1) !== 1) {
    throw new Error("结转规则未启用");
  }
  if (existingVouchers.some((voucher) => isExistingSettlementVoucher(voucher, rule.id))) {
    throw new Error("当前账期已存在结转凭证，请先处理已有凭证");
  }

  const enabledDetails = accounts.filter(
    (account) => Number(account.is_enabled ?? 1) === 1 && Number(account.is_detail ?? 1) === 1 && !accounts.some(child => child.parent_code === account.code),
  );
  const accountByCode = new Map(
    enabledDetails.map((account) => [String(account.code), account]),
  );
  const targetAccountCode = resolveSettlementTarget(rule.target_account_code, accounts);
  const targetAccount = accountByCode.get(targetAccountCode);
  if (!targetAccount) {
    throw new Error("目标科目不存在、已停用或不是明细科目");
  }

  let sourceAccountCodes;
  if (String(rule.rule_type) === "profit_loss") {
    sourceAccountCodes = enabledDetails
      .filter((account) =>
        ["income", "revenue", "expense"].includes(String(account.account_type)),
      )
      .map((account) => String(account.code));
  } else {
    sourceAccountCodes = extractSettlementSourceAccountCodes(rule.source_formula);
    if (sourceAccountCodes.length === 0) {
      throw new Error("非损益结转必须在取数规则中填写来源科目编码");
    }
  }

  if (sourceAccountCodes.includes(targetAccountCode)) {
    throw new Error("目标科目不能同时作为来源科目");
  }
  const missingSource = sourceAccountCodes.find((code) => !accountByCode.has(code));
  if (missingSource) {
    throw new Error(`来源科目 ${missingSource} 不存在、已停用或不是明细科目`);
  }

  const sourceSet = new Set(sourceAccountCodes);
  const describe=(code,values)=>{
    const seen=new Set(),labels=[];
    for(const value of values){
      const {auxiliary_category_id:c,auxiliary_item_id:i}=value;
      if(seen.has(c)||!auxiliary.links.some(l=>l.company_id===rule.company_id&&l.account_code===code&&l.auxiliary_category_id===c))throw new Error('结转辅助项目重复或未关联');
      seen.add(c);
      const category=auxiliary.categories.find(row=>row.id===c&&row.company_id===rule.company_id),item=auxiliary.items.find(row=>row.id===i&&row.category_id===c&&row.company_id===rule.company_id&&row.is_enabled===1);
      if(!category||!item)throw new Error('结转辅助类别或项目不属于当前账套、已停用或不匹配');
      labels.push(`${category.code} · ${category.name} / ${item.code} · ${item.name}`);
    }
    if(auxiliary.links.some(l=>l.company_id===rule.company_id&&l.account_code===code&&l.is_required===1&&!seen.has(l.auxiliary_category_id)))throw new Error(`结转科目 ${code} 的必填辅助项目缺失，不能自动猜选项目`);
    return labels.join('；')||'未设置辅助';
  };
  const netByAccount = new Map();
  for (const voucher of vouchers.filter(isEligibleSourceVoucher)) {
    for (const entry of voucher.entries ?? []) {
      const code = String(entry.account_code ?? "");
      if (!sourceSet.has(code)) continue;
      const amount = entry.amount;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1e15 || new Decimal(amount).decimalPlaces() > 2 || !['debit','credit'].includes(entry.direction)) throw new Error('结转来源分录金额或方向无效');
      const signed = new Decimal(amount).times(entry.direction === "debit" ? 1 : -1);
      if(entry.auxiliary_type||entry.auxiliary_id)throw new Error('结转来源存在旧式辅助字段，请先核对真实辅助项目');
      if(entry.auxiliary_items!=null&&!Array.isArray(entry.auxiliary_items))throw new Error('结转辅助项目格式损坏');
      const values=(entry.auxiliary_items??[]).map(a=>({auxiliary_category_id:a?.auxiliary_category_id,auxiliary_item_id:a?.auxiliary_item_id})).sort((a,b)=>String(a.auxiliary_category_id).localeCompare(String(b.auxiliary_category_id))||String(a.auxiliary_item_id).localeCompare(String(b.auxiliary_item_id)));
      const label=describe(code,values),key=JSON.stringify([code,values]);
      const current=netByAccount.get(key)||{code,values,label,net:new Decimal(0)};
      current.net=current.net.plus(signed);netByAccount.set(key,current);
    }
  }

  const period = String(periodLabel ?? "").trim();
  const summary = String(rule.summary_template || `${rule.name || "期末"}结转`)
    .replaceAll("{期间}", period)
    .replaceAll("{账期}", period);
  const entries = [];
  for (const [,group] of [...netByAccount].sort(([a],[b])=>a.localeCompare(b))) {
    const {code,values,label}=group;
    const netDebit = group.net.toDecimalPlaces(2).toNumber();
    if (!Number.isFinite(netDebit) || Math.abs(netDebit) > 1e15) throw new Error('结转来源合计金额超出范围');
    if (Math.abs(netDebit) < MONEY_EPSILON) continue;
    const account = accountByCode.get(code);
    entries.push({
      accountCode: code,
      accountName: account.name,
      direction: netDebit > 0 ? "credit" : "debit",
      amount: roundMoney(Math.abs(netDebit)),
      summary,
      auxiliaryItems:values,
      auxiliaryLabel:label,
    });
  }
  if (entries.length === 0) {
    throw new Error("当前账期没有可结转的来源科目发生额");
  }

  const total = direction => entries.filter(entry => entry.direction === direction).reduce((sum, entry) => sum.plus(entry.amount), new Decimal(0)).toDecimalPlaces(2).toNumber();
  let totalDebit = total('debit');
  let totalCredit = total('credit');
  const difference = new Decimal(totalDebit).minus(totalCredit).toDecimalPlaces(2).toNumber();
  if (Math.abs(difference) >= MONEY_EPSILON) {
    entries.push({
      accountCode: targetAccountCode,
      accountName: targetAccount.name,
      direction: difference > 0 ? "credit" : "debit",
      amount: roundMoney(Math.abs(difference)),
      summary,
      auxiliaryItems:[],
      auxiliaryLabel:describe(targetAccountCode,[]),
    });
    totalDebit = total('debit');
    totalCredit = total('credit');
  }

  if (entries.length < 2 || Math.abs(totalDebit - totalCredit) >= MONEY_EPSILON) {
    throw new Error("结转分录无法形成借贷平衡凭证");
  }
  if (![totalDebit,totalCredit].every(value => Number.isFinite(value) && value <= 1e15)) throw new Error('结转借贷合计金额超出范围');

  return {
    ruleId: String(rule.id),
    ruleName: String(rule.name ?? "结转规则"),
    periodLabel: period,
    targetAccountCode,
    summary,
    entries,
    totalDebit,
    totalCredit,
    totalAmount: Math.max(totalDebit, totalCredit),
  };
}
