import '@zeno/ui/base.css';
import './app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { markPlatform, stopContextMenu, stopPageZoom } from './lib/platform';

markPlatform();
stopPageZoom();
stopContextMenu();

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
