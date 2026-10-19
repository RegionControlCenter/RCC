/*
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL
 */

import {rccFeatureFromPath} from './lib/rccFeatures';
import {openRccExtension} from './services/rccBridge';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider, useLocation } from 'react-router-dom';
import './i18n';
import './index.css';
import App from './App';
import {RCC_EMBED,initializeRccBridge,connectRccNavigation,publishRccLocation,RccDisconnected} from './services/rccBridge';
import LoginPage from './pages/LoginPage';
import OAuthCallback from './pages/OAuthCallback';
import NotFound from './pages/NotFound';
import { AdminPanel } from './pages/AdminPanel.lazy';
import { ProtectedRoute } from './components/layout/ProtectedRoute';
import { getBasePath } from './lib/basePath';
import { loadLogoOnce } from './lib/logoCache';

(() => {
  try {
    const persisted = localStorage.getItem('stalwart-ui');
    if (persisted) {
      const parsed = JSON.parse(persisted);
      const theme = parsed?.state?.theme;
      if (theme === 'dark' || theme === 'light') {
        document.documentElement.classList.toggle('dark', theme === 'dark');
        return;
      }
    }
    // eslint-disable-next-line no-empty
  } catch {}
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  document.documentElement.classList.toggle('dark', !!prefersDark);
})();

loadLogoOnce();

const basePath = getBasePath();

function ExtensionAwarePanel(){const location=useLocation();const feature=rccFeatureFromPath(location.pathname);useEffect(()=>{if(feature)openRccExtension(feature);},[feature]);return feature?<p style={{padding:32}}>PolyON 고급 관리로 연결하고 있습니다.</p>:<AdminPanel/>;}

const router = createBrowserRouter(
  [
    {
      path: '/',
      element: <App />,
      errorElement: <NotFound />,
      children: [
        { path: 'login', element: RCC_EMBED ? <RccDisconnected /> : <LoginPage /> },
        { path: 'oauth/callback', element: <OAuthCallback /> },
        {
          path: ':section/*',
          element: (
            <ProtectedRoute>
              <ExtensionAwarePanel />
            </ProtectedRoute>
          ),
        },
        {
          index: true,
          element: (
            <ProtectedRoute>
              <ExtensionAwarePanel />
            </ProtectedRoute>
          ),
        },
      ],
    },
  ],
  { basename: basePath },
);

connectRccNavigation((path)=>{void router.navigate(path,{replace:true});});
router.subscribe(({location})=>publishRccLocation(location.pathname.replace(/^\/stalwart-console/, '')+location.search+location.hash));
const rccConnected=await initializeRccBridge();
publishRccLocation(router.state.location.pathname.replace(/^\/stalwart-console/, '')+router.state.location.search+router.state.location.hash);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {rccConnected ? <RouterProvider router={router} /> : <RccDisconnected />}
  </StrictMode>,
);
