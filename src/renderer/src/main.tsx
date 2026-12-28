import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Crashed } from './components/Crashed';
import './styles.css';

window.addEventListener(
  'error',
  (e) => void window.api.log('error', `${e.message} @ ${e.filename}:${e.lineno}`),
);
window.addEventListener(
  'unhandledrejection',
  (e) => void window.api.log('error', `unhandled rejection: ${String(e.reason)}`),
);

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <StrictMode>
    <Crashed>
      <App />
    </Crashed>
  </StrictMode>,
);
