import assert from 'node:assert/strict';
import test from 'node:test';
import { getCanonicalSuggestions } from '../frontend/src/canonical-suggestions.js';

test('raggruppa il suggerimento canonico mantenendo tutti gli ID originali', () => {
  const suggestions = getCanonicalSuggestions([
    {
      productId: '101',
      productName: 'Variante A',
      canonicalization: { originalProductId: '101', motherProductId: '100', groupName: 'Famiglia' },
    },
    {
      productId: '102',
      productName: 'Variante B',
      canonicalization: { originalProductId: '102', motherProductId: '100', groupName: 'Famiglia' },
    },
  ]);

  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].motherProductId, '100');
  assert.deepEqual(suggestions[0].originalProductIds, ['101', '102']);
  assert.deepEqual(suggestions[0].originalProducts, [
    { id: '101', name: 'Variante A' },
    { id: '102', name: 'Variante B' },
  ]);
  assert.equal(suggestions[0].matchedRowCount, 2);
});
