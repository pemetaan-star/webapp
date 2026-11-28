"use client";

import { DashboardIcon } from "@/app/components/dashboard-icon";

export type CsvValue = string | number;
export type CsvRows = readonly (readonly CsvValue[])[];

function escapeCsvValue(value: CsvValue) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function downloadCsv(title: string, rows: CsvRows) {
  const csv = rows.map((row) => row.map(escapeCsvValue).join(",")).join("\r\n");
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const fileName = title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "dashboard";

  link.href = objectUrl;
  link.download = `${fileName}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export function CardCsvDownload({ title, rows }: { title: string; rows: CsvRows }) {
  return <button
    type="button"
    className="card-download-button"
    aria-label={`Unduh ${title} sebagai CSV`}
    title={`Unduh ${title} sebagai CSV`}
    onClick={() => downloadCsv(title, rows)}
  >
    <DashboardIcon name="download" />
  </button>;
}
