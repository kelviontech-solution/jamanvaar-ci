import { FirstLoginPasswordGate } from '@jamanvaar/ui';
import {PickupDisplay} from './components/operations/PickupDisplay';
import {initializeDisplayPreferences} from '@jamanvaar/ui';
import { verifyInstalledUpdate } from '@jamanvaar/ui';
import { bootDurableStorage, renderDurableStorageFailure } from '@jamanvaar/database';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { DeviceGateOverlay, PlatformNoticeBanner, CommandActivityToast } from '@jamanvaar/ui';
import { DeviceGate } from '@jamanvaar/sync';
import './index.css';
initializeDisplayPreferences({ application: () => location.pathname.startsWith('/kiosk-admin') ? 'kiosk-admin' : 'restaurant-admin', restaurantKey: 'jamanvaar_cloud_restaurant_id', subscribe: listener => DeviceGate.subscribe(listener) });
import { resetTerminal, startPlatformNoticePolling } from './cloud/cloudClient';
import { adminBranchStorageApp,storedAdminBranch } from './adminBranchScope';
import { KioskConfigurationRepository } from '@jamanvaar/database';

// BUG-145 follow-up: a device credential the cloud no longer recognises is fixed by reconnecting this console
// again, not by blocking the screen — see DeviceGate's own comment. This is what actually does that unbinding
// (the local admin login and this console's own database are untouched — only the cloud/device link resets).
DeviceGate.onIdentityInvalid(() => {
  resetTerminal();
  window.location.reload();
});

startPlatformNoticePolling();

// Updates require a staff maintenance action; startup only verifies a previous handoff.


// The local database moves from localStorage to SQLite before anything reads it. If the browser can't, the app carries on as before.
if(new URLSearchParams(location.search).has('pickup')){
  ReactDOM.createRoot(document.getElementById('root')!).render(<PickupDisplay/>);
} else void bootDurableStorage({ appId: adminBranchStorageApp(), migrateLegacy: !storedAdminBranch(), restaurantId: localStorage.getItem('jamanvaar_cloud_restaurant_id') }).then(() => {
  const branch=storedAdminBranch();if(branch&&branch!=='all')KioskConfigurationRepository.bindBranch(branch);
  DeviceGate.reload();
  void verifyInstalledUpdate();
  window.addEventListener('focus', () => void verifyInstalledUpdate());
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
      <FirstLoginPasswordGate />
      <PlatformNoticeBanner />
      <CommandActivityToast />
      <DeviceGateOverlay appName="Admin device" />
    </React.StrictMode>
  );
}).catch(renderDurableStorageFailure);

// An installable app that opens with no signal: the shell is cached by ./sw.js (production builds only, so development
// never serves a stale copy). The restaurant's own data lives in the app's own database, and the API is never cached.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}
