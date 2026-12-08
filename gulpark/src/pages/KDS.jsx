import { useEffect, useRef, useState } from "react";
import { db, usesPouchDb } from "../db";
import { normalizeSource } from "../utils/productStock";

function elapsedMins(value) {
  const timestamp = Date.parse(value || "");
  return Number.isFinite(timestamp) ? Math.max(0, Math.floor((Date.now() - timestamp) / 60000)) : 0;
}

function elapsedText(value) {
  const minutes = elapsedMins(value);
  if (minutes < 1) return "Just now";
  return `${minutes} min${minutes === 1 ? "" : "s"} ago`;
}

export default function KDS() {
  const [orders, setOrders] = useState([]);
  const [filter, setFilter] = useState("all");
  const [soundOn, setSoundOn] = useState(true);
  const [now, setNow] = useState(new Date());
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const audioRef = useRef(null);
  const soundOnRef = useRef(true);
  const knownOrderIds = useRef(null);
  const loadingOrders = useRef(false);
  const updatingOrderIds = useRef(new Set());
  const [updatingOrders, setUpdatingOrders] = useState(new Set());

  const loadOrders = async () => {
    if (loadingOrders.current) return;
    loadingOrders.current = true;
    try {
      const now = new Date();
      const cutoff = new Date(now.getTime() - 1 * 60 * 60 * 1000);
      const recentSalesResult = await db.allDocs({
        include_docs: true,
        startkey: `sale_${cutoff.toISOString()}`,
        endkey: `sale_${now.toISOString()}\uffff`,
      });
      const recentlyUpdatedLegacySales = usesPouchDb
        ? []
        : (await db.allDocs({
          include_docs: true,
          startkey: "sale_",
          endkey: `sale_${cutoff.toISOString()}`,
          updatedSince: cutoff.toISOString(),
        })).rows || [];
      const salesById = new Map(
        [
          ...(recentSalesResult.rows || []),
          ...recentlyUpdatedLegacySales,
        ].map((row) => [row.doc?._id, row.doc]).filter(([id]) => id)
      );
      const recentSales = [...salesById.values()]
        .filter((sale) => {
          const timestamp = Date.parse(sale?.actualTimestamp || sale?.timestamp || "");
          return sale?.type === "sale" && sale.isCreditSale && sale.isBulkSale &&
            Number.isFinite(timestamp) &&
            timestamp >= cutoff.getTime() && timestamp <= now.getTime();
        });

      const activeOrders = recentSales
        .filter((sale) => sale.kds !== "READY" && sale.kds !== "COMPLETED")
        .map((sale) => {
          const source = normalizeSource(sale.source);
          return {
            _id: sale._id,
            saleId: sale._id,
            orderNo: String(sale._id).slice(-6),
            tableName: sale.tableName || sale.customerName || "",
            waiterName: sale.username || "Staff",
            source,
            items: [{
              saleId: sale._id,
              productId: sale.productId,
              name: sale.name,
              qty: Number(sale.quantity) || 0,
              source,
            }],
            status: sale.kds === "PREPARING" ? "PREPARING" : "PENDING",
            createdAt: sale.actualTimestamp || sale.timestamp,
          };
        });
      activeOrders.sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
      const nextIds = new Set(activeOrders.map((order) => order._id));

      if (knownOrderIds.current) {
        const newCount = activeOrders.filter((order) => !knownOrderIds.current.has(order._id)).length;
        if (newCount > 0 && soundOnRef.current) {
          try { audioRef.current?.play().catch(() => {}); } catch {}
          setMessage(`${newCount} new order${newCount === 1 ? "" : "s"} received`);
          window.setTimeout(() => setMessage(""), 4000);
        }
      }
      knownOrderIds.current = nextIds;
      setOrders(activeOrders);
      setError("");
    } catch (loadError) {
      console.error("Failed to load kitchen orders", loadError);
      setError(loadError.message || "Could not load kitchen orders.");
    } finally {
      loadingOrders.current = false;
    }
  };

  useEffect(() => {
    const refreshOrders = async () => {
      if (document.visibilityState === "hidden") return;
      await loadOrders();
    };

    refreshOrders();
    const refreshTimer = window.setInterval(refreshOrders, 5000);
    const clockTimer = window.setInterval(() => setNow(new Date()), 10000);
    window.addEventListener("focus", refreshOrders);
    window.addEventListener("bosco:db-changed", refreshOrders);
    document.addEventListener("visibilitychange", refreshOrders);
    return () => {
      window.clearInterval(refreshTimer);
      window.clearInterval(clockTimer);
      window.removeEventListener("focus", refreshOrders);
      window.removeEventListener("bosco:db-changed", refreshOrders);
      document.removeEventListener("visibilitychange", refreshOrders);
    };
    // loadOrders intentionally reads refs and stable React setters only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setStatus = async (order, status) => {
    if (updatingOrderIds.current.has(order.saleId)) return;
    updatingOrderIds.current.add(order.saleId);
    setUpdatingOrders(new Set(updatingOrderIds.current));
    try {
      const current = await db.get(order.saleId);
      if (
        current.kds === "READY" ||
        current.kds === "COMPLETED" ||
        current.kds === status
      ) {
        return;
      }
      const updated = { ...current, kds: status };
      await db.put(updated);
      setOrders((currentOrders) => currentOrders
        .map((entry) => entry._id === order._id ? { ...entry, status } : entry)
        .filter((entry) => entry.status !== "READY" && entry.status !== "COMPLETED"));
      setMessage(status === "READY" ? `Order ${order.orderNo} marked ready` : `Order ${order.orderNo} is being prepared`);
      window.setTimeout(() => setMessage(""), 4000);
    } catch (statusError) {
      console.error("Failed to update kitchen order", statusError);
      setError(statusError.message || "Could not update order status.");
    } finally {
      updatingOrderIds.current.delete(order.saleId);
      setUpdatingOrders(new Set(updatingOrderIds.current));
    }
  };

  const sourceOptions = [...new Set(orders.flatMap((order) =>
    (order.items || []).map((item) => item.source || "others")
  ))].sort();
  const filteredOrders = orders.filter((order) =>
    filter === "all" || (order.items || []).some((item) => (item.source || "others") === filter)
  );
  const overdueCount = orders.filter((order) => elapsedMins(order.createdAt) > 15).length;

  return (
    <div className="min-h-screen bg-[#1A1A1A] text-white flex flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-700 px-5 py-4">
        <div>
          <h1 className="text-2xl font-black">Kitchen Display</h1>
          <p className="text-sm text-gray-400">{now.toLocaleTimeString("en-KE")} · {now.toLocaleDateString("en-KE")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-xl bg-gray-800 px-3 py-2 font-bold">{filteredOrders.length} active</span>
          {overdueCount > 0 && <span className="rounded-xl bg-red-700 px-3 py-2 text-sm font-bold">{overdueCount} overdue</span>}
          <select
            aria-label="Filter orders by source"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className="rounded-lg bg-gray-800 px-3 py-2 text-white"
          >
            <option value="all">All sources</option>
            {sourceOptions.map((source) => <option key={source} value={source}>{source}</option>)}
          </select>
          <button type="button" onClick={() => { soundOnRef.current = !soundOn; setSoundOn(!soundOn); }} className="rounded-lg bg-gray-800 px-3 py-2">
            Sound {soundOn ? "on" : "off"}
          </button>
          <button type="button" onClick={loadOrders} className="rounded-lg bg-emerald-700 px-4 py-2 font-bold">Refresh</button>
        </div>
      </header>

      {message && <div role="status" className="mx-5 mt-3 rounded-xl bg-emerald-700 px-4 py-3 text-center font-bold">{message}</div>}
      {error && <div role="alert" className="mx-5 mt-3 rounded-xl bg-red-800 px-4 py-3">{error}</div>}

      <main className="flex-1 overflow-y-auto p-4 sm:p-5">
        {filteredOrders.length === 0 ? (
          <div className="py-16 text-center">
            <div className="text-5xl">🍳</div>
            <h2 className="mt-3 text-2xl font-black">No active orders</h2>
            <p className="mt-2 text-gray-400">New POS orders will appear here.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 content-start gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {filteredOrders.map((order) => {
              const overdue = elapsedMins(order.createdAt) > 15;
              const preparing = order.status === "PREPARING";
              const items = (order.items || []).filter((item) => filter === "all" || (item.source || "others") === filter);
              return (
                <article key={order._id} className={`flex flex-col rounded-2xl border p-4 ${overdue ? "border-red-600 bg-red-950/60" : preparing ? "border-yellow-400 bg-[#2A2A2A]" : "border-gray-700 bg-[#2A2A2A]"}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-2xl font-black">Order #{order.orderNo || order._id.slice(-6)}</h2>
                      <p className="text-lg font-bold">Table {order.tableName || "-"}</p>
                    </div>
                    <div className="text-right">
                      <p className={`font-bold ${overdue ? "text-red-300" : "text-gray-300"}`}>{elapsedText(order.createdAt)}</p>
                      {overdue && <span className="text-xs font-black text-red-300">OVERDUE</span>}
                    </div>
                  </div>
                  <p className="mt-1 text-sm text-gray-400">Waiter: {order.waiterName || "Staff"}</p>
                  <div className="mt-4 flex-1 space-y-2">
                    {items.map((item, index) => (
                      <div key={`${item.saleId || item.name}-${index}`} className="flex items-center justify-between gap-3 rounded-xl bg-black/30 px-3 py-3">
                        <div className="min-w-0">
                          <p className="break-words text-lg font-bold leading-tight">{item.name}</p>
                          <p className="text-xs capitalize text-gray-400">{item.source || "others"}</p>
                        </div>
                        <span className="min-w-14 rounded-lg bg-white px-3 py-1 text-center text-xl font-black text-black">×{item.qty}</span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-4 space-y-2">
                    {order.status === "PENDING" && <button type="button" disabled={updatingOrders.has(order.saleId)} onClick={() => setStatus(order, "PREPARING")} className="w-full rounded-xl bg-yellow-400 py-3 text-lg font-black text-black disabled:opacity-60">Start preparing</button>}
                    <button type="button" disabled={updatingOrders.has(order.saleId)} onClick={() => setStatus(order, "READY")} className="w-full rounded-xl bg-emerald-700 py-3 text-xl font-black disabled:opacity-60">Mark ready</button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>
      <footer className="flex justify-between border-t border-gray-700 px-5 py-3 text-sm text-gray-400">
        <span>Refreshes every 5 seconds</span>
        <span>Orders are shared with POS</span>
      </footer>
      <audio ref={audioRef} src="data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACBhYqFbF1fdJivrJBhNjVgodDbq2EcBj+a2/LDciUFLIHO8tiJNwgZaLvt559NEAxQp+PwtmMcBjiR1/LMeSwFJHfH8N2QQAoUXrTp66hVFApGn+DyvmwhBSuBzvLZiTYIG2m98OScTgwOUarm7blmGgU7k9n1unEiBC13yO/eizEIHWq+8+OWT" />
    </div>
  );
}
