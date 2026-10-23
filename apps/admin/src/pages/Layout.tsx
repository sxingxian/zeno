import { Monkey } from '@zeno/ui';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { Icon } from '../components';
import { api, ROLE_LABEL } from '../lib/clients';
import { can, useAdmin } from '../lib/admin';

export function Layout() {
  const { role, email, signOut } = useAdmin();
  const prod = window.location.hostname === 'zeno.midnightpoetry.studio';
  const { pathname } = useLocation();
  const [openPdpa, setOpenPdpa] = useState<number | null>(null);
  const seesPdpa = can(role, 'owner', 'compliance');

  // Open PDPA requests, shown as a count in the menu (refreshed on navigation).
  useEffect(() => {
    if (!seesPdpa) return;
    api
      .get<{ open_pdpa: number }>('/v1/admin/overview')
      .then((o) => setOpenPdpa(o.open_pdpa))
      .catch(() => setOpenPdpa(null));
  }, [seesPdpa, pathname]);

  const links = [
    { to: '/', label: 'Overview', icon: 'overview', show: true },
    {
      to: '/users',
      label: 'Users and subscriptions',
      icon: 'users',
      show: can(role, 'owner', 'support', 'compliance'),
    },
    { to: '/promos', label: 'Promo codes', icon: 'tag', show: can(role, 'owner', 'support', 'viewer') },
    { to: '/pricing', label: 'Plus pricing', icon: 'card', show: true },
    { to: '/limits', label: 'Scan limits and settings', icon: 'sliders', show: true },
    { to: '/compliance', label: 'PDPA and audit log', icon: 'shield', show: seesPdpa, count: openPdpa },
    { to: '/staff', label: 'Staff', icon: 'team', show: can(role, 'owner') },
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
                    <Icon name={l.icon} />
                    <span className="nav-label">{l.label}</span>
                    {!!l.count && (
                      <span className="nav-count" aria-label={`${l.count} open`}>
                        {l.count}
                      </span>
                    )}
                  </NavLink>
                </li>
              ))}
          </ul>
        </nav>
        <div className="me">
          <p className="me-name">{email}</p>
          <p className="small z-muted">{role ? ROLE_LABEL[role] : ''} · authenticator verified</p>
          <button type="button" className="me-out" onClick={signOut}>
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
