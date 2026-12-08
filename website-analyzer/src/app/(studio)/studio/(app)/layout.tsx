import { can } from "@/engine/auth/permissions";
import { NavLink } from "../../_components/NavLink";
import { labelRole, requireStaff } from "../../_server/staff";
import { logoutAction } from "../actions";

export const dynamic = "force-dynamic";

// The page-level checks are the real gate. A layout is not re-run on every navigation, so each page calls
// requireStaff() itself; this only draws the frame around a person who is already signed in.
export default async function StudioAppLayout({ children }: { children: React.ReactNode }) {
  const staff = await requireStaff();
  return (
    <>
      <header className="st-header">
        <div className="st-header__inner">
          <p className="st-brand">Kija <span>Signal Test studio</span></p>
          <nav aria-label="Studio" className="st-nav">
            <NavLink href="/studio" exact>Overview</NavLink>
            <NavLink href="/studio/reports">Reports</NavLink>
            <NavLink href="/studio/leads">Leads</NavLink>
            {can(staff.role, "usage.view") ? <NavLink href="/studio/usage">Usage and limits</NavLink> : null}
          </nav>
          <form action={logoutAction} className="st-user">
            <span>{staff.name} <span className="st-dim">({labelRole(staff.role)})</span></span>
            <button type="submit" className="st-btn st-btn--quiet st-btn--small">Sign out</button>
          </form>
        </div>
      </header>
      <main id="main" className="st-main">{children}</main>
    </>
  );
}
