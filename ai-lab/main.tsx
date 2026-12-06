import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import './styles.css';
import { CareApp } from './care/CareApp';
import { LocationProvider } from './care/location';
import { SessionProvider } from './care/session';
import { ToastProvider } from './care/ui';

const root = document.getElementById('root');
if (!root) throw new Error('Root element missing');

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <HashRouter>
      <ToastProvider>
        <SessionProvider>
          <LocationProvider>
            <CareApp />
          </LocationProvider>
        </SessionProvider>
      </ToastProvider>
    </HashRouter>
  </React.StrictMode>,
);
