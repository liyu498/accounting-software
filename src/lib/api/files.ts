import type { RawLocalFileRecord } from "../localFileRegistry";
import { isTauri, invoke } from "../tauri";
import type { ApiResponse } from './shared';
import type { OperationAuditLog, RawOperationAuditLog } from './automation';
import { mapOperationAuditLog } from './automation';

export type AttachmentEntityKind = 'voucher' | 'invoice' | 'bank_transaction' | 'document' | 'order' | 'tax_task' | 'contract';

export interface RawAttachmentRecord {
  record: RawLocalFileRecord;
  source_resource: string | null;
  entity_kind: AttachmentEntityKind | null;
  entity_id: string | null;
  original_id: string | null;
  original_sha256: string | null;
  original_size: number | null;
  original_mime: string | null;
  original_stored_by: string | null;
  original_stored_at: string | null;
  original_deleted_at: string | null;
  original_deleted_by: string | null;
  original_state: 'stored' | 'missing' | 'deleted';
}

export interface AttachmentTarget {
  id: string;
  kind: AttachmentEntityKind;
  label: string;
  period: string | null;
  status: string;
  can_associate: boolean;
  readonly_reason: string;
  revision: string;
}

export interface AttachmentOriginalInput {
  company_id: string;
  period: string;
  source_resource: string;
  file_name: string;
  base64: string;
  sha256: string;
  entity_kind?: AttachmentEntityKind | null;
  entity_id?: string | null;
}

export interface AttachmentReceipt {
  file_name: string;
  sha256: string;
  byte_length: number;
  mime_type: string;
}

async function nativeAttachmentRequest<T>(request: () => Promise<T>): Promise<ApiResponse<T>> {
  if (!isTauri) return { success: false, error: '当前环境尚未接入附件原件存储，未保存或修改附件' };
  try { return { success: true, data: await request() }; }
  catch (error) { return { success: false, error: String(error) }; }
}

export const attachmentOriginalApi = {
  list: (companyId: string, period: string | null) => nativeAttachmentRequest(() =>
    invoke<RawAttachmentRecord[]>('get_attachment_records', { companyId, period })),
  targets: (companyId: string, period: string, entityKind: AttachmentEntityKind) => nativeAttachmentRequest(() =>
    invoke<AttachmentTarget[]>('get_attachment_targets', { companyId, period, entityKind })),
  register: (input: AttachmentOriginalInput[]) => nativeAttachmentRequest(() =>
    invoke<RawAttachmentRecord[]>('register_attachment_originals', { input })),
  associate: (input: { expected: RawAttachmentRecord; entity_kind: AttachmentEntityKind | null; entity_id: string | null; target_revision: string | null; legacy_source_resource?: string | null }) => nativeAttachmentRequest(() =>
    invoke<RawAttachmentRecord>('associate_attachment_original', { input })),
  read: (recordId: string, expectedSha256: string) => nativeAttachmentRequest(() =>
    invoke<{ receipt: AttachmentReceipt; base64: string }>('read_attachment_original', { recordId, expectedSha256 })),
  verify: (recordId: string, expectedSha256: string) => nativeAttachmentRequest(() =>
    invoke<AttachmentReceipt>('verify_attachment_original', { recordId, expectedSha256 })),
  download: (recordId: string, expectedSha256: string, targetPath: string) => nativeAttachmentRequest(() =>
    invoke<AttachmentReceipt>('download_attachment_original', { recordId, expectedSha256, targetPath })),
  removeOriginal: (expected: RawAttachmentRecord) => nativeAttachmentRequest(() =>
    invoke<RawAttachmentRecord>('delete_attachment_original', { expected })),
  copyAssociations: (companyId: string, period: string, sourceVoucherId: string, targetVoucherId: string) => nativeAttachmentRequest(() =>
    invoke<{ records: RawAttachmentRecord[]; copied_count: number; existing_count: number }>('copy_attachment_associations', { companyId, period, sourceVoucherId, targetVoucherId })),
};

export interface LocalBackupSnapshot {
  id: string;
  fileName: string;
  createdAt: string;
  sizeBytes: number;
}

export interface LocalBackupVerification {
  id: string;
  fileName: string;
  valid: boolean;
  message: string;
  sha256: string;
  sizeBytes: number;
  checkedAt: string;
  checkedBy: string;
  snapshotModifiedAt: string;
  integrityValid: boolean;
  foreignKeysValid: boolean;
  compatible: boolean;
  schemaVersion: number | null;
  targetSchemaVersion: number;
  companyCount: number | null;
  voucherCount: number | null;
  periodCount: number | null;
}

export interface LocalBackupExport {
  backupId: string;
  fileName: string;
  sizeBytes: number;
  message: string;
  sha256: string;
}

export interface LocalBackupRestoreSchedule {
  backupId: string;
  safetyBackupId: string;
  scheduledAt: string;
  restartRequired: boolean;
  message: string;
}

export interface PendingLocalRestore {
  backup_id: string;
  actor: string;
  scheduled_at: string;
  safety_backup_id: string;
  snapshot_sha256: string | null;
  snapshot_size_bytes: number | null;
  source_state_sha256: string | null;
}

export interface PendingRestoreStatus {
  markerSha256: string;
  request: PendingLocalRestore | null;
  error: string | null;
}

export interface LocalBackupStatus {
  scope: 'instance';
  currentSchemaVersion: number;
  automaticIntervalHours: number;
  automaticRetention: number;
  pendingRestore: PendingRestoreStatus | null;
  verifications: LocalBackupVerification[];
  unreadableVerifications: number;
  lastRestoreEvent: OperationAuditLog | null;
}

export interface CancelLocalRestoreResult {
  markerSha256: string;
  backupId: string | null;
  safetyBackupId: string | null;
  message: string;
}

async function nativeBackupRequest<T>(run:()=>Promise<T>):Promise<ApiResponse<T>>{
  if(!isTauri)return {success:false,error:'浏览器不能读取、创建或恢复本机数据库备份'};
  try{return {success:true,data:await run()}}catch(error){return {success:false,error:String(error)}}
}

export const backupApi = {
  createLocalBackup:()=>nativeBackupRequest(()=>invoke<LocalBackupSnapshot>('create_local_backup')),
  listLocalBackups:()=>nativeBackupRequest(()=>invoke<LocalBackupSnapshot[]>('list_local_backups')),
  verifyLocalBackup:(backupId:string)=>nativeBackupRequest(()=>invoke<LocalBackupVerification>('verify_local_backup',{backupId})),
  exportLocalBackup:(backupId:string,targetPath:string,expectedSha256:string)=>nativeBackupRequest(()=>invoke<LocalBackupExport>('export_local_backup',{backupId,targetPath,expectedSha256})),
  scheduleLocalBackupRestore:(backupId:string,expectedSha256:string)=>nativeBackupRequest(()=>invoke<LocalBackupRestoreSchedule>('schedule_local_backup_restore',{backupId,expectedSha256})),
  getLocalBackupStatus:()=>nativeBackupRequest(async()=>{
    const raw=await invoke<Omit<LocalBackupStatus,'lastRestoreEvent'>&{lastRestoreEvent:RawOperationAuditLog|null}>('get_local_backup_status');
    return {...raw,lastRestoreEvent:raw.lastRestoreEvent?mapOperationAuditLog(raw.lastRestoreEvent):null} as LocalBackupStatus;
  }),
  cancelLocalBackupRestore:(expectedMarkerSha256:string)=>nativeBackupRequest(()=>invoke<CancelLocalRestoreResult>('cancel_local_backup_restore',{expectedMarkerSha256})),
};
