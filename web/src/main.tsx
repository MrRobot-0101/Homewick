import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
// Inter with its optical-size axis: text cuts at body sizes, display cuts for big headings and figures.
import '@fontsource-variable/inter/opsz.css';
import '@fontsource-variable/inter/opsz-italic.css';
import './styles/palettes.css';
import './styles/tokens.css';
import './styles/base.css';
import { queryClient } from './lib/queryClient';
import { AuthProvider } from './lib/auth';
import { initTheme } from './lib/theme';
import { registerServiceWorker } from './pwa';
import { initNative } from './native';
import { CloudOff } from 'lucide-react';
import { Button, EmptyState, LoadingBlock, UiProvider } from './ui';
import { App } from './App';
import { DemoBadge } from './features/demo';
import { noteFromStart } from './lib/startSite';
import { watchStyles } from './lib/styles';
import { noteStarted } from './boot/progress';

noteStarted();
watchStyles();
noteFromStart();
initTheme();
registerServiceWorker();
initNative();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <UiProvider>
          <AuthProvider
            fallback={<LoadingBlock />}
            failed={(retry) => (
              <EmptyState
                icon={<CloudOff size={40} aria-hidden="true" />}
                title="Can't reach Homewick"
                body="Check this device is online, or that the Homewick server is running, then try again."
                action={<Button onClick={retry}>Try again</Button>}
              />
            )}
          >
            <App />
            <DemoBadge />
          </AuthProvider>
        </UiProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
