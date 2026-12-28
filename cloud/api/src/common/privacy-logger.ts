import { ConsoleLogger } from '@nestjs/common';

// Keep structured payloads and raw exception objects out of the process log.
export function privateLogValue(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Error) value = value.name + ': ' + value.message;
  if (typeof value !== 'string') return '[structured data omitted]';
  return value.slice(0, 4096)
    .replace(/[\r\n\t]/g, ' ')
    .replace(/\b(?:postgres(?:ql)?|redis|amqps?):\/\/\S+/gi, '[connection omitted]')
    .replace(/\b(?:authorization|cookie|set-cookie|x-staff-session|x-staff-approval|x-api-key)\b["']?\s*[:=].*$/i, '[headers omitted]')
    .replace(/\b(?:bearer|basic)\s+\S+/gi, '[authorization omitted]')
    .replace(/(?:password|passwd|token|secret|pin|otp|api[_-]?key)["']?\s*[:=]\s*.*$/i, '[credential omitted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[token omitted]')
    .replace(/[^\s"'<>@,]+@[^\s"'<>@,]+/g, '[email omitted]')
    .replace(/\?[^\s]+/g, '?[query omitted]');
}

export class PrivacyLogger extends ConsoleLogger {
  log(msg: unknown, ...args: unknown[]) { super.log(privateLogValue(msg), ...args.map(privateLogValue)); }
  error(msg: unknown, ...args: unknown[]) { super.error(privateLogValue(msg), ...args.map(privateLogValue)); }
  warn(msg: unknown, ...args: unknown[]) { super.warn(privateLogValue(msg), ...args.map(privateLogValue)); }
  debug(msg: unknown, ...args: unknown[]) { super.debug(privateLogValue(msg), ...args.map(privateLogValue)); }
  verbose(msg: unknown, ...args: unknown[]) { super.verbose(privateLogValue(msg), ...args.map(privateLogValue)); }
  fatal(msg: unknown, ...args: unknown[]) { super.fatal(privateLogValue(msg), ...args.map(privateLogValue)); }
}
