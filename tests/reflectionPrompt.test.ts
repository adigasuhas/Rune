import { describe, expect, it } from 'vitest';
import { fromReflectionOption, shouldAskReflection, toReflectionOption } from '@/lib/reflectionPrompt';

describe('whether finishing a task asks for a reflection', () => {
  it('follows the project when it has a choice', () => {
    expect(shouldAskReflection(true, false)).toBe(true);
    expect(shouldAskReflection(false, true)).toBe(false);
  });
  it('otherwise follows the account, which asks by default', () => {
    expect(shouldAskReflection(null, false)).toBe(false);
    expect(shouldAskReflection(undefined, true)).toBe(true);
    expect(shouldAskReflection(null, undefined)).toBe(true);
    expect(shouldAskReflection(undefined, null)).toBe(true);
  });
  it('maps the project form choices both ways', () => {
    for (const v of [true, false, null] as const) expect(fromReflectionOption(toReflectionOption(v))).toBe(v);
    expect(toReflectionOption(undefined)).toBe('default');
  });
});
