import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

const money = (n) => `${n}/-`;

function elapsedMins(iso) {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
}
function elapsedText(iso) {
  const m = elapsedMins(iso);
  if (m < 1) return "Just now";
  if (m === 1) return "1 min ago";
  return `${m} mins ago`;
}

export default function User() {
  const navigate = useNavigate();
  const [orders, setOrders] = useState([]);
  const [filter, setFilter] = useState("ALL");
  const [soundOn, setSoundOn] = useState(true);
  const [lastCount, setLastCount] = useState(0);
  const [now, setNow] = useState(new Date());
  const [msg, setMsg] = useState("");
  const audioRef = useRef(null);


  async function load() {
    try {
      const result = await db.allDocs({
        include_docs: true,
        startkey: "sale",
        endkey: "sale\uffff",
      });
      const data = (result.rows || []).map((row) => row.doc).filter(Boolean);
      if (Array.isArray(data) && data.length >= 0) {
        const mapped = data.map((o) => ({
          id: o.id,
          tableNo: o.customerName,
          customerName: o.customerName,
          waiterName: o.username || "Waiter",
          status: o.status,
          createdAt: o.createdAt,
          items: (o.items || []).map((it) => ({ name: it.name || it.itemId, qty: Number(it.qty), departmentId: it.departmentId })),
        }));
        // Beep if new order arrived
        if (mapped.length > lastCount && lastCount !== 0 && soundOn) {
          try { audioRef.current?.play().catch(() => {}); } catch {}
          setMsg(`🔔 New Order #${mapped[mapped.length - 1]?.orderNo} - Check KDS!`);
          setTimeout(() => setMsg(""), 4000);
        }
        setLastCount(mapped.length);
        // Only set if not empty, else keep demo in offline mode? If API returns empty, show empty (no orders) - correct
        setOrders(mapped);
        return;
      }
    } catch {
      if (orders.length === 0) setOrders(DEMO);
    }
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    const clock = setInterval(() => setNow(new Date()), 10000);
    return () => { clearInterval(t); clearInterval(clock); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function setStatus(order, status) {
    try {
      await api(`/orders/${order.id}/status`, { method: "POST", body: { status } });
      if (status === "READY") {
        setOrders((prev) => prev.filter((o) => o.id !== order.id));
        setMsg(`✅ Order #${order.orderNo} Ready - Waiter notified!`);
      } else {
        setOrders((prev) => prev.map((o) => (o.id === order.id ? { ...o, status } : o)));
      }
    } catch {
      // Demo fallback
      if (status === "READY") setOrders((prev) => prev.filter((o) => o.id !== order.id));
      else setOrders((prev) => prev.map((o) => (o.id === order.id ? { ...o, status } : o)));
    }
    setTimeout(() => setMsg(""), 6000);
  }

  const filtered = orders.filter((o) => {
    if (filter === "ALL") return true;
    if (filter === "KITCHEN") return o.items.some((i) => ["restaurant", "kitchen", "butchery"].includes(i.departmentId));
    if (filter === "SHOP") return o.items.some((i) => ["shop", "grocery", "freezer"].includes(i.departmentId));
    return true;
  });

  const overdueCount = orders.filter((o) => elapsedMins(o.createdAt) > 15).length;

  return (
    <div className="min-h-screen bg-[#1A1A1A] text-white flex flex-col">
      {/* Header */}
      <div className="flex justify-between items-center px-5 py-4 border-b border-gray-700 flex-wrap gap-2">
        <div>
          <div className="text-3xl font-black">KDS - KITCHEN</div>
          <div className="text-gray-400">{now.toLocaleTimeString("en-KE")} • {new Date().toLocaleDateString("en-KE")}</div>
        </div>
        <div className="flex items-center gap-3">
          <div className="bg-gray-800 px-4 py-2 rounded-xl font-bold">{filtered.length} Active Orders</div>
          {overdueCount > 0 && <div className="bg-red-600 px-4 py-2 rounded-xl font-black animate-pulse">🔴 {overdueCount} OVERDUE &gt;15m</div>}
          <div className="flex gap-1">
            {(["ALL", "KITCHEN", "SHOP"]).map((f) => (
              <button key={f} onClick={() => setFilter(f)} className={filter === f ? "px-3 py-2 bg-white text-black rounded-lg font-bold" : "px-3 py-2 bg-gray-800 rounded-lg"}>{f}</button>
            ))}
          </div>
          <button onClick={() => setSoundOn(!soundOn)} className="bg-gray-800 px-3 py-2 rounded-lg">{soundOn ? "🔔 Sound ON" : "🔕 Sound OFF"}</button>
          <button onClick={load} className="bg-[#0E7A3E] px-4 py-2 rounded-lg font-bold">Refresh</button>
        </div>
      </div>

      {msg && <div className="mx-5 mt-3 bg-green-600 px-4 py-3 rounded-xl font-bold text-center">{msg}</div>}

      {/* Orders Grid */}
      <div className="flex-1 p-5 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4 content-start overflow-y-auto">
        {filtered.length === 0 && (
          <div className="col-span-full text-center py-16">
            <div className="text-6xl mb-4">🍳</div>
            <div className="text-3xl font-black">No Active Orders</div>
            <div className="text-gray-400 mt-2">Waiting for Waiter to place order...<br />New orders will appear here automatically + Beep</div>
          </div>
        )}

        {filtered.map((o) => {
          const mins = elapsedMins(o.createdAt);
          const overdue = mins > 15;
          const isPreparing = o.status === "PREPARING";
          return (
            <div key={o.id} className={`rounded-2xl p-5 flex flex-col ${overdue ? "bg-red-900/40 border-4 border-red-600 animate-pulse" : isPreparing ? "bg-[#2A2A2A] border-4 border-yellow-400" : "bg-[#2A2A2A] border-2 border-gray-700"}`}>
              <div className="flex justify-between items-start">
                <div>
                  <div className="text-3xl font-black">Order #{o.orderNo}</div>
                  <div className="text-xl font-bold">Table {o.tableNo || "-"}</div>
                </div>
                <div className="text-right">
                  <div className={`font-black text-lg ${overdue ? "text-red-400" : "text-gray-300"}`}>{elapsedText(o.createdAt)}</div>
                  {overdue && <div className="bg-red-600 text-xs font-black px-2 py-1 rounded-full">OVERDUE</div>}
                </div>
              </div>

              <div className="text-sm text-gray-400 mt-1">Waiter: {o.waiterName} • {o.customerName || "Walk-in"}</div>

              <div className="flex-1 mt-4 space-y-2">
                {o.items.map((it, i) => (
                  <div key={i} className="flex justify-between items-center bg-black/30 rounded-xl px-3 py-3">
                    <span className="text-xl font-bold leading-tight">{it.name}</span>
                    <span className="text-2xl font-black bg-white text-black px-3 py-1 rounded-lg min-w-[60px] text-center">x{it.qty}</span>
                  </div>
                ))}
              </div>

              <div className="mt-4 space-y-2">
                {o.status === "PENDING" && (
                  <button onClick={() => setStatus(o, "PREPARING")} className="w-full py-4 bg-yellow-500 text-black font-black text-xl rounded-xl">▶ START PREPARING</button>
                )}
                <button onClick={() => setStatus(o, "READY")} className="w-full py-5 bg-[#0E7A3E] text-white font-black text-2xl rounded-xl shadow-lg">
                  ✅ READY - Notify Waiter
                </button>
                <div className="text-center text-xs text-gray-500">Tap READY when food is plated. Waiter will pick up.</div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer */}
      <div className="px-5 py-3 border-t border-gray-700 flex justify-between text-sm text-gray-400">
        <span>Auto-refresh 2s • Tap READY to clear</span>
        <span>Production: <button onClick={() => navigate("/production")} className="underline text-white font-bold">Go to Production →</button></span>
      </div>

      {/* Hidden beep audio - uses Web Audio beep via data URI, no file needed */}
      <audio ref={audioRef} src="data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACBhYqFbF1fdJivrJBhNjVgodDbq2EcBj+a2/LDciUFLIHO8tiJNwgZaLvt559NEAxQp+PwtmMcBjiR1/LMeSwFJHfH8N2QQAoUXrTp66hVFApGn+DyvmwhBSuBzvLZiTYIG2m98OScTgwOUarm7blmGgU7k9n1unEiBC13yO/eizEIHWq+8+OWT" />
    </div>
  );
}
