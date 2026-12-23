import { QUEUE_NAMES } from './queue.constants';

describe('QUEUE_NAMES', () => {
  it('defines PANIC_ALERTS and OCR queue names', () => {
    expect(QUEUE_NAMES.PANIC_ALERTS).toBe('panic-alerts');
    expect(QUEUE_NAMES.OCR).toBe('ocr');
  });

  it('has no undefined or duplicate queue names', () => {
    const values = Object.values(QUEUE_NAMES);
    expect(values.every((v) => typeof v === 'string' && v.length > 0)).toBe(true);
    expect(new Set(values).size).toBe(values.length);
  });
});
