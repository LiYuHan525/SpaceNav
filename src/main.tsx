import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

// Immediately apply cached theme to avoid any flash of unstyled theme
try {
  const cachedTheme = localStorage.getItem('spacenav_theme') || 'ocean-glass';
  document.documentElement.dataset.theme = cachedTheme;
} catch {
  document.documentElement.dataset.theme = 'ocean-glass';
}

// Chrome by default forces keyboard focus onto the omnibox (address bar) when a new tab opens.
// Silently replacing location with a query parameter treats it as an internal page navigation,
// which releases Chrome's native omnibox lock and allows the page's search input to autofocus.
if (!location.search.includes('focus=true')) {
  location.replace(location.pathname + (location.search ? `${location.search}&focus=true` : '?focus=true'));
} else {
  createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
}
