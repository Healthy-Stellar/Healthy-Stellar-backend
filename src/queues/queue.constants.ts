export const QUEUE_NAMES = {
  STELLAR_TRANSACTIONS: 'stellar-transactions',
  CONTRACT_WRITES: 'contract-writes',
  IPFS_UPLOADS: 'ipfs-uploads',
  EVENT_INDEXING: 'event-indexing',
  EMAIL_NOTIFICATIONS: 'email-notifications',
  FHIR_BULK_EXPORT: 'fhir-bulk-export',
  REPORTS: 'reports',
  EHR_IMPORT: 'ehr-import',
  WEBHOOK_DELIVERY: 'webhook-delivery',
  COMPLIANCE_REPORTS: 'compliance-reports',
  USER_CSV_IMPORT: 'user-csv-import',
  PHARMACY_REORDER_ALERTS: 'pharmacy-reorder-alerts',
  ACCESS_GRANT_DISPATCH: 'access-grant-dispatch',
  PANIC_ALERTS: 'panic-alerts',
  OCR: 'ocr',
} as const;

export const JOB_TYPES = {
  PHARMACY_REORDER_ALERT: 'pharmacyReorderAlert',
  ANCHOR_RECORD: 'anchorRecord',
  GRANT_ACCESS: 'grantAccess',
  REVOKE_ACCESS: 'revokeAccess',
  GENERATE_REPORT: 'generate-report',
  UPLOAD_TO_IPFS: 'uploadToIpfs',
  INDEX_CONTRACT_EVENT: 'indexContractEvent',
  VERIFY_ACCESS: 'verifyAccess',
  WEBHOOK_DELIVER: 'webhook-deliver',
} as const;

export const JOB_STATUS = {
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
} as const;
