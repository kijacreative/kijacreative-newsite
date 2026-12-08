"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function NavLink({ href, children, exact = false }: { href: string; children: React.ReactNode; exact?: boolean }) {
  const path = usePathname();
  const here = exact ? path === href : path === href || path.startsWith(href + "/");
  return (
    <Link href={href} className="st-nav__link" aria-current={here ? "page" : undefined}>
      {children}
    </Link>
  );
}
