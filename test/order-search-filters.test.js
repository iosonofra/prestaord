import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getInitialOrderFilters,
  resolveOrderSearchFilters,
} from '../frontend/src/order-search-filters.js';

test('il reset conclusivo azzera la ricerca e ripristina i filtri configurati', () => {
  assert.deepEqual(getInitialOrderFilters({
    defaultOrderState: '7',
    orderDateFrom: '2026-07-01',
    orderDateTo: '2026-07-31',
    orderLimit: '50',
  }), {
    q: '',
    orderState: '7',
    dateFrom: '2026-07-01',
    dateTo: '2026-07-31',
    limit: '50',
  });
});

test('un evento click non può sostituire i filtri correnti della ricerca', () => {
  const current = {
    q: 'EXEOXZVVT',
    orderState: '12',
    dateFrom: '',
    dateTo: '',
    limit: '20',
  };
  const clickEvent = {
    type: 'click',
    currentTarget: {},
    preventDefault() {},
  };

  assert.equal(resolveOrderSearchFilters(clickEvent, current), current);
  assert.equal(resolveOrderSearchFilters(current, {}), current);
});
