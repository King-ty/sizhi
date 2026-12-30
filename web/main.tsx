import { localHost } from './local-host.ts';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Keep a first visit lightweight. With prior site resources, check once even
// if the visitor stays on the home page and never opens a model.
try {
  if (!localHost && Object.keys(localStorage).some(key => key.startsWith('sizhi.resource.v3.'))) {
    void import('./versioned-resources.ts').then(({ webResources }) => webResources().settled()).catch(() => {});
  }
} catch { /* Private browsing can block access to storage. */ }
