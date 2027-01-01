import { describe, expect, it } from 'vitest';
import { containsFilter, searchText } from '@/lib/pif/search';

describe('list search', () => {
  it('reads one trimmed value of limited length', () => {
    expect(searchText(undefined)).toBe('');
    expect(searchText([' oat ', 'x'])).toBe('oat');
    expect(searchText('a'.repeat(500))).toHaveLength(100);
  });

  it('keeps the text inside its quoted value, and its wildcards literal', () => {
    expect(containsFilter(['name', 'brand'], 'oat')).toBe('name.ilike."%oat%",brand.ilike."%oat%"');
    expect(containsFilter(['name'], 'x",id.not.is.null,(')).toBe('name.ilike."%x\\",id.not.is.null,(%"');
    expect(containsFilter(['name'], '50%_*\\')).toBe('name.ilike."%50\\\\%\\\\__\\\\\\\\%"');
  });
});
