import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './lib/auth';
import { ThemeProvider } from './lib/theme';
import { ToastProvider } from './components/Toast';
import { AppErrorBoundary, SkeletonRows } from './components/ui';
import { AppShell } from './components/AppShell';
import Login from './pages/Login';

const Inbox = lazy(() => import('./pages/Inbox'));
const Customers = lazy(() => import('./pages/Customers'));
const Replies = lazy(() => import('./pages/Replies'));
const Channels = lazy(() => import('./pages/Channels'));
const ConnectWizard = lazy(() => import('./pages/ConnectWizard'));
const Settings = lazy(() => import('./pages/Settings'));
const NotFound = lazy(() => import('./pages/NotFound'));

function PageFallback() {
  return (
    <div className="p-6 max-w-4xl mx-auto">
      <SkeletonRows count={4} />
    </div>
  );
}

function ProtectedShell() {
  const { ready, authed } = useAuth();
  if (!ready) {
    return (
      <div className="min-h-[100dvh] bg-evergreen-bg p-6 flex items-center justify-center">
        <div className="w-full max-w-md">
          <SkeletonRows count={3} />
        </div>
      </div>
    );
  }
  if (!authed) {
    return <Navigate to="/login" replace />;
  }
  return <AppShell />;
}

export function AppRoutes() {
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<ProtectedShell />}>
          <Route path="/" element={<Navigate to="/inbox" replace />} />
          <Route path="/inbox" element={<Inbox />} />
          <Route path="/inbox/:conversationId" element={<Inbox />} />
          <Route path="/customers" element={<Customers />} />
          <Route path="/replies" element={<Replies />} />
          <Route path="/channels" element={<Channels />} />
          <Route path="/channels/connect" element={<ConnectWizard />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

export function createAppQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false
      }
    }
  });
}

const defaultQueryClient = createAppQueryClient();

export default function App() {
  return (
    <AppErrorBoundary>
      <QueryClientProvider client={defaultQueryClient}>
        <ThemeProvider>
          <AuthProvider>
            <ToastProvider>
              <BrowserRouter>
                <AppRoutes />
              </BrowserRouter>
            </ToastProvider>
          </AuthProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  );
}
