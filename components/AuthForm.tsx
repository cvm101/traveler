"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { getSupabaseBrowserClient } from "@/lib/supabaseClient";
import { logger } from "@/lib/logger";

type Mode = "login" | "signup";

export default function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const isSignup = mode === "signup";

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setBusy(true);

    try {
      const supabase = getSupabaseBrowserClient();

      if (isSignup) {
        if (displayName.trim().length < 2) {
          setErrorMsg("Display name must be at least 2 characters.");
          return;
        }
        logger.info("auth", "signUp attempt", { email });
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            data: { display_name: displayName.trim() },
          },
        });
        if (error) {
          logger.error("auth", "signUp failed", { email, error: error.message });
          setErrorMsg(error.message);
          return;
        }
        logger.info("auth", "signUp ok", {
          email,
          userId: data.user?.id,
          hasSession: !!data.session,
        });

        if (!data.session) {
          // Email confirmation required (depends on Supabase settings).
          setInfoMsg(
            "Account created. Please check your email to confirm, then log in.",
          );
          return;
        }
        router.replace("/");
        router.refresh();
      } else {
        logger.info("auth", "signIn attempt", { email });
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) {
          logger.error("auth", "signIn failed", { email, error: error.message });
          setErrorMsg(error.message);
          return;
        }
        logger.info("auth", "signIn ok", { email });
        router.replace("/");
        router.refresh();
      }
    } catch (e) {
      logger.error("auth", "auth submit threw", { error: e });
      setErrorMsg((e as Error)?.message ?? "Unexpected error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-brand-50 to-slate-100 p-6">
      <div className="w-full max-w-sm rounded-2xl bg-white p-8 shadow-xl ring-1 ring-slate-200">
        <h1 className="mb-1 text-2xl font-bold text-slate-900">
          {isSignup ? "Create your account" : "Welcome back"}
        </h1>
        <p className="mb-6 text-sm text-slate-600">
          {isSignup
            ? "Sign up to travel together with your friends."
            : "Log in to join your travel room."}
        </p>

        <form onSubmit={onSubmit} className="space-y-4">
          {isSignup && (
            <div>
              <label htmlFor="display_name" className="mb-1 block text-sm font-medium text-slate-700">
                Display name
              </label>
              <input
                id="display_name"
                type="text"
                required
                minLength={2}
                maxLength={40}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                placeholder="e.g. Alex"
                autoComplete="nickname"
              />
            </div>
          )}

          <div>
            <label htmlFor="email" className="mb-1 block text-sm font-medium text-slate-700">
              Email
            </label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
              placeholder="you@example.com"
              autoComplete="email"
            />
          </div>

          <div>
            <label htmlFor="password" className="mb-1 block text-sm font-medium text-slate-700">
              Password
            </label>
            <input
              id="password"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
              autoComplete={isSignup ? "new-password" : "current-password"}
            />
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              {errorMsg}
            </div>
          )}
          {infoMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
              {infoMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-brand-600 px-4 py-2.5 font-medium text-white shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? "Please wait..." : isSignup ? "Create account" : "Log in"}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-slate-600">
          {isSignup ? (
            <>
              Already have an account?{" "}
              <Link href="/login" className="font-medium text-brand-700 hover:underline">
                Log in
              </Link>
            </>
          ) : (
            <>
              New here?{" "}
              <Link href="/signup" className="font-medium text-brand-700 hover:underline">
                Create an account
              </Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
