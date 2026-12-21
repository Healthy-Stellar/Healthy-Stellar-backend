import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

const PII_FIELDS = [
  'email',
  'phone',
  'phoneNumber',
  'address',
  'ssn',
  'nationalId',
  'dateOfBirth',
  'dob',
  'creditCard',
  'cardNumber',
  'cvv',
  'password',
  'ipAddress',
  'fullName',
  'firstName',
  'lastName',
];

function isPiiField(key: string): boolean {
  const normalized = key.toLowerCase();
  for (const field of PII_FIELDS) {
    if (normalized.includes(field)) return true;
  }
  return false;
}

function redact(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(redact);
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      result[k] = isPiiField(k) ? '[REDACTED]' : redact(v);
    }
    return result;
  }
  return value;
}

@Injectable()
export class PiiRedactionInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    return next.handle().pipe(map((data) => this.redact(data)));
  }

  private redact(value: any): any {
    if (value === null || value === undefined) {
      return value;
    }

    if (typeof value !== 'object') {
      return value;
    }

    // Preserve non-plain objects (Date, Buffer, Decimal/BigNumber, etc.)
    // and anything that knows how to serialize itself via toJSON().
    if (typeof value.toJSON === 'function') {
      return value;
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.redact(item));
    }

    if (!this.isPlainObject(value)) {
      return value;
    }

    const result: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (PII_FIELDS.includes(k)) {
        result[k] = REDACTED;
      } else {
        result[k] = this.redact(v);
      }
    }
    return result;
  }

  private isPlainObject(value: object): boolean {
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }
}
