import { createHash } from "node:crypto";
import type { QuerySnapshot } from "firebase-admin/firestore";
import { getAdminAuth, getAdminDb } from "@/lib/firebase-admin";
import { normalizeOrganization } from "@/lib/organizations";

const validHotspotStatuses = new Set(["aktif", "baru", "tidak_aktif", "perlu_verifikasi"]);

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function textArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean)
    : [];
}

function validCoordinatePair(value: string) {
  const parts = value.split(/[\s,;]+/).filter(Boolean).map(Number);
  return parts.length === 2
    && parts.every(Number.isFinite)
    && parts[0] >= -90 && parts[0] <= 90
    && parts[1] >= -180 && parts[1] <= 180;
}

function nonNegativeInteger(value: unknown) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

async function verifyEnumerator(request: Request) {
  const authorization = request.headers.get("authorization") || "";
  const [scheme, token] = authorization.split(" ");
  if (scheme !== "Bearer" || !token) {
    return { response: Response.json({ error: "Autentikasi diperlukan." }, { status: 401 }) };
  }

  let uid: string;
  try {
    uid = (await getAdminAuth().verifyIdToken(token)).uid;
  } catch {
    return { response: Response.json({ error: "Sesi login tidak valid atau sudah kedaluwarsa." }, { status: 401 }) };
  }

  try {
    const profile = await getAdminDb().collection("user").doc(uid).get();
    const role = String(profile.get("role") || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
    if (role !== "enumerator") {
      return { response: Response.json({ error: "Pencatatan kunjungan hanya tersedia untuk Enumerator." }, { status: 403 }) };
    }
  } catch (error) {
    console.error("[submissions/visit] Failed to verify Enumerator profile:", error instanceof Error ? error.message : "Unknown error");
    return { response: Response.json({ error: "Profil Enumerator tidak dapat diverifikasi." }, { status: 500 }) };
  }

  return { uid };
}

export async function GET(request: Request) {
  const authorization = await verifyEnumerator(request);
  if ("response" in authorization) return authorization.response;

  try {
    const snapshot = await getAdminDb().collection("submissions")
      .where("enumeratorUid", "==", authorization.uid)
      .get();
    const allVisits = snapshot.docs
      .map((document) => {
        const data = document.data();
        const rawDate = data.visitedAt || data.createdAt;
        const date = rawDate && typeof rawDate === "object" && "toDate" in rawDate
          ? (rawDate as { toDate: () => Date }).toDate()
          : new Date(String(rawDate || ""));
        return {
          id: document.id,
          hotspotCode: String(data.kodeHotspot || ""),
          name: String(data.namaHotspot || "Tanpa nama"),
          area: `${String(data.kecamatan || "-")} / ${String(data.kelurahan || "-")}`,
          address: String(data.alamat || ""),
          visitNumber: Number.isInteger(Number(data.visitNumber)) && Number(data.visitNumber) > 0 ? Number(data.visitNumber) : 1,
          date: Number.isNaN(date.getTime()) ? "tanggal tidak tercatat" : date.toLocaleDateString("id-ID"),
        };
      })
      .filter((visit) => visit.hotspotCode);
    const visitCounts = new Map<string, number>();
    allVisits.forEach((visit) => visitCounts.set(visit.hotspotCode, (visitCounts.get(visit.hotspotCode) || 0) + 1));
    const visits = allVisits.filter((visit) => visit.visitNumber === 1 && visitCounts.get(visit.hotspotCode) === 1);
    return Response.json({ visits }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[submissions/visit] Failed to load Enumerator visit history:", error instanceof Error ? error.message : "Unknown error");
    return Response.json({ error: "Riwayat hotspot tidak dapat dimuat. Silakan coba lagi." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const authorization = await verifyEnumerator(request);
  if ("response" in authorization) return authorization.response;
  const { uid } = authorization;

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const mode = body?.mode;
  const hotspotCode = typeof body?.hotspotCode === "string" ? body.hotspotCode.trim().toUpperCase() : "";
  const previousVisitId = typeof body?.previousVisitId === "string" ? body.previousVisitId.trim() : "";
  const requestId = text(body?.requestId);
  const submission = body?.submission && typeof body.submission === "object" && !Array.isArray(body.submission)
    ? body.submission as Record<string, unknown>
    : null;
  if (
    (mode !== "initial" && mode !== "follow_up")
    || !hotspotCode
    || !requestId
    || requestId.length > 128
    || (mode === "follow_up" && (!previousVisitId || previousVisitId.includes("/")))
  ) {
    return Response.json({ error: "Jenis atau identitas kunjungan tidak valid." }, { status: 400 });
  }

  try {
    const adminDb = getAdminDb();
    const profile = await adminDb.collection("user").doc(uid).get();
    const organization = normalizeOrganization(text(profile.get("organisasi")));
    if (!profile.exists || !organization) {
      return Response.json({ error: "Profil Enumerator belum memiliki organisasi yang valid." }, { status: 400 });
    }

    const submissionRef = adminDb.collection("submissions").doc();
    const visitLockId = createHash("sha256").update(hotspotCode).digest("hex");
    const visitLockRef = adminDb.collection("hotspotVisitLocks").doc(visitLockId);
    const visitsQuery = adminDb.collection("submissions").where("kodeHotspot", "==", hotspotCode);
    const validateVisitSequence = (visits: QuerySnapshot) => {
      const existingRequest = visits.docs.find((visit) =>
        visit.get("submissionRequestId") === requestId && visit.get("enumeratorUid") === uid);
      if (existingRequest) {
        return {
          visitType: existingRequest.get("visitType") === "follow_up" ? "follow_up" : "initial",
          visitNumber: Number(existingRequest.get("visitNumber")) || 1,
          previousVisitId: text(existingRequest.get("previousVisitId")),
          visitReason: text(existingRequest.get("visitReason")),
          submissionId: existingRequest.id,
          alreadySaved: true,
        };
      }

      if (mode === "initial") {
        if (!visits.empty) {
          throw new Error("Hotspot ini sudah memiliki riwayat. Pilih Kunjungan 2.");
        }
        return { visitType: "initial" as const, visitNumber: 1, previousVisitId: "", visitReason: "", alreadySaved: false };
      }

      if (visits.size >= 2) {
        throw new Error("Hotspot ini sudah memiliki dua kunjungan. Kunjungan tambahan tidak dapat dikirim.");
      }
      if (visits.size !== 1 || visits.docs[0].id !== previousVisitId) {
        throw new Error("Pilih satu-satunya kunjungan pertama sebagai riwayat hotspot.");
      }
      const previousVisit = visits.docs[0];
      if (previousVisit.get("enumeratorUid") !== uid) {
        throw new Error("Kunjungan sebelumnya bukan milik akun Enumerator Anda.");
      }
      const previousVisitNumber = Number(previousVisit.get("visitNumber")) || 1;
      if (previousVisitNumber !== 1) {
        throw new Error("Hotspot ini sudah mencapai batas dua kunjungan.");
      }
      return {
        visitType: "follow_up" as const,
        visitNumber: 2,
        previousVisitId,
        visitReason: "Kunjungan ulang berdasarkan kode hotspot yang sama",
        alreadySaved: false,
      };
    };

    if (!submission) {
      const visits = await visitsQuery.get();
      try {
        return Response.json(validateVisitSequence(visits), { headers: { "Cache-Control": "no-store" } });
      } catch (validationError) {
        return Response.json({ error: validationError instanceof Error ? validationError.message : "Urutan kunjungan tidak valid." }, { status: 409 });
      }
    }

    const coordinates = text(submission.koordinat);
    const populationKeys = textArray(submission.populasiKunci);
    const activityTimes = textArray(submission.waktuAktivitas);
    const populationEstimate = nonNegativeInteger(submission.estimasiJumlahPopulasi);
    const educated = nonNegativeInteger(submission.jumlahDiedukasi);
    const documents = Array.isArray(submission.documents)
      ? submission.documents.filter((document): document is Record<string, unknown> =>
        typeof document === "object" && document !== null)
        .map((document) => ({
          name: text(document.name),
          fileId: text(document.fileId),
          url: text(document.url),
          ...(typeof document.idempotencyKey === "string" ? { idempotencyKey: document.idempotencyKey } : {}),
        }))
      : [];
    if (
      !text(submission.namaHotspot)
      || !text(submission.kecamatan)
      || !text(submission.kelurahan)
      || !text(submission.alamat)
      || !validCoordinatePair(coordinates)
      || (submission.koordinatManual === true && profile.get("manualGpsEnabled") !== true)
      || !validHotspotStatuses.has(text(submission.statusHotspot))
      || populationKeys.length === 0
      || !text(submission.tipeLokasi)
      || !text(submission.subTipeLokasi)
      || activityTimes.length === 0
      || populationEstimate === null
      || educated === null
      || !text(submission.sumberInformasi)
      || !text(submission.keteranganAktivitas)
      || !text(submission.kondisiSaatPemetaan)
      || documents.length < 2
      || documents.some((document) => !document.name || !document.fileId || !document.url)
    ) {
      return Response.json({ error: "Data kunjungan tidak lengkap atau tidak valid." }, { status: 400 });
    }

    const now = new Date().toISOString();
    const visitResult = await adminDb.runTransaction(async (transaction) => {
      await transaction.get(visitLockRef);
      const visits = await transaction.get(visitsQuery);
      const sequence = validateVisitSequence(visits);
      if (sequence.alreadySaved) return sequence;

      const data = {
        enumeratorUid: uid,
        enumeratorUsername: text(profile.get("username")),
        enumeratorName: text(profile.get("nama")) || text(profile.get("name")) || "Nama belum diatur",
        organisasi: organization,
        kodeHotspot: hotspotCode,
        hotspotKey: hotspotCode,
        visitType: sequence.visitType,
        visitNumber: sequence.visitNumber,
        previousVisitId: sequence.previousVisitId,
        visitReason: sequence.visitReason,
        submissionRequestId: requestId,
        visitedAt: now,
        namaHotspot: text(submission.namaHotspot),
        kecamatan: text(submission.kecamatan),
        kelurahan: text(submission.kelurahan),
        alamat: text(submission.alamat),
        koordinat: coordinates,
        koordinatManual: submission.koordinatManual === true,
        statusHotspot: text(submission.statusHotspot),
        statusVerifikasi: text(submission.statusHotspot) === "perlu_verifikasi" ? "perlu_verifikasi" : "terverifikasi_lapangan",
        populasiKunci: populationKeys,
        tipeLokasi: text(submission.tipeLokasi),
        subTipeLokasi: text(submission.subTipeLokasi),
        tipeLokasiLainnya: text(submission.tipeLokasiLainnya),
        waktuAktivitas: activityTimes,
        estimasiJumlahPopulasi: populationEstimate,
        jumlahDiedukasi: educated,
        catatan: text(submission.catatan),
        sumberInformasi: text(submission.sumberInformasi),
        noHpInforman: text(submission.noHpInforman),
        keteranganAktivitas: text(submission.keteranganAktivitas),
        kondisiSaatPemetaan: text(submission.kondisiSaatPemetaan),
        document: documents[0],
        documents,
        qcStatus: "pending",
        workflowStage: "submitted",
        createdAt: now,
      };
      transaction.create(submissionRef, data);
      transaction.set(visitLockRef, {
        hotspotCode,
        visitCount: sequence.visitNumber,
        latestSubmissionId: submissionRef.id,
        updatedAt: now,
      });
      return { ...sequence, submissionId: submissionRef.id };
    });
    return Response.json({ ...visitResult, success: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[submissions/visit] Failed to resolve visit sequence:", error instanceof Error ? error.message : "Unknown error");
    const message = error instanceof Error ? error.message : "";
    if (message.includes("Hotspot ini sudah") || message.includes("Pilih satu-satunya") || message.includes("Kunjungan sebelumnya bukan milik") || message.includes("Hotspot ini sudah mencapai")) {
      return Response.json({ error: message }, { status: 409 });
    }
    return Response.json({ error: "Riwayat kunjungan tidak dapat diverifikasi atau data gagal disimpan. Silakan coba lagi." }, { status: 500 });
  }
}
