import assert from 'node:assert/strict';
import test from 'node:test';
import { getCanonicalSelectionState } from '../frontend/src/canonical-selection.js';

const groups = [{
  motherProductId: '616577',
  linkedProductIds: ['601514', '614550'],
}];

test('un ID non incluso nel gruppo viene segnalato come non associato', () => {
  const state = getCanonicalSelectionState([{
    id: '234105',
    productId: '505147',
    productName: 'Daikin ATXC50C ARXC50C',
  }], groups);

  assert.equal(state.suggestions.length, 0);
  assert.equal(state.alreadyPrincipalRows.length, 0);
  assert.equal(state.unassociatedRows[0].productId, '505147');
});

test('distingue prodotti collegati e prodotti già principali', () => {
  const state = getCanonicalSelectionState([
    {
      productId: '614550',
      canonicalization: {
        originalProductId: '614550',
        motherProductId: '616577',
        groupName: '18MILA DAIKIN',
      },
    },
    { productId: '616577' },
  ], groups);

  assert.equal(state.suggestions[0].motherProductId, '616577');
  assert.equal(state.alreadyPrincipalRows[0].productId, '616577');
  assert.equal(state.unassociatedRows.length, 0);
});
