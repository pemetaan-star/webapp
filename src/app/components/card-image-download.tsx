"use client";

import { useState } from "react";
import { DashboardIcon } from "@/app/components/dashboard-icon";

export function CardImageDownload({ title }: { title: string }) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");

  async function downloadCardImage(button: HTMLButtonElement) {
    const card = button.closest<HTMLElement>(".kpi-card, .panel");
    if (!card) {
      setError("Card tidak ditemukan untuk diunduh.");
      return;
    }

    setDownloading(true);
    setError("");
    try {
      const { toPng } = await import("html-to-image");
      const image = await toPng(card, {
        backgroundColor: "#fff",
        cacheBust: true,
        filter: (node) => !node.classList?.contains("card-download-button"),
      });
      const fileName = title
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "dashboard";
      const link = document.createElement("a");
      link.href = image;
      link.download = `${fileName}-${new Date().toISOString().slice(0, 10)}.png`;
      document.body.append(link);
      link.click();
      link.remove();
    } catch (downloadError) {
      setError(downloadError instanceof Error ? `Gagal membuat gambar: ${downloadError.message}` : "Gagal membuat gambar card.");
    } finally {
      setDownloading(false);
    }
  }

  return <span className="card-download-control">
    <button
      type="button"
      className="card-download-button"
      aria-label={downloading ? `Menyiapkan gambar ${title}` : `Unduh gambar ${title}`}
      aria-busy={downloading}
      title={`Unduh gambar ${title} sebagai PNG`}
      disabled={downloading}
      onClick={(event) => void downloadCardImage(event.currentTarget)}
    >
      <DashboardIcon name="download" />
    </button>
    {downloading && <span className="card-download-status" role="status">Menyiapkan PNG...</span>}
    {error && <span className="card-download-error" role="alert">{error}</span>}
  </span>;
}
