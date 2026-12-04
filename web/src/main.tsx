import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { applyTheme } from './lib/theme';
import { applyDensity, applyDisplay } from './lib/display';
import { applyCachedBranding } from './lib/branding';
import './index.css';

applyTheme();
applyDisplay();
applyDensity();
applyCachedBranding();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
