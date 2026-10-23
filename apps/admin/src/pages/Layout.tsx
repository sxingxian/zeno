import { Monkey } from '@zeno/ui';
import { NavLink, Outlet } from 'react-router';
import { ROLE_LABEL } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';

export function Layout() {
  const { role, email, signOut } = useAdmin();
  const prod = window.location.hostname === 'zeno.midnightpoetry.studio';
  const links = [
    { to: '/', label: 'Overview', show: true },
    { to: '/users', label: 'Users and subscriptions', show: can(role, 'owner', 'support', 'compliance') },
    { to: '/promos', label: 'Promo codes', show: can(role, 'owner', 'support', 'viewer') },
    { to: '/pricing', label: 'Plus pricing', show: true },
    { to: '/limits', label: 'Scan limits and settings', show: true },
    { to: '/compliance', label: 'PDPA and audit log', show: can(role, 'owner', 'compliance') },
    { to: '/staff', label: 'Staff', show: can(role, 'owner') },
  ];
  return (
    <div className="shell">
      <aside className="side">
        <NavLink to="/" className="brand" aria-label="Zeno admin home">
          <Monkey width={28} height={28} />
          <span className="z-logo-word">zeno</span>
          <span className="brand-tag">Admin</span>
        </NavLink>
        <p className={`env ${prod ? 'env--prod' : ''}`}>
          <span aria-hidden="true" />
          {prod ? 'Production' : 'Development'}
        </p>
        <nav aria-label="Admin">
          <ul className="nav">
            {links
              .filter((l) => l.show)
              .map((l) => (
                <li key={l.to}>
                  <NavLink to={l.to} end={l.to === '/'}>
                    {l.label}
                  </NavLink>
                </li>
              ))}
          </ul>
        </nav>
        <div className="me">
          <p className="strong">{email}</p>
          <p className="small z-muted">{role ? ROLE_LABEL[role] : ''} · authenticator verified</p>
          <button type="button" className="z-btn z-btn--sm z-btn--quiet" onClick={signOut}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}
