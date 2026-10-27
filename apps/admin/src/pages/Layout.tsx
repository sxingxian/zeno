import { Monkey } from '@zeno/ui';
import { useEffect, useRef, useState } from 'react';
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
  // Phones and small tablets: the menu is a drawer behind a hamburger button.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  useEffect(() => setMenuOpen(false), [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    drawer.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        menuBtn.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    document.body.classList.add('menu-open');
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('menu-open');
    };
  }, [menuOpen]);

  // Open PDPA requests, shown as a count in the menu (refreshed on navigation).
  useEffect(() => {
    if (!seesPdpa) return;
    api
      .get<{ open_pdpa: number }>('/v1/admin/overview')
      .then((o) => setOpenPdpa(o.open_pdpa))
      .catch(() => setOpenPdpa(null));
  }, [seesPdpa, pathname]);

  // On phones, tables turn into stacked cards; each cell needs its column name.
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const label = () => {
      main.querySelectorAll<HTMLTableElement>('table.z-table').forEach((table) => {
        const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
        table.querySelectorAll('tbody tr').forEach((tr) => {
          [...tr.children].forEach((td, i) => {
            const l = heads[i] ?? '';
            if ((td as HTMLElement).dataset.label !== l) (td as HTMLElement).dataset.label = l;
          });
        });
      });
    };
    label();
    const mo = new MutationObserver(label);
    mo.observe(main, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);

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
    { to: '/ads', label: 'Ads', icon: 'ad', show: true },
    { to: '/legal', label: 'Legal and FAQ', icon: 'doc', show: true },
    { to: '/compliance', label: 'PDPA and audit log', icon: 'shield', show: seesPdpa, count: openPdpa },
    { to: '/staff', label: 'Staff', icon: 'team', show: can(role, 'owner') },
  ];
  const current = links.find((l) => (l.to === '/' ? pathname === '/' : pathname.startsWith(l.to)));
  return (
    <div className={`shell${menuOpen ? ' is-menu-open' : ''}`}>
      <header className="topbar">
        <button
          ref={menuBtn}
          type="button"
          className="menu-btn"
          aria-label="Menu"
          aria-expanded={menuOpen}
          aria-controls="admin-menu"
          onClick={() => setMenuOpen((o) => !o)}
        >
          <span aria-hidden="true" />
        </button>
        <span className="topbar-title">{current?.label ?? 'Admin'}</span>
        <Monkey width={26} height={26} />
      </header>
      <div className="scrim" aria-hidden="true" onClick={() => setMenuOpen(false)} />
      <aside className="side" id="admin-menu" ref={drawer}>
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
      <main className="main" ref={mainRef}>
        <Outlet />
      </main>
    </div>
  );
}
