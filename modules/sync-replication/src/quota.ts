import type { SyncQuotaStatus } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { syncError } from './sync-errors.js';

export function parseSyncQuota(value:unknown):SyncQuotaStatus {
  // The server owns the capacity (operator- or plan-configured); the client only checks the shape.
  if(!value||typeof value!=='object'||!('limitBytes' in value)||!Number.isSafeInteger(value.limitBytes)||Number(value.limitBytes)<0
    ||!('usedBytes' in value)||!Number.isSafeInteger(value.usedBytes)||Number(value.usedBytes)<0)throw syncError('invalid','同步容量响应无效');
  return {limitBytes:Number(value.limitBytes),usedBytes:Number(value.usedBytes)};
}

export function syncResponseMessage(code:unknown):string {
  if(code==='SYNC_READ_ONLY')return '同步服务正在维护，本机原件和待同步内容已保留';
  if(code==='SYNC_INVALID_WRITE_MODE')return '同步服务配置无效，请联系管理员；本机原件和待同步内容已保留';
  if(code==='SYNC_QUOTA_EXCEEDED')return '个人空间云端容量已满，内容仍保留在本机；可继续下载和同步删除';
  if(code==='SYNC_SCHEMA_MISMATCH')return '同步服务数据库版本不匹配，请联系管理员；本机数据未修改';
  if(code==='ITEM_TOO_LARGE')return '这一项超过云端单项大小上限，没有同步；本机原件已保留';
  if(code==='SYNC_PURGE_DISABLED')return '永久清理暂未开放，保留内容仍计入云端容量。';
  return typeof code==='string'?code:'同步服务暂时不可用';
}

export function syncQuotaError(){return syncError('limit',syncResponseMessage('SYNC_QUOTA_EXCEEDED'),{sync_quota:true});}
export function isSyncQuotaError(error:unknown):boolean {
  return !!error&&typeof error==='object'&&'details' in error&&!!error.details&&typeof error.details==='object'&&'sync_quota' in error.details&&error.details.sync_quota===true;
}
