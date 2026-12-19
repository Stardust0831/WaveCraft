import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { applyAppearance, loadAppearance } from './utils/appearance';

// Apply persisted font-size / color theme before first paint to avoid flashing.
applyAppearance(loadAppearance());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
