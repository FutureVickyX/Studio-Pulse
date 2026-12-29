import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@studio-pulse/ui/styles.css';
import './styles/web.css';
import './styles/auth.css';
import './styles/settings.css';
import './styles/setup.css';
import './styles/inbox.css';

import { App } from './app/App';
import { followApp } from './lib/embed';
import { captureProviderReturn } from './lib/integrationReturn';
import { dropSignInLink } from './lib/signInLink';

captureProviderReturn();
dropSignInLink(import.meta.env);
followApp();

const container = document.getElementById('root');
if (!container) throw new Error('#root element missing');
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
