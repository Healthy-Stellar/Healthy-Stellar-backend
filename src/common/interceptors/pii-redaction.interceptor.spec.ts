import { PiiRedactionInterceptor } from './pii-redaction.interceptor';

describe('PiiRedactionInterceptor', () => {
  let interceptor: PiiRedactionInterceptor;

  beforeEach(() => {
    interceptor = new PiiRedactionInterceptor();
  });

  const run = (data: any) => {
    const next: any = { handle: () => ({ pipe: (fn: any) => fn({ next: () => ({}) }) }) };
    // Directly exercise the private redact via intercept's map operator.
    let result: any;
    const observable: any = {
      pipe: (operator: any) => {
        const mapped = operator({ next: () => data });
        result = mapped;
        return mapped;
      },
    };
    interceptor.intercept({} as any, { handle: () => observable } as any);
    return result;
  };

  it('preserves Date values instead of serializing them as {}', () => {
    const output = run({ createdAt: new Date(0) });
    expect(JSON.stringify(output)).toBe('{"createdAt":"1970-01-01T00:00:00.000Z"}');
  });

  it('preserves Buffer values', () => {
    const buf = Buffer.from([97, 98]);
    const output = run({ data: buf });
    expect(output.data).toBe(buf);
  });

  it('redacts PII fields in plain objects and arrays', () => {
    const output = run({ email: 'a@b.com', nested: [{ phone: '123' }] });
    expect(output.email).toBe('[REDACTED]');
    expect(output.nested[0].phone).toBe('[REDACTED]');
  });
});
