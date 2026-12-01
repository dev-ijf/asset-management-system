"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Upload, X } from "lucide-react";
import {
  confirmAssetUserImportAction,
  downloadAssetUserTemplateAction,
  previewAssetUserImportAction,
} from "@/app/(dashboard)/dashboard/master/asset-user-import-actions";
import { DataTable } from "@/components/tables/data-table";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast-provider";
import type { AssetUserImportRow } from "@/lib/asset-user-import";

const MAX_BYTES = 2 * 1024 * 1024;

const RESULT_LABEL: Record<AssetUserImportRow["result"], { text: string; tone: string }> = {
  Ready: { text: "Baru", tone: "text-[var(--primary)]" },
  Update: { text: "Akan diperbarui", tone: "text-[var(--primary)]" },
  Duplicate: { text: "Dilewati", tone: "text-[var(--warning)]" },
  Invalid: { text: "Tidak valid", tone: "text-[var(--danger)]" },
  Success: { text: "Ditambahkan", tone: "text-[#13a251]" },
  Updated: { text: "Diperbarui", tone: "text-[#13a251]" },
  Failed: { text: "Gagal", tone: "text-[var(--danger)]" },
};

function saveExcel(base64: string, name: string) {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AssetUserImportButton({ canManage }: { canManage: boolean }) {
  const [open, setOpen] = useState(false);
  if (!canManage) return null;
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <Upload className="h-4 w-4" />
        Import
      </Button>
      {open ? <ImportDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const { showToast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<AssetUserImportRow[] | null>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Proses gagal. Silakan coba lagi.";
      setError(message);
      showToast(message, "error");
    } finally {
      setBusy(false);
    }
  }

  function choose(next: File | undefined) {
    setRows(null);
    setDone(false);
    setError("");
    setFile(null);
    if (!next) return;
    if (!/\.(xlsx|csv)$/i.test(next.name) || next.size > MAX_BYTES || !next.size) {
      setError("Gunakan file .xlsx/.csv, maksimal 2 MB, tidak kosong.");
      return;
    }
    setFile(next);
  }

  function formWithFile() {
    const form = new FormData();
    if (file) form.set("file", file);
    return form;
  }

  const count = (result: AssetUserImportRow["result"]) => rows?.filter((row) => row.result === result).length ?? 0;
  const ready = count("Ready") + count("Update");

  return (
    <dialog
      ref={dialog}
      aria-labelledby="asset-user-import-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="m-auto max-h-[90vh] w-[calc(100%-32px)] max-w-4xl overflow-y-auto rounded-lg border border-[var(--border)] bg-white p-6 text-[var(--text)] shadow-xl backdrop:bg-black/30"
    >
      <div className="mb-5 flex items-center justify-between">
        <h2 id="asset-user-import-title" className="text-lg font-semibold">
          Import Pengguna Aset
        </h2>
        <Button variant="ghost" aria-label="Tutup" disabled={busy} onClick={onClose}>
          <X className="h-5 w-5" />
        </Button>
      </div>

      {error ? <p role="alert" className="mb-4 rounded-md bg-red-50 p-3 text-sm text-[var(--danger)]">{error}</p> : null}

      {!done ? (
        <>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const result = await downloadAssetUserTemplateAction();
                if (result.error) throw new Error(result.error);
                saveExcel(result.data!, "Import_Pengguna_Aset_Template.xlsx");
              })
            }
          >
            <Download className="h-4 w-4" />
            Download Template
          </Button>
          <p className="my-3 text-sm text-[var(--muted)]">
            Isi template lalu upload untuk divalidasi. Jika Name sudah ada, data lama diperbarui (kolom kosong tidak menghapus data lama). Maksimal 200 baris, 2 MB.
          </p>
          <label
            className={`mb-4 block rounded-lg border-2 border-dashed p-6 text-center text-sm ${
              dragging ? "border-[var(--primary)] bg-[var(--primary-soft)]" : "border-[var(--border)]"
            }`}
            onDragOver={(event) => {
              event.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              if (!busy) choose(event.dataTransfer.files[0]);
            }}
          >
            <span className="mb-3 block">Tarik file Excel/CSV ke sini atau pilih dari perangkat</span>
            <input
              aria-label="File import pengguna aset"
              type="file"
              accept=".xlsx,.csv"
              disabled={busy}
              onChange={(event) => choose(event.target.files?.[0])}
              className="max-w-full"
            />
            {file ? <span className="mt-2 block break-all font-medium">{file.name}</span> : null}
          </label>
        </>
      ) : null}

      {rows ? (
        <>
          <h3 className="mb-3 font-semibold">{done ? "Import selesai" : "Pratinjau — belum ada data yang disimpan"}</h3>
          <div aria-live="polite" className="mb-4 flex flex-wrap gap-4 rounded-md bg-[var(--primary-soft)] p-3 text-sm">
            <span>Total baris: {rows.length}</span>
            <span>{done ? `Ditambahkan: ${count("Success")}` : `Baru: ${count("Ready")}`}</span>
            <span>{done ? `Diperbarui: ${count("Updated")}` : `Akan diperbarui: ${count("Update")}`}</span>
            <span>Dilewati: {count("Duplicate")}</span>
            <span>Tidak valid: {count("Invalid")}</span>
            {done ? <span>Gagal: {count("Failed")}</span> : null}
          </div>
          <div className="max-h-80 overflow-auto">
            <DataTable
              columns={["Baris", "Name", "Email", "Department", "Hasil", "Keterangan"]}
              rows={rows.map((row) => [
                row.row,
                row.name || "-",
                row.email || "-",
                row.department || "-",
                <span key="result" className={`font-medium ${RESULT_LABEL[row.result].tone}`}>{RESULT_LABEL[row.result].text}</span>,
                <span key="reason" className="text-[var(--muted)]">{row.reason || "—"}</span>,
              ])}
            />
          </div>
        </>
      ) : null}

      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {done ? "Tutup" : "Batal"}
        </Button>
        {!rows ? (
          <Button
            disabled={busy || !file}
            onClick={() =>
              run(async () => {
                const result = await previewAssetUserImportAction(formWithFile());
                if (result.error) throw new Error(result.error);
                setRows(result.data!);
              })
            }
          >
            {busy ? "Memvalidasi..." : "Pratinjau & Validasi"}
          </Button>
        ) : !done ? (
          <Button
            disabled={busy || ready === 0}
            onClick={() =>
              run(async () => {
                const result = await confirmAssetUserImportAction(formWithFile());
                if (result.error) throw new Error(result.error);
                const finished = result.data!;
                setRows(finished);
                setDone(true);
                router.refresh();
                const added = finished.filter((row) => row.result === "Success").length;
                const updated = finished.filter((row) => row.result === "Updated").length;
                const skipped = finished.length - added - updated;
                showToast(
                  added + updated === 0
                    ? "Tidak ada pengguna aset yang disimpan."
                    : `${added} ditambahkan, ${updated} diperbarui.${skipped ? ` ${skipped} baris dilewati atau gagal.` : ""}`,
                  added + updated > 0 ? "success" : "error",
                );
              })
            }
          >
            {busy ? "Mengimpor..." : `Simpan (${ready})`}
          </Button>
        ) : null}
      </div>
    </dialog>
  );
}
