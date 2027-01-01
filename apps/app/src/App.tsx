import { lazy, Suspense, useLayoutEffect, useState } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigationType,
  useParams,
} from 'react-router';
import { UpdatePrompt } from './components/UpdatePrompt';
import { Spinner } from './components/ui';
import { useTrail } from './lib/back';
import { DraftProvider } from './lib/draft';
import { DESKTOP_QUERY, useMediaQuery } from './lib/format';
import { AcceptTerms, LegalNotices } from './lib/legal';
import { longWaiting } from './lib/long-receipt';
import { SessionProvider, useSession } from './lib/session';
import { nikoAsked } from './lib/superior-niko';
import { BillDetail, LocalBillDetail } from './routes/BillDetail';
import { Check } from './routes/Check';
import { Bills } from './routes/Bills';
import { FriendPage, Friends, FriendsDesk } from './routes/Friends';
import { Home } from './routes/Home';
import { Invite } from './routes/Invite';
import { Join, takeToken } from './routes/Join';
import { Scan } from './routes/Scan';
import {
  AppearanceSettings,
  DataSettings,
  PlanSettings,
  ProfileSettings,
  SecuritySettings,
  SettingsHome,
} from './routes/Settings';
import { Share } from './routes/Share';
import { KindPage, Spending, SpendingDesk } from './routes/Spending';
import { EmailConfirmed, SignIn } from './routes/SignIn';
import { Combine } from './routes/Combine';
import { ChooseUsername } from './routes/ChooseUsername';
import { Send } from './routes/Send';
import { Split } from './routes/Split';
import { Tap } from './routes/Tap';
import { Upload } from './routes/Upload';
import { Welcome } from './routes/Welcome';

const desk = () => import('./desktop/Desktop');
const DesktopGate = lazy(() => desk().then((m) => ({ default: m.DesktopGate })));
const DesktopLayout = lazy(() => desk().then((m) => ({ default: m.DesktopLayout })));
const HomeDesk = lazy(() => desk().then((m) => ({ default: m.HomeDesk })));
const BillsDesk = lazy(() => desk().then((m) => ({ default: m.BillsDesk })));
const Reports = lazy(() => desk().then((m) => ({ default: m.Reports })));
const AccountShell = lazy(() => desk().then((m) => ({ default: m.AccountShell })));

/**
 * Every new screen opens at the top. Going back (the back button or gesture)
 * returns to where you were on the screen before, as the browser keeps it.
 */
