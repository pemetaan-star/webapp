import { getAdminDb, requireAdmin } from "@/lib/firebase-admin";

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function stringArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export async function PATCH(request: Request) {
  const authorization = await requireAdmin(request);
  if ("response" in authorization) return authorization.response;

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const submissionId = stringValue(body?.submissionId);
  if (!submissionId || submissionId.includes("/")) {
    return Response.json({ error: "ID data hotspot tidak valid." }, { status: 400 });
  }

  const latitudeLongitude = stringValue(body?.koordinat).split(/[\s,;]+/).map(Number);
  if (latitudeLongitude.length !== 2 || !latitudeLongitude.every(Number.isFinite)
    || latitudeLongitude[0] < -90 || latitudeLongitude[0] > 90
    || latitudeLongitude[1] < -180 || latitudeLongitude[1] > 180) {
    return Response.json({ error: "Koordinat GPS tidak valid." }, { status: 400 });
  }

  const documents = Array.isArray(body?.documents)
    ? body.documents.filter((document): document is Record<string, unknown> =>
      typeof document === "object" && document !== null)
    : [];
  if (documents.length < 2) {
    return Response.json({ error: "Minimal dua dokumen dokumentasi harus tersedia." }, { status: 400 });
  }

  const adminDb = getAdminDb();
  const submissionRef = adminDb.collection("submissions").doc(submissionId);
  try {
    const submission = await submissionRef.get();
    if (!submission.exists) {
      return Response.json({ error: "Data hotspot tidak ditemukan." }, { status: 404 });
    }

    const updatedAt = new Date().toISOString();
    await submissionRef.update({
      namaHotspot: stringValue(body?.namaHotspot),
      kecamatan: stringValue(body?.kecamatan),
      kelurahan: stringValue(body?.kelurahan),
      alamat: stringValue(body?.alamat),
      koordinat: stringValue(body?.koordinat),
      koordinatManual: body?.koordinatManual === true,
      kodeHotspot: stringValue(body?.kodeHotspot).toUpperCase(),
      hotspotKey: stringValue(body?.kodeHotspot).toUpperCase(),
      statusHotspot: stringValue(body?.statusHotspot),
      statusVerifikasi: stringValue(body?.statusHotspot) === "perlu_verifikasi"
        ? "perlu_verifikasi"
        : "terverifikasi_lapangan",
      populasiKunci: stringArray(body?.populasiKunci),
      tipeLokasi: stringValue(body?.tipeLokasi),
      subTipeLokasi: stringValue(body?.subTipeLokasi),
      tipeLokasiLainnya: stringValue(body?.tipeLokasiLainnya),
      waktuAktivitas: stringArray(body?.waktuAktivitas),
      estimasiJumlahPopulasi: Number(body?.estimasiJumlahPopulasi || 0),
      jumlahDiedukasi: Number(body?.jumlahDiedukasi || 0),
      catatan: stringValue(body?.catatan),
      sumberInformasi: stringValue(body?.sumberInformasi),
      noHpInforman: stringValue(body?.noHpInforman),
      keteranganAktivitas: stringValue(body?.keteranganAktivitas),
      kondisiSaatPemetaan: stringValue(body?.kondisiSaatPemetaan),
      document: documents[0],
      documents,
      updatedAt,
      adminLastEditedAt: updatedAt,
      adminLastEditedByUid: authorization.uid,
    });

    return Response.json({ success: true });
  } catch {
    return Response.json({ error: "Data hotspot gagal diperbarui." }, { status: 500 });
  }
}
