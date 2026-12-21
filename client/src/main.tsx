import '@fontsource-variable/manrope';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './index.css';
import './workspace.css';

/**
 * The whole application is mounted here, and nothing else happens at startup: no
 * analytics script, no third-party font, no cookie banner, no localStorage write.
 * That is R11 expressed as code — there is no call to track anything.
 */
const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element in index.html');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
);
