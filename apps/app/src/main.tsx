import '@zeno/ui/base.css';
import './app.css';
import './ink.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { markPlatform, stopContextMenu, stopPageZoom } from './lib/platform';
import { noteNiko } from './lib/superior-niko';

markPlatform();
stopPageZoom();
stopContextMenu();
noteNiko();

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
