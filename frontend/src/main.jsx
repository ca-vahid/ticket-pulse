import React from 'react';
import ReactDOM from 'react-dom/client';
import { PublicClientApplication, EventType } from '@azure/msal-browser';
import { MsalProvider } from '@azure/msal-react';
import { msalConfig } from './config/msalConfig';
import App from './App.jsx';
import './index.css';
import './holiday/holiday.css';
import { installMotionPreference } from './utils/motionPreference';
import { installHoliday } from './holiday/holidayState';
import { installPwa } from './utils/pwa';
import { installReleaseRefresh } from './utils/releaseRefresh';
import { installChunkErrorReload } from './utils/lazyRoute';
import { preloadCurrentRoute } from './routes/lazyPages';

function start() {
  // A release replaced a chunk this tab still points at: reload once (guarded).
  installChunkErrorReload();
  // Fetch the opened page's chunk while MSAL initialises, not after sign-in.
  preloadCurrentRoute();
  // Motion is decided by the app (On by default) before the first paint.
  installMotionPreference();
  // Holiday look, 23 Dec 2026 to 5 Jan 2027 (holiday/acts.js).
  installHoliday();
  // Installable app: service worker + the browser's install prompt.
  installPwa();
  // A tab left open picks up a new release while nobody is using it.
  installReleaseRefresh();

  const msalInstance = new PublicClientApplication(msalConfig);

  msalInstance.initialize().then(() => {
    const accounts = msalInstance.getAllAccounts();
    if (accounts.length > 0) {
      msalInstance.setActiveAccount(accounts[0]);
    }

    msalInstance.addEventCallback((event) => {
      if (event.eventType === EventType.LOGIN_SUCCESS && event.payload.account) {
        msalInstance.setActiveAccount(event.payload.account);
      }
    });

    ReactDOM.createRoot(document.getElementById('root')).render(
      <React.StrictMode>
        <MsalProvider instance={msalInstance}>
          <App />
        </MsalProvider>
      </React.StrictMode>,
    );
  });
}

// The old address is forwarding to ticketpulse.bgcsi.com (index.html): don't start
// sign-in, the service worker or API calls on a page that is about to go away.
if (!window.__tpMovingHost) start();
