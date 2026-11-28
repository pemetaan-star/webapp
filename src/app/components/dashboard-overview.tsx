"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as LeafletMap, MarkerClusterGroup } from "leaflet";
import { PanelHeading } from "@/app/components/dashboard";
import type { CsvRows } from "@/app/components/card-csv-download";

type OverviewRow = {
  id: string;
  name: string;
  area: string;
  date: string;
  status: "Aktif" | "Baru" | "Tidak aktif" | "Perlu verifikasi";
  qc: "Valid" | "Pending" | "Perlu perbaikan";
  qcDuplikasi?: string;
  coordinatorReviewDuplikasi?: string;
  address?: string;
  coordinates?: string;
  hotspotCode?: string;
  visitNumber?: number;
  createdAt?: string;
  visitedAt?: string;
  enumeratorName?: string;
};

type DuplicateCandidate = {
  first: OverviewRow;
  second: OverviewRow;
  distanceMeters: number;
  nameSimilarity: number;
};

const DUPLICATE_NEARBY_METERS = 120;
const DUPLICATE_VERY_CLOSE_METERS = 20;
const DUPLICATE_NAME_SIMILARITY = 0.68;
const DUPLICATE_VISIBLE_LIMIT = 5;

const mapDateFormatter = new Intl.DateTimeFormat("id-ID", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "Asia/Jakarta",
});

function visitLabel(row: OverviewRow) {
  const dateValue = new Date(row.visitedAt || row.createdAt || "");
  const visitDate = Number.isNaN(dateValue.getTime()) ? "" : ` (${mapDateFormatter.format(dateValue)})`;
  const identity = [row.hotspotCode?.trim(), row.name].filter(Boolean).join(" - ");
  return `${identity}${identity ? " - " : ""}Kunjungan ${row.visitNumber || 1}${visitDate}`;
}

const hotspotStatusDetails: Record<OverviewRow["status"], { color: string; shadowColor: string; className: string }> = {
  Aktif: { color: "#0f9f94", shadowColor: "#08645e", className: "map-marker-status-active" },
  Baru: { color: "#ec765d", shadowColor: "#a83d32", className: "map-marker-status-new" },
  "Tidak aktif": { color: "#64748b", shadowColor: "#334155", className: "map-marker-status-inactive" },
  "Perlu verifikasi": { color: "#d28a16", shadowColor: "#9a5c00", className: "map-marker-status-verification" },
};

const hotspotStatusOrder: OverviewRow["status"][] = ["Baru", "Aktif", "Tidak aktif", "Perlu verifikasi"];

function markerShape(status: OverviewRow["status"]) {
  if (status === "Baru") {
    return `<path d="m15 9.1 1.65 3.35 3.7.54-2.67 2.6.63 3.68L15 17.53l-3.31 1.74.63-3.68-2.67-2.6 3.7-.54L15 9.1Z" fill="#fff"/>`;
  }
  if (status === "Perlu verifikasi") {
    return `<path d="m15 8 7 13H8L15 8Z" fill="#fff"/>`;
  }
  if (status === "Tidak aktif") {
    return `<rect x="10" y="12.5" width="10" height="4" rx="2" fill="#fff"/>`;
  }
  return `<circle cx="15" cy="14.5" r="4.5" fill="#fff" fill-opacity=".95"/>`;
}

