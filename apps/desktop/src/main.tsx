import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DEFAULT_APPEARANCE, useAppearance, useApplyAppearance } from '@studio-pulse/ui';
import '@studio-pulse/ui/styles.css';
import '@studio-pulse/ui/workspace.css';
import '@studio-pulse/ui/sidebar.css';
import './styles/app.css';
import './styles/activities.css';
import './styles/indicator.css';
import { useSettings } from './hooks/useLive';
import { MainApp } from './app/MainApp';
import { EntryScreen, ErrorBoundary } from './components/common';
import { IndicatorApp } from './indicator/IndicatorApp';
import { SignInApp } from './signIn/SignInApp';
import { currentWindowLabel, isTauriRuntime } from './lib/api';
import { APPEARANCE_KEY } from './lib/preferences';

/** Shown when the page is opened outside the desktop shell (e.g. a plain browser). No mock data. */
function OutsideDesktop() {
  return (
    <EntryScreen
      title="Studio Pulse must run inside the desktop app"
      lead="This page talks to the Studio Pulse tracker on your computer and can’t work in a regular browser."
    />
  );
}

const runtime = isTauriRuntime();
const windowLabel = runtime ? currentWindowLabel() : null;
document.documentElement.dataset.window = windowLabel === 'indicator' ? 'indicator' : 'main';

function DesktopWindows() {
  const theme = useSettings().data?.general.theme ?? 'dark';
  const [appearance] = useAppearance(APPEARANCE_KEY);
  // The compact indicator has a fixed size, so its text and spacing keep theirs.
  const sized = windowLabel === 'indicator' ? { ...DEFAULT_APPEARANCE, contrast: appearance.contrast } : appearance;
  useApplyAppearance({ ...sized, theme });
  if (windowLabel === 'indicator') {
    return (
      <ErrorBoundary label="The indicator">
        <IndicatorApp />
      </ErrorBoundary>
    );
  }
  if (windowLabel === 'sign-in') {
    return (
      <ErrorBoundary label="Signing in">
        <SignInApp />
      </ErrorBoundary>
    );
  }
  return <MainApp />;
}

const container = document.getElementById('root');
if (!container) throw new Error('#root element missing');
createRoot(container).render(
  <StrictMode>
    {runtime ? <DesktopWindows /> : <OutsideDesktop />}
  </StrictMode>,
);
