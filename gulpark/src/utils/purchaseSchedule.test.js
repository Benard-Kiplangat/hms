import assert from "node:assert/strict";
import test from "node:test";
import {
  getDuesStatus,
  getDuesStatusLabel,
  getPurchasePayOnDate,
  getPurchaseProcessedOnDate,
  matchesDuesScopeFilters,
  matchesDuesStatusFilter,
  normalizeDateKey,
  schedulePurchasePaymentRecord,
} from "./purchaseSchedule.js";

test("schedulePurchasePaymentRecord sets Pay on and Processed on dates", () => {
  const purchase = { _id: "purchase:1", item: "Sugar", totalCost: 5000 };
  const scheduled = schedulePurchasePaymentRecord(purchase, "2026-12-15", "2026-12-10");

  assert.equal(scheduled.scheduledPaymentDate, "2026-12-15");
  assert.equal(scheduled.processedOn, "2026-12-10");
  assert.equal(getPurchasePayOnDate(scheduled), "2026-12-15");
  assert.equal(getPurchaseProcessedOnDate(scheduled), "2026-12-10");
});

test("overdue purchase remains included in outstanding filter unless rescheduled or paid", () => {
  const purchase = schedulePurchasePaymentRecord(
    { _id: "purchase:2", item: "Milk", totalCost: 3000 },
    "2026-12-08",
    "2026-12-05"
  );

  // On 2026-12-08 (Pay on day itself), it is due today, not overdue
  assert.equal(getDuesStatus(purchase, 3000, "2026-12-08"), "scheduled");
  assert.equal(getDuesStatusLabel("scheduled", "2026-12-08", "2026-12-08"), "Due today");

  // Once 2026-12-08 passes without payment, status becomes overdue on 2026-12-09
  const overdueStatus = getDuesStatus(purchase, 3000, "2026-12-09");
  assert.equal(overdueStatus, "overdue");
  assert.equal(getDuesStatusLabel(overdueStatus, "2026-12-08", "2026-12-09"), "Overdue");

  // Still counts as outstanding ("unpaid" filter) and matches "overdue" filter
  assert.equal(matchesDuesStatusFilter(purchase, "unpaid", 3000, "2026-12-09"), true);
  assert.equal(matchesDuesStatusFilter(purchase, "overdue", 3000, "2026-12-09"), true);
  assert.equal(matchesDuesStatusFilter(purchase, "scheduled", 3000, "2026-12-09"), false);

  // Rescheduling to a later date moves it back to scheduled
  const rescheduled = schedulePurchasePaymentRecord(purchase, "2026-12-12", "2026-12-10");
  assert.equal(getDuesStatus(rescheduled, 3000, "2026-12-10"), "scheduled");
  assert.equal(getPurchaseProcessedOnDate(rescheduled), "2026-12-10");
  assert.equal(matchesDuesStatusFilter(rescheduled, "overdue", 3000, "2026-12-10"), false);
  assert.equal(matchesDuesStatusFilter(rescheduled, "unpaid", 3000, "2026-12-10"), true);

  // Paying in full marks it paid even if Pay on was in the past
  assert.equal(getDuesStatus(purchase, 0, "2026-12-09"), "paid");
  assert.equal(matchesDuesStatusFilter(purchase, "unpaid", 0, "2026-12-09"), false);
  assert.equal(matchesDuesStatusFilter(purchase, "paid", 0, "2026-12-09"), true);
});

test("matchesDuesScopeFilters filters against processedOn and payOn dates", () => {
  const scheduled = schedulePurchasePaymentRecord(
    { _id: "purchase:3", item: "Cooking Oil", supplierName: "Bidco", supplierId: "sup:1" },
    "2026-12-18",
    "2026-12-10"
  );

  assert.equal(
    matchesDuesScopeFilters(
      scheduled,
      { processedOnFilter: "2026-12-10", payOnFilter: "2026-12-18" },
      1200,
      "2026-12-10"
    ),
    true
  );
  assert.equal(
    matchesDuesScopeFilters(
      scheduled,
      { processedOnFilter: "2026-12-09" },
      1200,
      "2026-12-10"
    ),
    false
  );
  assert.equal(
    matchesDuesScopeFilters(
      scheduled,
      { payOnFilter: "2026-12-19" },
      1200,
      "2026-12-10"
    ),
    false
  );
  assert.equal(
    matchesDuesScopeFilters(
      scheduled,
      { query: "2026-12-18" },
      1200,
      "2026-12-10"
    ),
    true
  );
});

test("normalizeDateKey rejects invalid calendar dates and handles ISO strings", () => {
  assert.equal(normalizeDateKey("2026-12-10T12:00:00.000Z"), "2026-12-10");
  assert.equal(normalizeDateKey("2026-02-30"), "");
  assert.equal(normalizeDateKey(""), "");
});
