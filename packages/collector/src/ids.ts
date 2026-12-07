import { randomBytes } from 'node:crypto';

/** 32 hex chars — compatible with W3C/OpenTelemetry trace ids. */
export const newTraceId = (): string => randomBytes(16).toString('hex');
/** 16 hex chars — compatible with OpenTelemetry span ids. */
export const newSpanId = (): string => randomBytes(8).toString('hex');
