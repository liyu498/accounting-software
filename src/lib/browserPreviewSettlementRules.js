import { readSettlementRules, settlementRulesKey } from './settlementRuleWorkflow.js'
export const BROWSER_PREVIEW_SETTLEMENT_RULES_KEY = settlementRulesKey;

export function readBrowserPreviewSettlementRules(storage) {
  return readSettlementRules(storage);
}
