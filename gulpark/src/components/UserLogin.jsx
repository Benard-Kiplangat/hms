import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useBusinessConfig } from "../config";

export default function UserLogin() {
  const [mode, setMode] = useState("pin");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const { login, loginWithPin, currentUser } = useAuth();
  const navigate = useNavigate();
  const { config } = useBusinessConfig();

  useEffect(() => {
    if (currentUser) {
      navigate("/", { replace: true });
    }
  }, [currentUser, navigate]);

  const changeMode = (nextMode) => {
    setMode(nextMode);
    setError("");
  };

  const addPinDigit = (digit) => {
    setPin((current) => current.length < 12 ? current + digit : current);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      const success = mode === "pin"
        ? await loginWithPin(pin)
        : await login(username.trim(), password);
      if (!success) {
        setError(mode === "pin"
          ? "Invalid PIN."
          : "Invalid username or password.");
        return;
      }
      navigate("/", { replace: true });
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--canvas)] p-4">
      <section className="w-full w-[324px] rounded-2xl border border-[var(--line)] bg-white p-7 shadow-[0_24px_70px_rgba(36,43,49,0.12)] sm:p-8">
        <div className="text-center">
          <div className="text-2xl font-black tracking-[0.16em] text-[var(--red)]">{config.businessName}</div>
          <div className="mx-auto mt-3 h-1 w-10 rounded-full bg-[var(--gold)]" />
          <h1 className="mt-4 text-xl font-bold text-[var(--ink)]">
            {mode === "pin" ? "PIN login" : "Username and password login"}
          </h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            {mode === "pin"
              ? "Enter your unique PIN to continue"
              : "Sign in with your account credentials"}
          </p>
        </div>

        <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
          {mode === "pin" ? (
            <div className="block">
              <input
                autoComplete="current-password"
                inputMode="numeric"
                pattern="[0-9]{4,12}"
                maxLength={12}
                required
                type="password"
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))}
                placeholder="Enter your PIN"
                aria-label="PIN"
                className="mt-1 w-full rounded-xl border border-[var(--line)] bg-[var(--canvas)] px-4 py-4 text-center text-[var(--ink)] outline-none transition"
              />
              <div className="mt-3 grid grid-cols-3 gap-2" aria-label="PIN keypad">
                {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => (
                  <button
                    key={digit}
                    type="button"
                    onClick={() => addPinDigit(digit)}
                    className="rounded-xl border border-[var(--line)] bg-[var(--canvas)] py-3 text-lg font-bold text-[var(--ink)] transition hover:border-[var(--red)] hover:bg-[var(--red-tint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--red)]"
                    aria-label={`Enter ${digit}`}
                  >
                    {digit}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setPin("")}
                  className="rounded-xl border border-[var(--line)] bg-[var(--canvas)] py-3 text-sm font-bold text-[var(--muted)] transition hover:border-[var(--red)] hover:bg-[var(--red-tint)] hover:text-[var(--red)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--red)]"
                  aria-label="Clear PIN"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => addPinDigit("0")}
                  className="rounded-xl border border-[var(--line)] bg-[var(--canvas)] py-3 text-lg font-bold text-[var(--ink)] transition hover:border-[var(--red)] hover:bg-[var(--red-tint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--red)]"
                  aria-label="Enter 0"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={() => setPin((current) => current.slice(0, -1))}
                  className="rounded-xl border border-[var(--line)] bg-[var(--canvas)] py-3 text-sm font-bold text-[var(--muted)] transition hover:border-[var(--red)] hover:bg-[var(--red-tint)] hover:text-[var(--red)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--red)]"
                  aria-label="Delete last digit"
                >
                  Delete
                </button>
              </div>
            </div>
          ) : (
            <>
              <label className="block">
                <span className="text-sm font-bold text-[var(--ink)]">Username</span>
                <input
                  autoFocus
                  autoComplete="username"
                  required
                  type="text"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="Your username"
                  className="mt-1 w-full rounded-xl border border-[var(--line)] bg-[var(--canvas)] px-4 py-3 text-[var(--ink)] outline-none transition focus:border-[var(--red)] focus:ring-4 focus:ring-[var(--red-tint)]"
                />
              </label>
              <label className="block">
                <span className="text-sm font-bold text-[var(--ink)]">Password</span>
                <input
                  autoComplete="current-password"
                  required
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Your password"
                  className="mt-1 w-full rounded-xl border border-[var(--line)] bg-[var(--canvas)] px-4 py-3 text-[var(--ink)] outline-none transition focus:border-[var(--red)] focus:ring-4 focus:ring-[var(--red-tint)]"
                />
              </label>
            </>
          )}

          {error && (
            <p role="alert" className="rounded-lg border border-[var(--red)]/15 bg-[var(--red-tint)] p-3 text-sm font-bold text-[var(--red)]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-[var(--red)] py-3 font-black text-white shadow-sm transition hover:bg-[var(--red-dark)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--red-tint)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Signing in..." : "Sign in"}
          </button>
        </form>

        <div className="mt-5 text-center">
          <button
            type="button"
            onClick={() => changeMode(mode === "pin" ? "password" : "pin")}
            className="text-xs font-semibold text-[var(--muted)] underline decoration-[var(--gold)] underline-offset-4 transition hover:text-[var(--red)]"
          >
            {mode === "pin" ? "Use username and password" : "Use PIN"}
          </button>
        </div>
      </section>
    </main>
  );
}
