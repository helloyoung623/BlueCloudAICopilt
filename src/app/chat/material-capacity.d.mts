export const materialFileBytes: Readonly<Record<'txt'|'md'|'csv'|'pdf'|'docx'|'xlsx',number>>;
export const materialPdfLimits: Readonly<{pages:number;items:number;streamBytes:number;allocations:number}>;
export const materialOfficeLimits: Readonly<Record<string,number>>;
export const PROJECT_STORAGE_MAX_BYTES: number;
export function materialFileByteLimit(name:string): number;
export const materialTurnLimits: Readonly<{chars:number;totalChars:number;documents:number;bytes:number;deadlineMs:number;parseMs:number;blocks:number;sheets:number;rows:number;columns:number;cells:number}>;
export function browserOfficeLimits(format:'docx'|'xlsx'): Readonly<Record<string,number>>;
