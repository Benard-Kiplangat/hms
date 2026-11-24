import React, { useMemo, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { formatWhole } from "../utils/format";
import { getKenyanDateKey } from "../utils/kenyaTime";

function computeCreditSalesValue(salesForPeriod){
  let creditSalesValue = salesForPeriod.filter(sale => sale.isCreditSale).reduce((sum, sale) => sum + sale.total, 0);
  return creditSalesValue;
}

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
    const first = items[0];
    const bulkTotal = items.reduce((sum, item) => sum + Number(item.total || 0), 0);
    const paymentHistory = Array.isArray(first.paymentHistory) ? first.paymentHistory : [];
    const historyPaid = paymentHistory.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    due += Math.max(0, bulkTotal - historyPaid);
  });

  normalSales.forEach(sale => {
    const total = Number(sale.total || 0);
    const paymentHistory = Array.isArray(sale.paymentHistory) ? sale.paymentHistory : [];
    const historyPaid = paymentHistory.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    due += Math.max(0, total - historyPaid);
  });

  return due;
}

export default function MonthlySummary({ allSales = [], selectedDate }) {
  const { canViewProfit } = useAuth();
  const refDate = new Date(`${selectedDate || getKenyanDateKey()}T00:00:00.000Z`);
  
  const { rows, totals } = useMemo(() => {
    const start = new Date(Date.UTC(refDate.getUTCFullYear(), refDate.getUTCMonth() - 11, 1));
    const months = Array.from({ length: 12 }, (_, index) =>
      new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index, 1))
    );

    const salesByMonth = {};
    allSales.forEach(sale => {
      const key = getKenyanDateKey(new Date(sale.timestamp)).slice(0, 7);
      if (!salesByMonth[key]) salesByMonth[key] = [];
      salesByMonth[key].push(sale);
    });

    const rows = months.map(date => {
      const key = getKenyanDateKey(date).slice(0, 7);
      const salesForMonth = salesByMonth[key] || [];
      const totalRevenue = salesForMonth.reduce((sum, sale) => sum + (sale.total || 0), 0);
      const totalProfit = salesForMonth.reduce((sum, sale) => sum + (sale.profit || 0), 0);
      const creditDue = computeCreditDue(salesForMonth);
      const creditValue = salesForMonth.filter(sale => sale.isCreditSale).reduce((sum, sale) => sum + (sale.total || 0), 0);

      return {
        sortKey: date.getTime(),
        label: date.toLocaleString(undefined, { month: "short", year: "numeric", timeZone: "UTC" }),
        totalRevenue,
        totalProfit,
        creditDue,
        creditValue,
      };
    });

    const totals = rows.reduce((acc, row) => ({
      totalRevenue: acc.totalRevenue + row.totalRevenue,
      totalProfit: acc.totalProfit + row.totalProfit,
      totalCreditDue: acc.totalCreditDue + row.creditDue,
      totalCreditValue: acc.totalCreditValue + row.creditValue,
    }), { totalRevenue: 0, totalProfit: 0, totalCreditDue: 0, totalCreditValue: 0 });

    return { rows, totals };
  }, [allSales, refDate]);

  return (
    <div className="bg-white px-4 pb-4 rounded-lg w-full max-w-lg flex flex-col shadow-xl">
      <section>
        <div className="w-full overflow-x-auto">
        </div>
          <div className="mt-5 space-y-2">
            {[...rows].sort((a, b) => b.sortKey - a.sortKey).map((r, i) => (
              <div key={i} className="flex flex-wrap justify-between gap-x-4 gap-y-1 rounded-xl border border-slate-100 bg-slate-50 p-3">
                <div className="font-medium text-slate-800">{r.label}</div>
                <div className="text-sm text-slate-600">
                  Pending sales: KES {formatWhole(r.creditDue)} | Revenue: KES {formatWhole(r.totalRevenue)}
                </div>
              </div>
            ))}
            <div className="mt-3 rounded-xl border border-blue-100 bg-blue-50/60 p-4">
              <div className="mb-1 font-semibold text-slate-900">12-Month Totals</div>
              <div className="text-sm text-slate-700">Total Pending Sales: KES {formatWhole(totals.totalCreditDue)}</div>
              <div className="text-sm text-slate-700">Total Revenue: KES {formatWhole(totals.totalRevenue)}</div>
            </div>
          </div>
      </section>
    </div>
  );
}
