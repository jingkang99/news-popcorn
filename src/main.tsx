import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/unifrakturmaguntia';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </StrictMode>,
);
