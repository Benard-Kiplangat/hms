import React, { useMemo } from "react";
import { formatWhole } from "../utils/format";
import { getKenyanDateKey } from "../utils/kenyaTime";
import {
  getBulkPaymentHistory,
  getPaymentHistoryTotal,
} from "../utils/paymentHistory";

function computeCreditDue(salesForPeriod) {
  let due = 0;
  const bulkGroups = {};
  const normalSales = [];

  salesForPeriod.forEach(sale => {
    if (sale.isCreditSale && sale.isBulkSale && sale.bulkSaleId) {
      if (!bulkGroups[sale.bulkSaleId]) bulkGroups[sale.bulkSaleId] = [];
      bulkGroups[sale.bulkSaleId].push(sale);
    } else if (sale.isCreditSale) {
      normalSales.push(sale);
    }
  });

  Object.values(bulkGroups).forEach(items => {
    const bulkTotal = items.reduce((s, i) => s + Number(i.total || 0), 0);
    const historyPaid = getPaymentHistoryTotal(getBulkPaymentHistory(items));
    due += Math.max(0, bulkTotal - historyPaid);
  });

  normalSales.forEach(sale => {
    const total = Number(sale.total || 0);
    const paymentHistory = Array.isArray(sale.paymentHistory) ? sale.paymentHistory : [];
    const historyPaid = paymentHistory.reduce((s, p) => s + Number(p.amount || 0), 0);
    due += Math.max(0, total - historyPaid);
  });

  return due;
}

export default function WeeklySummary({ allSales = [], startDate, endDate }) {
  const days = useMemo(() => {
    if (!startDate || !endDate || startDate > endDate) return [];
    const current = new Date(`${startDate}T00:00:00.000Z`);
    const end = new Date(`${endDate}T00:00:00.000Z`);
    const dates = [];
    while (current <= end) {
      dates.push(new Date(current));
      current.setUTCDate(current.getUTCDate() + 1);
    }
    return dates.reverse();
  }, [startDate, endDate]);

  const { rows, totals } = useMemo(() => {
    const salesByDate = {};
    allSales.forEach(sale => {
      const key = getKenyanDateKey(new Date(sale.timestamp));
      if (!salesByDate[key]) salesByDate[key] = [];
      salesByDate[key].push(sale);
    });

    const rows = days.map(d => {
      const key = getKenyanDateKey(d);
      const salesForDay = salesByDate[key] || [];
      const totalSales = salesForDay.reduce((sum, s) => sum + Number(s.quantity || 0), 0);
      const totalRevenue = salesForDay.reduce((sum, s) => sum + Number(s.total || 0), 0);
      const totalProfit = salesForDay.reduce((sum, s) => sum + Number(s.profit || 0), 0);
      const creditDue = computeCreditDue(salesForDay);
      const creditValue = salesForDay.filter(sale => sale.isCreditSale).reduce((sum, sale) => sum + (sale.total || 0), 0);
      const dayName = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: "UTC" });

      return {
        date: key,
        sortKey: d.getTime(),
        dayName,
        label: dayName,
        totalSales,
        totalRevenue,
        totalProfit,
        creditDue,
        creditValue,
      };
    });

    const totals = rows.reduce((acc, r) => ({
      totalSales: acc.totalSales + r.totalSales,
      totalRevenue: acc.totalRevenue + r.totalRevenue,
      totalProfit: acc.totalProfit + r.totalProfit,
      totalCreditDue: acc.totalCreditDue + (r.creditDue || 0),
      totalCreditValue: acc.totalCreditValue + (r.creditValue || 0),
    }), { totalSales: 0, totalRevenue: 0, totalProfit: 0, totalCreditDue: 0, totalCreditValue: 0 });

    return { rows, totals };
  }, [allSales, days]);

  return (
    <div className="bg-white px-4 pb-4 rounded-lg w-full max-w-2xl flex flex-col shadow-xl">
      <section>
          <div className="mt-5 space-y-2">
            {rows.map((r, i) => (
              <div key={i} className={`border p-3 rounded-xl flex justify-between ${r.totalSales === 0 ? 'bg-gray-50 text-gray-400' : 'bg-white'}`}>
                <div className="font-medium w-24">{r.dayName} <span className="text-xs font-normal">{r.date}</span></div>
                <div className="text-sm text-right">
                  {r.totalSales === 0
                    ? <span className="italic">No sales</span>
                    : <>
                      Pending Sales: KES {formatWhole(r.creditDue)} | Revenue: KES {formatWhole(r.totalRevenue)}
                    </>
                  }
                </div>
              </div>
            ))}
            <div className="mt-3 rounded-xl border border-blue-100 bg-blue-50/60 p-4">
              <div className="mb-1 font-semibold text-slate-900">Range Totals</div>
              <div className="text-sm text-slate-700">Total Pending Sales: KES {formatWhole(totals.totalCreditDue)}</div>
              <div className="text-sm text-slate-700">Total Revenue: KES {formatWhole(totals.totalRevenue)}</div>
            </div>
          </div>
      </section>
    </div>
  );
}
