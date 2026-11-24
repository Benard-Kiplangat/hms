import { useCallback, useEffect, useRef, useState } from "react";
import { useBusinessConfig } from "../config";

const API_BASE = "https://api.yelivate.top/api/mpesa";
const POLL_INTERVAL = 3000;
const MAX_ATTEMPTS = 30;

/** "0712 345 678" | "+254712345678" | "712345678" -> "254712345678" (or null if invalid) */
export function normalizeKenyanPhone(input) {
  let p = String(input || "").replace(/\D/g, "");
  if (p.startsWith("0")) p = "254" + p.slice(1);
  else if (/^[17]\d{8}$/.test(p)) p = "254" + p;
  return /^254\d{9}$/.test(p) ? p : null;
}

/**
 * status: "idle" | "sending" | "pending" | "success" | "failed" | "timeout"
 */
export default function useMpesaStk() {
  const { config } = useBusinessConfig();
  const [status, setStatus] = useState("idle");
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const checkoutRef = useRef(null);
  const runRef = useRef(0); // bumping this cancels any running poll

  // Stop polling / state updates on unmount
  useEffect(() => () => { runRef.current += 1; }, []);

  const checkStatus = useCallback(
    async (checkoutRequestId, runId) => {
      try {
        const res = await fetch(
          `${API_BASE}/status/${checkoutRequestId}?business=${config.businessCode}`, {
          headers: {
              "X-Api-Key" : "gulparkapikeysecret"
            },
          }
        );
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.message || "Unable to check M-PESA status.");
        }
        if (runId !== runRef.current) return "cancelled";

        const payment = data.payment || {};

        if (payment.status === "completed") {
          setReceipt(payment.transactionId || "");
          setStatus("success");
          return "success";
        }
        if (payment.status === "failed") {
          setMessage(
            payment.resultDesc ||
              payment.resultDescription ||
              "Payment was rejected or cancelled."
          );
          setStatus("failed");
          return "failed";
        }
        setStatus("pending");
        return "pending";
      } catch (err) {
        console.error("M-PESA status check failed:", err);
        return "pending"; // transient error: keep waiting
      }
    },
    [config.businessCode]
  );

  const poll = useCallback(
    async (checkoutRequestId, runId) => {
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        if (runId !== runRef.current) return;
        const result = await checkStatus(checkoutRequestId, runId);
        if (result !== "pending") return;
        await new Promise((r) => setTimeout(r, POLL_INTERVAL));
      }
      // Stopped waiting, but the customer may still pay -> not "failed"
      if (runId === runRef.current) setStatus("timeout");
    },
    [checkStatus]
  );

  const start = useCallback(
    async ({ phone, amount, reference }) => {
      const phoneNumber = normalizeKenyanPhone(phone);
      const amt = Number(amount);

      if (!phoneNumber) {
        setStatus("failed");
        setMessage("Enter a valid Kenyan M-PESA number.");
        return;
      }
      if (!Number.isFinite(amt) || amt <= 0) {
        setStatus("failed");
        setMessage("Invalid payment amount.");
        return;
      }

      const runId = ++runRef.current;
      setStatus("sending");
      setMessage("");
      setReceipt("");

      try {
        const res = await fetch(
          `${API_BASE}/stkpush?business=${config.businessCode}`,
          {
            method: "POST",
            headers: { 
              "Content-Type": "application/json",
              "X-Api-Key" : "gulparkapikeysecret"
            },
            body: JSON.stringify({
              phoneNumber,
              amount: amt,
              accountReference: reference || "Meal payment",
              transactionDesc: config.transactionDescription,
            }),
          }
        );
        const data = await res.json();

        if (!res.ok || !data.success) {
          throw new Error(
            data.message || data.errorMessage || "Failed to initiate M-PESA payment."
          );
        }

        const checkoutRequestId = data.CheckoutRequestID || data.checkoutRequestId;
        if (!checkoutRequestId) {
          throw new Error("M-PESA did not return a CheckoutRequestID.");
        }

        if (runId !== runRef.current) return;
        checkoutRef.current = checkoutRequestId;
        setStatus("pending");
        poll(checkoutRequestId, runId);
      } catch (err) {
        console.error("M-PESA payment error:", err);
        if (runId !== runRef.current) return;
        setStatus("failed");
        setMessage(err?.message || "Unable to initiate M-PESA payment.");
      }
    },
    [config.businessCode, config.transactionDescription, poll]
  );

  /** Manual "check status" (also resumes polling after a timeout) */
  const refresh = useCallback(async () => {
    if (!checkoutRef.current || refreshing) return;
    setRefreshing(true);
    try {
      await checkStatus(checkoutRef.current, runRef.current);
    } finally {
      setRefreshing(false);
    }
  }, [checkStatus, refreshing]);

  const reset = useCallback(() => {
    runRef.current += 1;
    checkoutRef.current = null;
    setStatus("idle");
    setMessage("");
    setReceipt("");
  }, []);

  return { status, message, receipt, refreshing, start, refresh, reset };
}
