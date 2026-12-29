import { FirstLoginPasswordGate } from '@jamanvaar/ui';
import {initializeDisplayPreferences,DisplayPreferences} from '@jamanvaar/ui';
import { verifyInstalledUpdate } from '@jamanvaar/ui';
import { bootDurableStorage, renderDurableStorageFailure } from '@jamanvaar/database';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { DeviceGateOverlay, PlatformNoticeBanner, CommandActivityToast } from '@jamanvaar/ui';
import { DeviceGate, StaffSession } from '@jamanvaar/sync';
import { resetTerminal } from './cloud/cloudClient';
import './index.css';
initializeDisplayPreferences({ application: 'captain', restaurantKey: 'jamanvaar_captain_restaurant_id', subscribe: listener => DeviceGate.subscribe(listener) });

// BUG-145 follow-up: a device credential the cloud no longer recognises is fixed by activating this tablet
// again, not by blocking the screen — see DeviceGate's own comment. This is what actually does that unbinding.
DeviceGate.onIdentityInvalid(() => {
  resetTerminal();
  window.location.reload();
});

// Updates require a staff maintenance action; startup only verifies a previous handoff.


// The local database moves from localStorage to SQLite before anything reads it. If the browser can't, the app carries on as before.
void bootDurableStorage({ appId: 'captain', restaurantId: localStorage.getItem('jamanvaar_captain_restaurant_id') }).then(async () => {
  await StaffSession.initialize('captain', localStorage.getItem('jamanvaar_captain_restaurant_id'));
  DeviceGate.reload();
  void verifyInstalledUpdate();
  window.addEventListener('focus', () => void verifyInstalledUpdate());
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <App />
      <FirstLoginPasswordGate />
      <DisplayPreferences compact/>
      <PlatformNoticeBanner />
      <CommandActivityToast />
      <DeviceGateOverlay appName="Captain" />
    </React.StrictMode>
  );
}).catch(renderDurableStorageFailure);

// An installable app that opens with no signal: the shell is cached by ./sw.js (production builds only, so development
// never serves a stale copy). Orders and menu live in the app's own database, and the API is never cached.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}
