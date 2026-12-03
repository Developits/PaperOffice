import { PortalPage } from './pages/PortalPage';
import { AdminPage } from './pages/AdminPage';

export function App() {
  const path = window.location.pathname;
  if (path === '/admin' || path.startsWith('/admin/')) {
    return <AdminPage />;
  }
  const match = /^\/u\/([^/]+)\/?$/.exec(path);
  if (match?.[1]) {
    return <PortalPage token={decodeURIComponent(match[1])} />;
  }
  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-6 text-center space-y-2">
        <h1 className="text-lg font-bold text-slate-900">PaperOffice</h1>
        <p className="text-sm text-slate-600">
          Open the personal upload link sent to you on WhatsApp to upload your documents.
        </p>
      </div>
    </div>
  );
}
