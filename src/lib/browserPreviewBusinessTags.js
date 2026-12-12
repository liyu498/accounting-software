const businessTagStorageKey = "accounting-preview-business-tags-v1";
const voucherTagLinkStorageKey = "accounting-preview-voucher-tag-links-v1";

function readArray(key, storage = globalThis.window?.localStorage) {
  if (!storage) throw new Error('浏览器标签存储不可用');
  const parsed = JSON.parse(storage.getItem(key) || "[]");
  if (!Array.isArray(parsed)) throw new Error('浏览器标签存储无效');
  return parsed;
}

function writeArray(key, value, storage = globalThis.window?.localStorage) {
  if (!storage) throw new Error('浏览器标签存储不可用');
  storage.setItem(key, JSON.stringify(value));
}

function isBusinessTag(value) {
  return Boolean(
    value &&
      typeof value.id === "string" &&
      typeof value.company_id === "string" &&
      typeof value.name === "string" &&
      typeof value.applicable_modules === "string" &&
      typeof value.color_name === "string" &&
      Number.isFinite(value.usage_count) &&
      (value.is_enabled === 0 || value.is_enabled === 1),
  );
}

function isVoucherTagLink(value) {
  return Boolean(
    value &&
      typeof value.company_id === "string" &&
      typeof value.voucher_id === "string" &&
      Array.isArray(value.tag_ids) &&
      value.tag_ids.every((id) => typeof id === "string"),
  );
}

export function loadBrowserPreviewBusinessTags(companyId, storage) {
  const rows = readArray(businessTagStorageKey, storage);
  if (rows.some(row => !isBusinessTag(row))) throw new Error('浏览器标签字段无效');
  return rows.filter((tag) => tag.company_id === companyId);
}

export function saveBrowserPreviewBusinessTags(companyId, tags, storage) {
  const existing = readArray(businessTagStorageKey, storage);
  if (existing.some(row => !isBusinessTag(row)) || tags.some(row => !isBusinessTag(row) || row.company_id !== companyId)) throw new Error('浏览器标签字段或归属无效');
  writeArray(businessTagStorageKey, [
    ...existing.filter((tag) => tag.company_id !== companyId),
    ...tags,
  ], storage);
}

// Voucher associations keep their existing preview contract; definition saves above are strict.
function readVoucherLinks() {
  try { return readArray(voucherTagLinkStorageKey); } catch { return []; }
}
function writeVoucherLinks(rows) {
  try { writeArray(voucherTagLinkStorageKey, rows); } catch { /* Reviewed with voucher persistence separately. */ }
}

export function loadBrowserPreviewVoucherTagIds(voucherId, companyId) {
  const link = readVoucherLinks()
    .filter(isVoucherTagLink)
    .find(
      (item) =>
        item.company_id === companyId && item.voucher_id === voucherId,
    );
  return link ? [...new Set(link.tag_ids)] : [];
}

export function replaceBrowserPreviewVoucherTags(
  voucherId,
  companyId,
  tagIds,
) {
  const links = readVoucherLinks().filter(isVoucherTagLink);
  const distinctTagIds = [...new Set(tagIds.filter(Boolean))];
  writeVoucherLinks([
    ...links.filter(
      (item) =>
        item.company_id !== companyId || item.voucher_id !== voucherId,
    ),
    { company_id: companyId, voucher_id: voucherId, tag_ids: distinctTagIds },
  ]);
  return distinctTagIds;
}

export function copyBrowserPreviewVoucherTags(
  sourceVoucherId,
  targetVoucherId,
  companyId,
) {
  return replaceBrowserPreviewVoucherTags(
    targetVoucherId,
    companyId,
    loadBrowserPreviewVoucherTagIds(sourceVoucherId, companyId),
  );
}
