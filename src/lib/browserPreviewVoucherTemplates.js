import { readTemplatePreview, saveTemplatePreview } from './templateSettingsWorkflow.js';

function previewId(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() || Date.now()}`;
}

export function loadBrowserPreviewVoucherTemplateTypes(companyId) {
  return readTemplatePreview(window.localStorage, 'types', companyId);
}

export function loadBrowserPreviewVoucherTemplates(companyId) {
  return readTemplatePreview(window.localStorage, 'templates', companyId);
}

export function createBrowserPreviewVoucherTemplateType(companyId, name, sortOrder) {
  const item = {
    id: previewId("preview-template-type"),
    company_id: companyId,
    name,
    sort_order: sortOrder,
  };
  saveTemplatePreview(window.localStorage, 'types', companyId, item);
  return item;
}

export function createBrowserPreviewVoucherTemplate(input) {
  const item = {
    template: {
      id: previewId("preview-template"),
      type_id: input.typeId,
      company_id: input.companyId,
      name: input.name,
      entries_json: JSON.stringify(input.entries),
    },
    entries: input.entries,
  };
  saveTemplatePreview(window.localStorage, 'templates', input.companyId, item);
  return item;
}
