import { Monkey } from '@zeno/ui';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { AdminProvider, can, useAdmin } from './lib/admin';
import { CompliancePage } from './pages/Compliance';
import { LegalPage } from './pages/Legal';
import { Layout } from './pages/Layout';
import { LimitsPage } from './pages/Limits';
import { AdsPage } from './pages/Ads';
import { Accept, Login } from './pages/Login';
import { OverviewPage } from './pages/Overview';
import { PricingPage } from './pages/Pricing';
import { PromosPage } from './pages/Promos';
import { StaffPage } from './pages/Staff';
import { UsersPage } from './pages/Users';

function Gate() {
  const { stage, role } = useAdmin();
  if (stage === 'loading')
    return (
      <div className="boot" role="status">
        <Monkey width={48} height={48} />
        <span className="z-spinner" aria-hidden="true" />
        <span>Checking your access…</span>
      </div>
    );
  if (stage !== 'ready') return <Login />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<OverviewPage />} />
        <Route path="pricing" element={<PricingPage />} />
        <Route path="limits" element={<LimitsPage />} />
        <Route path="ads" element={<AdsPage />} />
        <Route path="legal" element={<LegalPage />} />
        {can(role, 'owner', 'support', 'compliance') && <Route path="users" element={<UsersPage />} />}
        {can(role, 'owner', 'support', 'viewer') && <Route path="promos" element={<PromosPage />} />}
        {can(role, 'owner', 'compliance') && <Route path="compliance" element={<CompliancePage />} />}
        {can(role, 'owner') && <Route path="staff" element={<StaffPage />} />}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <AdminProvider>
      <BrowserRouter basename="/admin">
        <Routes>
          <Route path="/accept" element={<Accept />} />
          <Route path="/*" element={<Gate />} />
        </Routes>
      </BrowserRouter>
    </AdminProvider>
  );
}
