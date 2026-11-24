import { useState, useMemo, useDeferredValue } from "react";
import { useAuth } from "../context/AuthContext";
import { formatWhole } from "../utils/format";
import { getKenyanDateKey, getKenyanDayRange } from "../utils/kenyaTime";

function buildUserHistory(allSales, username) {
  const relevant = allSales.filter(s => (s.username || "Unknown user") === username);
  const byDate = {};
 
  relevant.forEach(sale => {
    const dateKey = getKenyanDateKey(new Date(sale.timestamp));
    if (!byDate[dateKey]) byDate[dateKey] = [];
    byDate[dateKey].push(sale);
  });

  return Object.entries(byDate)
    .map(([date, sales]) => {
      const totalQty = sales.reduce((s, x) => s + (x.quantity || 0), 0);
      const totalRevenue = sales.reduce((s, x) => s + (x.total || 0), 0);
      const latestTs = Math.max(...sales.map(s => new Date(s.timestamp).getTime()));
      return { date, sales: sales.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)), totalQty, totalRevenue, latestTs };
    })
    .sort((a, b) => b.latestTs - a.latestTs);
}

function UserHistoryPanel({ username, allSales, onClose }) {
  const history = useMemo(() => buildUserHistory(allSales, username), [allSales, username]);
  const grandQty = history.reduce((s, d) => s + (d.totalQty || 0), 0);
  const grandRevenue = history.reduce((s, d) => s + (d.totalRevenue || 0), 0);

  return (
    <div className="fixed inset-0 bg-black bg-opacity-40 flex items-start justify-center z-50 pt-10 px-4">
      <div className="bg-white rounded-lg w-full max-w-lg max-h-[85vh] flex flex-col shadow-xl">
        <div className="flex justify-between items-center p-4 border-b">
          <div>
            <h2 className="text-lg font-bold">{username}</h2>
            <p className="text-sm text-gray-500">
              All-time: {grandQty} units · KES {formatWhole(grandRevenue)} revenue
            </p>
          </div>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-800 text-xl font-bold px-2">×</button>
        </div>

        <div className="overflow-y-auto flex-1 p-4 space-y-4">
          {history.length === 0 && (
            <p className="text-gray-500 text-sm">No sales recorded for this user.</p>
          )}
          {history.map(({ date, sales, totalQty, totalRevenue }) => (
            <div key={date}>
              <div className="flex justify-between items-center mb-1">
                <span className="font-semibold text-gray-700">{date}</span>
                <span className="text-xs text-gray-500 bg-gray-100 rounded px-2 py-0.5">
                  {totalQty} units · KES {formatWhole(totalRevenue)}
                </span>
              </div>
              <div className="space-y-1 pl-2 border-l-2 border-gray-200">
                {sales.map((sale, idx) => {
                  const time = new Date(sale.timestamp).toLocaleString('en-KE', { timeZone: "Africa/Nairobi", hour: '2-digit', minute: '2-digit', hour12: false });
                  const tags = [];
                  const paid = (Array.isArray(sale.paymentHistory) ? sale.paymentHistory : [])
                    .reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
                  const amountOwed = sale.isCreditSale
                    ? Math.max(0, Number(sale.total || 0) - paid)
                    : 0;

                  return (
                    <div key={idx} className="flex justify-between items-start py-1 text-sm">
                      <div>
                        <span className="text-gray-400 text-xs mr-2">{time}</span>
                        <span className="font-medium">{sale.name} · {sale.quantity} × KES {formatWhole(sale.sellingPrice)}</span>
                        {tags.map((t, ti) => (
                          <span key={ti} className={`ml-1 text-xs px-1.5 py-0.5 rounded font-medium ${t.color}`}>{t.label}</span>
                        ))}
                        {sale.isCreditSale && sale.customerName && (
                          <span className="ml-1 text-xs text-yellow-700">({sale.customerName})</span>
                        )}
                        {sale.isCreditSale && !sale.isCreditPaid && (
                          <span className="ml-1 text-xs text-red-500">UNPAID - Ksh. {formatWhole(amountOwed)}</span>
                        )}
                        {sale.isCreditSale && sale.isCreditPaid && (
                          <span className="ml-1 text-xs text-green-600">paid</span>
                        )}
                      </div>
                      <span className="text-gray-700 font-semibold ml-2 flex-shrink-0">KES {formatWhole(sale.total)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function UserSummary({ allSales = [] }) {
  const [selectedUser, setSelectedUser] = useState(null);
  const [userSearch, setUserSearch] = useState("");
  const deferredUserSearch = useDeferredValue(userSearch);
  const [userRange, setUserRange] = useState("day");

  const summaries = useMemo(() => {
    let cutoff = 0;
    if (userRange === "day") {
      cutoff = Date.parse(getKenyanDayRange(getKenyanDateKey()).start);
    } else if (userRange === "week") {
      cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    } else if (userRange === "month") {
      cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    } else cutoff = 0; 

    const q = deferredUserSearch.trim().toLowerCase();
    const map = {};

    allSales.forEach(s => {
      if (new Date(s.timestamp).getTime() < cutoff) return;
      const username = s.username || "Unknown user";
      if (q && !username.toLowerCase().includes(q)) return;
      if (!map[username]) map[username] = { quantity: 0, revenue: 0 };
      map[username].quantity += s.quantity || 0;
      map[username].revenue += s.total || 0;
    });

    return Object.entries(map).sort((a, b) => b[1].revenue - a[1].revenue);
  }, [allSales, userRange, deferredUserSearch]);

  const visibleSummaries = useMemo(() => summaries.slice(0, 80), [summaries]);

  const rangeLabel = userRange === "day" ? "Today" : userRange === "week" ? "past 7 days" : userRange === "month" ? "past 30 days" : "all time";

  return (
    <div className="bg-slate-50 p-4 rounded-xl">
      <p className="text-xs text-gray-400 mb-2">Click a user to see their full sales history.</p>

      <div className="flex gap-2 mb-2">
        <input
          type="text"
          placeholder="Search username..."
          className="flex-1 p-2 border rounded text-sm"
          value={userSearch}
          onChange={e => setUserSearch(e.target.value)}
        />
        <select
          value={userRange}
          onChange={e => setUserRange(e.target.value)}
          className="border rounded p-2 text-sm bg-white"
        >
          <option value="day">Today</option>
          <option value="week">Past 7 days</option>
          <option value="month">Past 30 days</option>
          <option value="all">All time</option>
        </select>
      </div>
      <p className="text-xs text-gray-400 mb-3">
        Showing {summaries.length} product{summaries.length !== 1 ? "s" : ""} · {rangeLabel}
      </p>

      <div className="space-y-3">
        {visibleSummaries.length === 0 && (
          <div className="text-sm text-gray-600">No sales found for this period.</div>
        )}
        {visibleSummaries.map(([username, s]) => (
          <button
            key={username}
            onClick={() => setSelectedUser(username)}
            className="w-full text-left border p-3 rounded bg-gray-50 hover:bg-blue-50 hover:border-blue-300 transition-colors"
          >
            <div className="flex justify-between items-center">
              <strong className="text-blue-700">{username}</strong>
              <span className="text-xs text-gray-400">View history →</span>
            </div>
            <div className="text-sm text-gray-600 mt-1 flex gap-4">
              <span>Sold: {s.quantity}</span>
              <span>Revenue: KES {formatWhole(s.revenue)}</span>
            </div>
          </button>
        ))}
      </div>

      {selectedUser && (
        <UserHistoryPanel
          username={selectedUser}
          allSales={allSales}
          onClose={() => setSelectedUser(null)}
        />
      )}
    </div>
  );
}
