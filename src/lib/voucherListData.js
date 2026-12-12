export async function readAllVoucherPages(filters, query, isCurrent = () => true) {
  const vouchers = [];
  const ids = new Set();
  let total;
  for (let page = 1; ; page += 1) {
    if (!isCurrent()) throw new DOMException('凭证查询范围已切换', 'AbortError');
    const result = await query({ ...filters, page, page_size: 100 });
    if (!isCurrent()) throw new DOMException('凭证查询范围已切换', 'AbortError');
    if (!Number.isSafeInteger(result.total) || result.total < 0) throw new Error('凭证总数无效，请刷新重试');
    if (total !== undefined && total !== result.total) throw new Error('查询期间凭证数量发生变化，请刷新重试');
    total = result.total;
    if (!Array.isArray(result.vouchers) || (vouchers.length < total && result.vouchers.length === 0)) throw new Error('凭证列表不完整，请刷新重试');
    for (const voucher of result.vouchers) {
      if (voucher.company_id !== filters.company_id) throw new Error('凭证不属于当前账套');
      if (voucher.period_id !== filters.period_id) throw new Error('凭证不属于当前账期');
      if (!voucher.id || ids.has(voucher.id)) throw new Error('分页凭证重复，请刷新重试');
      if (!Array.isArray(voucher.entries)) throw new Error('凭证分录缺失，请刷新重试');
      ids.add(voucher.id);
      vouchers.push(voucher);
    }
    if (vouchers.length > total) throw new Error('查询期间凭证数量发生变化，请刷新重试');
    if (vouchers.length === total) return vouchers;
  }
}
