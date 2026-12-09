import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { safeNextPath } from "@/engine/auth/next-path";
import { getStaff } from "../../_server/staff";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  await connection();
  const raw = (await searchParams).next;
  const next = safeNextPath(Array.isArray(raw) ? raw[0] : raw);
  if (await getStaff()) redirect(next);
  return (
    <main id="main" className="st-login">
      <section className="st-login__card" aria-labelledby="login-title">
        <p className="st-eyebrow">Kija Creative</p>
        <h1 id="login-title" className="st-login__title">Signal Test studio</h1>
        <p className="st-dim">For Kija staff. Public visitors use the analyzer on the website.</p>
        <LoginForm next={next} />
        <p className="st-fine">No account yet, or locked out? Ask an owner. There is no self-service sign-up or reset.</p>
      </section>
    </main>
  );
}