function parseCoordinates(value?: string) {
  const parts = (value || "").trim().split(/[\s,;]+/).map(Number).filter((part) => Number.isFinite(part));
  if (parts.length !== 2) return null;
  const [lat, lng] = parts;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

function normalizePlaceName(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function editDistance(first: string, second: string) {
  let previous = Array.from({ length: second.length + 1 }, (_, index) => index);
  for (let firstIndex = 1; firstIndex <= first.length; firstIndex += 1) {
    const current = [firstIndex];
    for (let secondIndex = 1; secondIndex <= second.length; secondIndex += 1) {
      current[secondIndex] = Math.min(
        (current[secondIndex - 1] ?? 0) + 1,
        (previous[secondIndex] ?? 0) + 1,
        (previous[secondIndex - 1] ?? 0) + (first[firstIndex - 1] === second[secondIndex - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[second.length] ?? Math.max(first.length, second.length);
}

function placeNameSimilarity(first: string, second: string) {
  const normalizedFirst = normalizePlaceName(first);
  const normalizedSecond = normalizePlaceName(second);
  const longestName = Math.max(normalizedFirst.length, normalizedSecond.length);
  if (!longestName) return 0;
  return 1 - editDistance(normalizedFirst, normalizedSecond) / longestName;
}

function distanceBetween(first: { lat: number; lng: number }, second: { lat: number; lng: number }) {
  const earthRadiusMeters = 6_371_000;
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDifference = toRadians(second.lat - first.lat);
  const longitudeDifference = toRadians(second.lng - first.lng);
  const haversine = Math.sin(latitudeDifference / 2) ** 2
    + Math.cos(toRadians(first.lat)) * Math.cos(toRadians(second.lat))
    * Math.sin(longitudeDifference / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.sqrt(haversine));
}

function getHotspotIdentity(row: OverviewRow) {
  const hotspotCode = row.hotspotCode?.trim().toUpperCase();
  if (hotspotCode) return `code:${hotspotCode}`;
  return `legacy:${[row.name, row.area].map((value) => value.trim().toLowerCase()).join("|")}`;
}

function getLatestHotspots(rows: OverviewRow[]) {
  const latestByHotspot = new Map<string, OverviewRow>();
  rows.forEach((row) => {
    const identity = getHotspotIdentity(row);
    const existing = latestByHotspot.get(identity);
    if (!existing) {
      latestByHotspot.set(identity, row);
      return;
    }
    const visitNumber = row.visitNumber || 1;
    const existingVisitNumber = existing.visitNumber || 1;
    const visitDifference = visitNumber - existingVisitNumber;
    if (visitDifference > 0) {
      latestByHotspot.set(identity, row);
      return;
    }
    if (visitDifference === 0) {
      const rowTime = Date.parse(row.createdAt || "");
      const existingTime = Date.parse(existing.createdAt || "");
      if (Number.isFinite(rowTime) && (!Number.isFinite(existingTime) || rowTime > existingTime)) {
        latestByHotspot.set(identity, row);
      }
    }
  });
  return Array.from(latestByHotspot.values());
}

function findDuplicateCandidates(rows: OverviewRow[]) {
  const candidates: DuplicateCandidate[] = [];
  for (let firstIndex = 0; firstIndex < rows.length; firstIndex += 1) {
    const first = rows[firstIndex];
    const firstCoordinates = first ? parseCoordinates(first.coordinates) : null;
    if (!first || !firstCoordinates) continue;

    for (let secondIndex = firstIndex + 1; secondIndex < rows.length; secondIndex += 1) {
      const second = rows[secondIndex];
      const secondCoordinates = second ? parseCoordinates(second.coordinates) : null;
      if (!second || !secondCoordinates) continue;

      const distanceMeters = distanceBetween(firstCoordinates, secondCoordinates);
      if (distanceMeters > DUPLICATE_NEARBY_METERS) continue;
      const nameSimilarity = placeNameSimilarity(first.name, second.name);
      if (nameSimilarity < DUPLICATE_NAME_SIMILARITY && distanceMeters > DUPLICATE_VERY_CLOSE_METERS) continue;
      candidates.push({ first, second, distanceMeters, nameSimilarity });
    }
  }
  return candidates.sort((first, second) =>
    second.nameSimilarity - first.nameSimilarity || first.distanceMeters - second.distanceMeters,
  );
}

function duplicationDecision(value?: string) {
  const normalized = value?.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (normalized === "ada" || normalized === "ya") return "Ada indikasi";
  if (normalized === "tidak_ada" || normalized === "tidak") return "Tidak ada indikasi";
  return "Belum diisi";
}

function hasConflictingDuplicationDecisions(row: OverviewRow) {
  const coordinatorDecision = duplicationDecision(row.coordinatorReviewDuplikasi);
  const analystDecision = duplicationDecision(row.qcDuplikasi);
  return coordinatorDecision !== "Belum diisi"
    && analystDecision !== "Belum diisi"
    && coordinatorDecision !== analystDecision;
}

function MapMarkerSymbol({ status }: { status: OverviewRow["status"] }) {
  const marker = hotspotStatusDetails[status];
  return <svg className={`map-marker-symbol ${marker.className}`} viewBox="0 0 30 38" aria-hidden="true">
    <path className="map-marker-pin" d="M15 1.5C7.82 1.5 2 7.32 2 14.5c0 9.1 13 22 13 22s13-12.9 13-22c0-7.18-5.82-13-13-13Z" />
    {status === "Baru"
      ? <path className="map-marker-center" d="m15 7.5 2.2 4.45 4.9.71-3.55 3.46.84 4.88L15 18.7l-4.39 2.3.84-4.88-3.55-3.46 4.9-.71L15 7.5Z" />
      : status === "Perlu verifikasi"
        ? <path className="map-marker-center" d="m15 8 7 13H8L15 8Z" />
        : status === "Tidak aktif"
          ? <rect className="map-marker-center" x="10" y="12.5" width="10" height="4" rx="2" />
          : <circle className="map-marker-center" cx="15" cy="14.5" r="4.5" />}
  </svg>;
}

export function DashboardOverview({
  rows,
  canReviewDuplicates,
  loading,
  onInspect,
}: {
  rows: OverviewRow[];
  canReviewDuplicates: boolean;
  loading: boolean;
  onInspect: (submissionId: string) => void;
}) {
  const latestHotspots = useMemo(() => getLatestHotspots(rows), [rows]);
  const duplicateCandidates = useMemo(() => findDuplicateCandidates(latestHotspots), [latestHotspots]);
  const coordinateCount = latestHotspots.filter((row) => parseCoordinates(row.coordinates) !== null).length;
  const legendStatuses = hotspotStatusOrder.filter((status) => latestHotspots.some((row) => row.status === status));
  const mapDownloadRows = useMemo<CsvRows>(() => [
    ["Kode hotspot", "Nama hotspot", "Kunjungan", "Tanggal", "Wilayah", "Status hotspot", "Status pemeriksaan", "Koordinat"],
    ...latestHotspots.map((row) => [
      row.hotspotCode || "",
      row.name,
      row.visitNumber || 1,
      row.date,
      row.area,
      row.status,
      row.qc,
      row.coordinates || "",
    ]),
  ], [latestHotspots]);

  return <section className="real-overview" aria-label="Peta sebaran hotspot"><article className="panel map-panel">
    {canReviewDuplicates && <DuplicateValidationQueue
      candidates={duplicateCandidates}
      loading={loading}
      onInspect={onInspect}
    />}
    <PanelHeading icon="map" title="Peta Persebaran Hotspot" subtitle={`Peta menampilkan ${latestHotspots.length} hotspot unik; ${coordinateCount} memiliki koordinat kunjungan terbaru. Daftar teks tersedia sebagai alternatif.`} tag="DATA LAPANGAN" download={{ title: "Peta Persebaran Hotspot", rows: mapDownloadRows }} />
    <div className="hotspot-map-legend" aria-label="Legenda peta">
      {legendStatuses.map((status) => <span key={status}><MapMarkerSymbol status={status} />{status}</span>)}
    </div>
    <p className="hotspot-map-help">Pilih klaster untuk memperbesar peta; pilih penanda untuk melihat detail hotspot.</p>
    <RealLeafletMap rows={latestHotspots} />
  </article></section>;
}

function DuplicateValidationQueue({
  candidates,
  loading,
  onInspect,
}: {
  candidates: DuplicateCandidate[];
  loading: boolean;
  onInspect: (submissionId: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const visibleCandidates = showAll ? candidates : candidates.slice(0, DUPLICATE_VISIBLE_LIMIT);

  return <section className="duplicate-review-queue" aria-labelledby="duplicate-review-title">
    <div className="duplicate-review-heading">
      <div>
        <p className="eyebrow">Perlu validasi manual</p>
        <h3 id="duplicate-review-title">Dugaan lokasi duplikat <span>{candidates.length}</span></h3>
        <p>Pasangan dengan koordinat berdekatan dan nama mirip ditampilkan sebagai indikasi, bukan keputusan duplikat.</p>
      </div>
    </div>
    {loading && candidates.length === 0
      ? <p className="duplicate-review-empty">Memuat catatan hotspot...</p>
      : candidates.length === 0
        ? <p className="duplicate-review-empty">Belum ada pasangan yang memenuhi kriteria kedekatan koordinat dan kemiripan nama.</p>
        : <div className="duplicate-review-list">
          {visibleCandidates.map((candidate) => {
            const distanceLabel = `${Math.max(1, Math.round(candidate.distanceMeters))} m`;
            const similarityLabel = `${Math.round(candidate.nameSimilarity * 100)}%`;
            const hasQcConflict = hasConflictingDuplicationDecisions(candidate.first)
              || hasConflictingDuplicationDecisions(candidate.second);
            return <article className="duplicate-review-item" key={`${candidate.first.id}:${candidate.second.id}`}>
              <div className="duplicate-review-evidence">
                <strong>Jarak {distanceLabel}</strong>
                <span>Kemiripan nama {similarityLabel}</span>
                {hasQcConflict && <span className="duplicate-review-conflict">Catatan pemeriksa tentang duplikasi berbeda</span>}
              </div>
              <div className="duplicate-review-pair">
                {[candidate.first, candidate.second].map((hotspot) => (
                  <div className="duplicate-review-record" key={hotspot.id}>
                    <strong>{hotspot.hotspotCode || "Tanpa kode"} · {hotspot.name}</strong>
                    <span>{hotspot.area}</span>
                    {hotspot.address && <span>Alamat: {hotspot.address}</span>}
                    <span>Koordinat {hotspot.coordinates || "—"}</span>
                    <span>Kunjungan {hotspot.visitNumber || 1} · {hotspot.date} · QC {hotspot.qc}</span>
                    <span>Duplikasi · Koordinator: {duplicationDecision(hotspot.coordinatorReviewDuplikasi)} · Analis: {duplicationDecision(hotspot.qcDuplikasi)}</span>
                    <span>Enumerator: {hotspot.enumeratorName || "Tidak tercatat"}</span>
                    <button type="button" className="duplicate-review-open" onClick={() => onInspect(hotspot.id)}>
                      Lihat detail data
                    </button>
                  </div>
                ))}
              </div>
            </article>;
          })}
          {candidates.length > DUPLICATE_VISIBLE_LIMIT && <button
            type="button"
            className="analytics-show-all"
            onClick={() => setShowAll((value) => !value)}
          >{showAll ? "Tampilkan lebih sedikit" : `Tampilkan semua ${candidates.length} pasangan`}</button>}
        </div>}
  </section>;
}

function RealLeafletMap({ rows }: { rows: OverviewRow[] }) {
  const mapRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<LeafletMap | null>(null);
  const layerRef = useRef<MarkerClusterGroup | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState(false);
  const points = useMemo(() => rows.map((row) => {
    const coordinates = parseCoordinates(row.coordinates);
    return coordinates ? { row, lat: coordinates.lat, lng: coordinates.lng } : null;
  }).filter((point): point is { row: OverviewRow; lat: number; lng: number } => point !== null), [rows]);

  useEffect(() => {
    let active = true;
    const container = mapRef.current;
    Promise.all([import("leaflet"), import("leaflet.markercluster")]).then(([leaflet, markerCluster]) => {
      if (!active || !container || !container.isConnected || instanceRef.current) return;
      try {
        const currentMap = leaflet.map(container, { zoomControl: true, maxZoom: 19 }).setView([-7.9666, 112.6326], 12);
        instanceRef.current = currentMap;
        // The plugin's v2 types omit Leaflet 1.9's inherited layer methods.
        const clusterLayer = new markerCluster.MarkerClusterGroup({
          chunkedLoading: true,
          maxClusterRadius: 42,
          showCoverageOnHover: false,
          iconCreateFunction: (cluster) => {
            const count = cluster.getChildCount();
            cluster.options.title = `${count} hotspot; klik untuk memperbesar`;
            return leaflet.divIcon({
              className: "marker-cluster marker-cluster-small hotspot-marker-cluster",
              html: `<div><span aria-hidden="true">${count}</span></div>`,
              iconSize: leaflet.point(40, 40),
            });
          },
        }) as unknown as MarkerClusterGroup;
        layerRef.current = clusterLayer;
        clusterLayer.addTo(currentMap);
        leaflet.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "&copy; OpenStreetMap", maxZoom: 19 }).addTo(currentMap);
        setMapReady(true);
      } catch (error) {
        console.error("Failed to initialize hotspot map", error);
        const currentMap = instanceRef.current;
        instanceRef.current = null;
        layerRef.current = null;
        if (currentMap) currentMap.remove();
        setMapError(true);
      }
    }).catch((error: unknown) => {
      if (!active) return;
      console.error("Failed to load hotspot map modules", error);
      setMapError(true);
    });
    return () => {
      active = false;
      const currentMap = instanceRef.current;
      if (currentMap && currentMap.getContainer() === container) {
        instanceRef.current = null;
        layerRef.current = null;
        try {
          currentMap.remove();
        } catch {
          if (container?.isConnected) container.replaceChildren();
        }
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!mapReady) return () => { active = false; };
    import("leaflet").then((leaflet) => {
      const currentMap = instanceRef.current;
      const layer = layerRef.current;
      if (!active || !currentMap || !layer) return;
      try {
        layer.clearLayers();
        points.forEach(({ row, lat, lng }, index) => {
          const popup = document.createElement("div");
          const name = document.createElement("strong");
          name.textContent = visitLabel(row);
          popup.append(name, document.createElement("br"), document.createTextNode(row.area), document.createElement("br"), document.createTextNode(`Status hotspot: ${row.status}`), document.createElement("br"), document.createTextNode(`Status pemeriksaan: ${row.qc}`));
          const marker = hotspotStatusDetails[row.status];
          const gradientId = `hotspot-pin-gradient-${index}`;
          const icon = leaflet.divIcon({
            className: "hotspot-marker-icon",
            html: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="29" viewBox="0 0 30 38" aria-hidden="true"><defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${marker.color}"/><stop offset=".58" stop-color="${marker.color}"/><stop offset="1" stop-color="${marker.shadowColor}"/></linearGradient></defs><path d="M15 1.5C7.82 1.5 2 7.32 2 14.5c0 9.1 13 22 13 22s13-12.9 13-22c0-7.18-5.82-13-13-13Z" fill="url(#${gradientId})" stroke="#fff" stroke-width="2"/><path d="M8 8.5c1.8-2.6 4.3-3.8 7-3.8" fill="none" stroke="#fff" stroke-linecap="round" stroke-opacity=".65" stroke-width="2"/>${markerShape(row.status)}</svg>`,
            iconSize: [22, 29],
            iconAnchor: [11, 28],
            popupAnchor: [0, -26],
          });
          leaflet.marker([lat, lng], { icon, title: `${visitLabel(row)} · ${row.status}` }).bindPopup(popup).addTo(layer);
        });
        if (points.length === 1) currentMap.setView([points[0].lat, points[0].lng], 14);
        if (points.length > 1) currentMap.fitBounds(points.map((point) => [point.lat, point.lng] as [number, number]), { padding: [24, 24], maxZoom: 15 });
      } catch (error) {
        console.error("Failed to render hotspot map markers", error);
        if (currentMap.getContainer().isConnected) layer.clearLayers();
        if (active) setMapError(true);
      }
    });
    return () => { active = false; };
  }, [mapReady, points]);

  return <>
    <div className="leaflet-map-wrap"><div ref={mapRef} className="leaflet-map" />{points.length === 0 && <div className="real-empty">Belum ada koordinat GPS pada data.</div>}{mapError && <div className="map-load-error" role="status">Peta gagal dimuat. Coba muat ulang halaman.</div>}</div>
    <details className="map-text-alternative">
      <summary>Daftar teks lokasi pada peta ({points.length})</summary>
      {points.length > 0 ? <ul>{points.map(({ row }) => <li key={row.id}>
        <strong>{visitLabel(row)}</strong>
        <span>{row.area} · {row.status} · {row.qc} · Koordinat {row.coordinates}</span>
      </li>)}</ul> : <p>Belum ada lokasi berkoordinat untuk ditampilkan.</p>}
    </details>
  </>;
}
