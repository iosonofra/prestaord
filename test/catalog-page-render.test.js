import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('la pagina Catalogo rapido viene renderizzata senza errori runtime', async () => {
  const vite = await createServer({
    configFile: 'frontend/vite.config.js',
    appType: 'custom',
    server: { middlewareMode: true },
  });

  try {
    const { ProductTemplatesPage } = await vite.ssrLoadModule('/src/main.jsx');
    const html = renderToStaticMarkup(React.createElement(ProductTemplatesPage, {
      items: [],
      query: '',
      setQuery: () => {},
      pagination: {
        page: 1,
        totalItems: 0,
        totalPages: 1,
        hasPrevious: false,
        hasNext: false,
      },
      status: { count: 0 },
      busy: '',
      error: '',
      canonicalGroups: [],
      canonicalError: '',
      onSearch: () => {},
      onClear: () => {},
      onPageChange: () => {},
      onSave: () => {},
      onDelete: () => {},
      onSaveCanonicalGroup: () => {},
      onDeleteCanonicalGroup: () => {},
      onSuggestCatalogProducts: () => [],
      onOpenSettings: () => {},
    }));

    assert.match(html, /Catalogo risultati rapidi/);
    assert.match(html, /Prodotti rapidi/);
  } finally {
    await vite.close();
  }
});