function ScrollToTop() {
  const { pathname } = useLocation();
  const how = useNavigationType();
  useTrail();
  useLayoutEffect(() => {
    if (how !== 'POP') window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [pathname, how]);
  return null;
}

function settingsRoutes() {
  return (
    <>
      <Route path="/settings" element={<SettingsHome />} />
      <Route path="/settings/profile" element={<ProfileSettings />} />
      <Route path="/settings/appearance" element={<AppearanceSettings />} />
      <Route path="/settings/security" element={<SecuritySettings />} />
      <Route path="/settings/plan" element={<PlanSettings />} />
      <Route path="/settings/data" element={<DataSettings />} />
    </>
  );
}

function flowRoutes() {
  return (
    <>
      <Route path="/scan" element={<Scan />} />
      <Route path="/upload" element={<Upload />} />
      <Route path="/check" element={<Check />} />
      <Route path="/split" element={<Split />} />
      <Route path="/share" element={<Share />} />
      <Route path="/send/:id" element={<Send />} />
      <Route path="/tap/:id" element={<Tap />} />
      <Route path="/combine" element={<Combine />} />
    </>
  );
}

/** Where the pages people may have bookmarked are now. */
function OldHistory() {
  const show = new URLSearchParams(useLocation().search).get('show');
  return <Navigate to={show === 'friends' || show === 'spending' ? `/${show}` : '/bills'} replace />;
}
function OldReceipt() {
  return <Navigate to={`/bills/${useParams().id ?? ''}`} replace />;
}
function oldRoutes() {
  return (
    <>
      <Route path="/history" element={<OldHistory />} />
      <Route path="/overview" element={<Navigate to="/home" replace />} />
      <Route path="/receipts" element={<Navigate to="/bills" replace />} />
      <Route path="/splits" element={<Navigate to="/bills" replace />} />
      <Route path="/shared" element={<Navigate to="/bills" replace />} />
      <Route path="/receipts/:id" element={<OldReceipt />} />
    </>
  );
}

/** A computer has no camera page, except to put the uploaded parts of a long receipt together. */
function ScanDesk() {
  const [parts] = useState(longWaiting);
  return parts ? <Scan /> : <Navigate to="/upload" replace />;
}

function JoinAfterSignIn() {
  takeToken();
  return <Navigate to="/signin?next=/join" replace />;
}

function AppRoutes() {
  const { ready, needsMfa, signedIn, me } = useSession();
  const desktop = useMediaQuery(DESKTOP_QUERY);

  if (!ready) return <Spinner label="Starting Zeno" />;

  // A confirmation link that fell back to the Site URL: show the confirmed page.
  if (
    window.location.pathname === '/' &&
    /[?&#](code|error_code)=/.test(window.location.search + window.location.hash)
  ) {
    return <EmailConfirmed />;
  }

  if (needsMfa) {
    return (
      <Routes>
        <Route path="/signin" element={<SignIn />} />
        <Route path="/signup" element={<SignIn mode="signup" />} />
        <Route path="/auth/confirmed" element={<EmailConfirmed />} />
        {/* A friend's claim link: back to it once the code is in (the token waits in this tab). */}
        <Route path="/join" element={<JoinAfterSignIn />} />
        <Route path="*" element={<Navigate to="/signin" replace />} />
      </Routes>
    );
  }

  // The terms changed and must be accepted before carrying on (switched on per version in the admin portal).
  // First, because the API refuses everything else (choosing a username too) until then.
  if (signedIn && me?.legal?.acceptRequired.length) return <AcceptTerms pending={me.legal.acceptRequired} />;

  // Every account picks a username once (new accounts after their first sign-in, existing ones on their next visit).
  if (signedIn && me && !me.guest && me.profile && !me.profile.username) return <ChooseUsername />;

  if (desktop) {
    if (signedIn && me?.tier === 'paid') {
      return (
        <Routes>
          <Route path="/signin" element={<SignIn />} />
          <Route path="/signup" element={<SignIn mode="signup" />} />
          <Route path="/auth/confirmed" element={<EmailConfirmed />} />
          <Route path="/invite" element={<Invite />} />
          <Route path="/join" element={<Join />} />
          <Route element={<DesktopLayout />}>
            <Route path="/home" element={<HomeDesk />} />
            <Route path="/bills" element={<BillsDesk />} />
            <Route path="/bills/:id" element={<BillsDesk />} />
            <Route path="/friends" element={<FriendsDesk />} />
            <Route path="/friends/:ref" element={<FriendsDesk />} />
            <Route path="/spending" element={<SpendingDesk />} />
            <Route path="/spending/:kind" element={<SpendingDesk />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/settings" element={<AccountShell />}>
              <Route index element={<Navigate to="/settings/profile" replace />} />
              <Route path="profile" element={<ProfileSettings />} />
              <Route path="appearance" element={<AppearanceSettings />} />
              <Route path="security" element={<SecuritySettings />} />
              <Route path="plan" element={<PlanSettings />} />
              <Route path="data" element={<DataSettings />} />
            </Route>
            <Route path="/scan" element={<ScanDesk />} />
            <Route path="/upload" element={<Upload />} />
            <Route path="/check" element={<Check />} />
            <Route path="/split" element={<Split />} />
            <Route path="/share" element={<Share />} />
            <Route path="/send/:id" element={<Send />} />
            <Route path="/tap/:id" element={<Tap />} />
            <Route path="/combine" element={<Combine />} />
          </Route>
          {oldRoutes()}
          <Route path="*" element={<Navigate to="/home" replace />} />
        </Routes>
      );
    }
    return (
      <Routes>
        <Route path="/signin" element={<SignIn />} />
        <Route path="/signup" element={<SignIn mode="signup" />} />
        <Route path="/auth/confirmed" element={<EmailConfirmed />} />
        <Route path="/invite" element={<Invite />} />
        <Route path="/join" element={<Join />} />
        {signedIn && <Route path="/settings/plan" element={<PlanSettings />} />}
        {!signedIn && nikoAsked() && (
          <Route path="/settings/data" element={<Navigate to="/signin" replace />} />
        )}
        <Route path="*" element={<DesktopGate />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/" element={<Welcome />} />
      <Route path="/signin" element={<SignIn />} />
      <Route path="/signup" element={<SignIn mode="signup" />} />
      <Route path="/auth/confirmed" element={<EmailConfirmed />} />
      <Route path="/invite" element={<Invite />} />
      <Route path="/join" element={<Join />} />
      {flowRoutes()}
      <Route path="/home" element={<Home />} />
      <Route path="/bills" element={<Bills />} />
      <Route path="/friends" element={<Friends />} />
      <Route path="/friends/:ref" element={<FriendPage />} />
      <Route path="/spending" element={<Spending />} />
      <Route path="/spending/:kind" element={<KindPage />} />
      <Route path="/bills/:id" element={<BillDetail />} />
      <Route path="/local/:id" element={<LocalBillDetail />} />
      {settingsRoutes()}
      {oldRoutes()}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <SessionProvider>
      <DraftProvider>
        <BrowserRouter>
          <ScrollToTop />
          <Suspense fallback={<Spinner />}>
            <AppRoutes />
          </Suspense>
          <LegalNotices />
          <UpdatePrompt />
        </BrowserRouter>
      </DraftProvider>
    </SessionProvider>
  );
}
