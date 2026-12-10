import { jsPDF } from "jspdf";

const MIN_RECEIPT_HEIGHT_MM = 74;

// =====================================================
// Shared receipt layout for 80mm thermal paper with a 72mm printable width.
// =====================================================
function buildReceiptLayout(receipt, doc, render = false) {
  const {
    shopName,
    shopAddress,
    receiptType,
    shopTel,
    receiptNumber,
    items = [],
  } = receipt;

  const isCaptainOrder = receiptType === "Captain Order";
  const isGulparkBusiness = String(shopName || "")
    .toLowerCase()
    .includes("gulpark");

  // Keep receipt content within the printer's 72mm printable width.
  const PAGE_WIDTH = 72;
  const LEFT = 3;
  const RIGHT = 68;
  const CENTER = PAGE_WIDTH / 2; // 40

  let y = 8;

  // ---------------- HELPERS ----------------

  const safe = (value, fallback = "-") => {
    if (value === null || value === undefined || value === "") {
      return fallback;
    }
    return String(value);
  };

  const money = (value) => {
    const number = Number(value || 0);
    return `${number.toLocaleString("en-KE", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };

  const getQty = (sale) =>
    Number(sale?.quantity ?? sale?.qty ?? 0) || 0;

  const getAmount = (sale) => {
    const qty = getQty(sale);
    const price = Number(
      sale?.sellingPrice ??
      sale?.unitPrice ??
      sale?.unit_price ??
      0
    );
    const amount = sale?.total_amount ?? sale?.total;
    if (amount !== null && amount !== undefined && amount !== "") {
      const parsed = Number(amount);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    return qty * (Number.isFinite(price) ? price : 0);
  };

  const getUnitPrice = (sale) => {
    const direct =
      sale?.unitPrice ??
      sale?.unit_price ??
      sale?.sellingPrice;
    if (direct !== null && direct !== undefined && direct !== "") {
      const price = Number(direct);
      if (Number.isFinite(price)) return price;
    }
    const qty = getQty(sale);
    return qty > 0 ? getAmount(sale) / qty : 0;
  };

  const lineHeight = (fontSize) =>
    fontSize * 1.2 * 0.352778;

  const drawText = (text, x, y, options) => {
    if (render) doc.text(text, x, y, options);
  };

  const drawLine = () => {
    if (render) {
      doc.setLineWidth(0.25);
      doc.line(LEFT, y, RIGHT, y);
    }
    y += 2;
  };

  // ---------------- HEADER ----------------

  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);

  const nameLines = doc.splitTextToSize(
    safe(isCaptainOrder ? `${receipt.printerName} ORDER` : shopName, shopName),
    68 // 80 - 6 margin, NOT 128
  );

  drawText(nameLines, CENTER, y, { align: "center" });
  y += nameLines.length * 3 + 1;

  if (!isCaptainOrder && shopAddress) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    const addressLines = doc.splitTextToSize(
      safe(shopAddress),
      68
    );
    drawText(addressLines, CENTER, y, { align: "center" });
    y += addressLines.length * 3 + 1;
  }

  if (!isCaptainOrder && shopTel) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    drawText(`Tel: ${safe(shopTel)}`, CENTER, y, {
      align: "center",
    });
    y += 2;
  }

  drawLine();

  y += 3;

  // ---------------- DATE AND TIME ----------------

  const d = new Date(receipt.timestamp || Date.now());
  const validDate = !Number.isNaN(d.getTime());
  const date = validDate ? d.toLocaleDateString("en-KE") : "-";
  const time = validDate
    ? d.toLocaleTimeString("en-KE", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    })
    : "-";

  // ---------------- RECEIPT INFORMATION ----------------

  const drawLabelValue = (label, value, x, width) => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    const labelText = `${label}: `;
    const labelWidth = doc.getTextWidth(labelText);
    doc.setFont("helvetica", "normal");
    const valueLines = doc.splitTextToSize(
      safe(value),
      Math.max(10, width - labelWidth)
    );
    drawText(labelText, x, y);
    drawText(valueLines, x + labelWidth, y);
    return Math.max(1, valueLines.length) * 3.5;
  };

  const drawTwoColumnRow = (
    leftLabel,
    leftValue,
    rightLabel,
    rightValue
  ) => {
    const rowY = y;
    const leftHeight = drawLabelValue(
      leftLabel,
      leftValue,
      LEFT,
      40 // left column width
    );
    y = rowY;
    const rightHeight = drawLabelValue(
      rightLabel,
      rightValue,
      45, // right column starts after the left column
      23,
    );
    y = rowY + Math.max(leftHeight, rightHeight);
  };
  if (!isCaptainOrder) {
    drawTwoColumnRow("Receipt No", receiptNumber, "Date", date);
    drawTwoColumnRow(
      "Receipt",
      receiptType || "NORMAL",
      "Time",
      time
    );
    drawTwoColumnRow(
      "Served By",
      receipt.username || "-",
      receipt.tableName ? "Table" : "Customer",
      receipt.tableName || receipt.customerName || "Walk-in"
    );
  } else {
    drawTwoColumnRow("Date", date, "Time", time);
    drawTwoColumnRow(
      "Served By",
      receipt.username || "-",
      "Table",
      receipt.tableName || "-"
    );
  }
  y -= 1;
  drawLine();
  y += 2.5;

  // ---------------- ITEMS HEADER ----------------
  // 72mm printable layout: keep all columns within RIGHT.

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);

  drawText("ITEM", LEFT, y);
  drawText(
    "QTY",
    isCaptainOrder ? 50 : 32,
    y,
    { align: "right" }
  );
  if (!isCaptainOrder) {
    drawText("PRICE", 50, y, { align: "right" });
  }
  drawText("TOTAL", RIGHT, y, { align: "right" });

  y += 2.5;
  if (render) {
    doc.line(LEFT, y, RIGHT, y);
  }
  y += 3.5;

  // ---------------- ITEM ROWS ----------------

  let grandTotal = 0;

  items.forEach((sale, index) => {
    const name = safe(sale?.name, "Item");
    const quantity = getQty(sale);
    const amount = getAmount(sale);
    const unitPrice = getUnitPrice(sale);
    const rowY = y;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);

    const description = `${index + 1}. ${name}`;

    // Reserve room for quantity and totals within the printable width.
    const descriptionWidth = 62;

    const descriptionLines = doc.splitTextToSize(
      description,
      descriptionWidth
    );

    drawText(descriptionLines, LEFT, rowY);

    drawText(
      quantity % 1 === 0
        ? String(quantity)
        : Number(quantity.toFixed(3)).toString(),
      isCaptainOrder ? 49 : 28,
      rowY + 3.5,
      { align: "right" }
    );

    if (!isCaptainOrder) {
      drawText(
        money(unitPrice),
        50,
        rowY + 3.5,
        { align: "right" }
      );
    }

    drawText(
      money(amount),
      RIGHT,
      rowY + 3.5,
      { align: "right" }
    );

    const descriptionHeight =
      descriptionLines.length * lineHeight(8);

    y = rowY + Math.max(3, descriptionHeight) + 3.5;
    grandTotal += amount;
  });

  if (items.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    drawText("No items", LEFT, y);
    y += 6;
  }
  y -= 1.5;
  drawLine();

  y += 3;

  // ---------------- TOTALS ----------------
  if (!isCaptainOrder) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    drawText("TOTAL:", LEFT, y);
    drawText(`KES ${money(grandTotal)}`, RIGHT, y, {
      align: "right",
    });

    y += 2.5;

    drawLine();
  }
  y += isCaptainOrder ? 1 : 3;
  // ---------------- FOOTE ----------------

  if (isCaptainOrder) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    drawText(
      "GOOD FOOD, GOOD SERVICE",
      CENTER,
      y,
      { align: "center" }
    );
  } else {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);

    if (isGulparkBusiness) {
      drawText(
        "PAYBILL NUMBER: 522533",
        CENTER,
        y,
        { align: "center" }
      );
      y += 5;
      drawText(
        "ACCOUNT NUMBER: 7535555",
        CENTER,
        y,
        { align: "center" }
      );
      y += 5;
    } else {
      drawText(
        "PAYBILL NUMBER: 222111",
        CENTER,
        y,
        { align: "center" }
      );
      y += 5;
      drawText(
        "ACCOUNT NUMBER: 646648",
        CENTER,
        y,
        { align: "center" }
      );
      y += 5;
    }
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    drawText(
      "We look forward to serving you again.",
      CENTER,
      y,
      { align: "center" }
    );
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    y += 3.5;
    drawText(
      receipt.isPaid
        ? `PAID${receipt.paymentMethod ? ` (${receipt.paymentMethod})` : ""}`
        : "THIS IS NOT A FINAL RECEIPT.",
      CENTER,
      y,
      { align: "center" }
    );
  }
  y = isCaptainOrder ? y : y += 4.5;
  const bulkSaleId = receipt.bulkSaleId || items.find((item) => item?.bulkSaleId)?.bulkSaleId;
  if (!isCaptainOrder && bulkSaleId) {
    y += 2;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    const ticketIdLines = doc.splitTextToSize(safe(bulkSaleId), 68);
    drawText(ticketIdLines, CENTER, y, { align: "center" });
    y += ticketIdLines.length * 3;
  }
  return {
    height: Math.ceil(y + 4),
    grandTotal,
  };
}

// =====================================================
// CALCULATE RECEIPT HEIGHT
// =====================================================
export function calculateReceiptHeight(receipt = {}) {
  const measureDoc = new jsPDF({
    unit: "mm",
    format: [72, 500],
    orientation: "portrait", // The 500mm measuring page is taller than the receipt width.
  });

  return buildReceiptLayout(
    {
      ...receipt,
      items: receipt.items || [],
    },
    measureDoc,
    false
  ).height;
}

// =====================================================
// Generate a portrait receipt PDF for 80mm thermal paper.
// =====================================================
export function generateReceipt(receipt = {}) {
  const items = receipt.items || [];
  const firstHeight = calculateReceiptHeight(receipt);
  const finalWidth = 72;
  const finalHeight = Math.max(MIN_RECEIPT_HEIGHT_MM, firstHeight);

  const doc = new jsPDF({
    unit: "mm",
    format: [finalWidth, finalHeight],
    orientation: "portrait",
  });

  buildReceiptLayout(
    {
      ...receipt,
      items,
    },
    doc,
    true
  );

  const dataUri = doc.output("datauristring");
  const base64 = dataUri.slice(dataUri.indexOf(",") + 1);

  return { base64, width: finalWidth, height: finalHeight };

}