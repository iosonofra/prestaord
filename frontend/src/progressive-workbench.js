export function getWorkbenchStage({
  selectedOrderCount = 0,
  ordersConfirmed = false,
  selectedRowCount = 0,
  hasSelectedProduct = false,
  readyToConfirm = false,
} = {}) {
  if (readyToConfirm) return 'confirm';
  if (hasSelectedProduct) return 'review';
  if (selectedRowCount > 0) return 'product';
  if (selectedOrderCount > 0 && ordersConfirmed) return 'rows';
  return 'orders';
}

export function getDefaultWorkbenchPanel(stage) {
  if (stage === 'orders') return 'orders';
  if (stage === 'rows') return 'rows';
  return 'action';
}

export function countAdvancedOrderFilters(filters = {}, defaultLimit = '20') {
  return [
    filters.dateFrom,
    filters.dateTo,
    String(filters.limit || defaultLimit) !== String(defaultLimit),
  ].filter(Boolean).length;
}
