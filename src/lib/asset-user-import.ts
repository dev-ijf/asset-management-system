import "server-only";

import * as XLSX from "xlsx";
import { MAX_BULK_BYTES, MAX_BULK_ROWS, validateZip } from "@/lib/asset-bulk-format";
import { masterTemplateBuffer } from "@/lib/asset-bulk-template";
import { buildLocationTree } from "@/lib/location-tree";
import { readName } from "@/lib/master-validation";
import { prisma } from "@/lib/prisma";
import { TEXT_LIMITS } from "@/lib/text-limits";

export const ASSET_USER_COLUMNS = ["Name", "Email", "Phone", "Department", "Notes"] as const;
type Column = (typeof ASSET_USER_COLUMNS)[number];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Rows read from the sheet, including the template's empty formatted rows. */
const SCAN_ROWS = 2000;
const LIMITS: Record<Column, number> = {
  Name: TEXT_LIMITS.name,
  Email: TEXT_LIMITS.email,
  Phone: TEXT_LIMITS.phone,
  Department: 255,
  Notes: TEXT_LIMITS.description,
};

export type AssetUserImportRow = {
  row: number;
  name: string;
  email: string;
  phone: string;
  department: string;
  notes: string;
  departmentId: string | null;
  result: "Ready" | "Duplicate" | "Invalid" | "Success" | "Failed";
  reason: string;
};

async function departmentLookup() {
  const nodes = await prisma.department.findMany({ select: { id: true, code: true, name: true, parentId: true } });
  const tree = buildLocationTree(nodes);
  const byKey = new Map<string, string | null>(); // null = ambiguous
  const add = (key: string | null | undefined, id: string) => {
    const k = (key ?? "").trim().toLowerCase();
    if (!k) return;
    byKey.set(k, byKey.has(k) && byKey.get(k) !== id ? null : id);
  };
  for (const node of tree) {
    add(node.code, node.id);
    add(node.path, node.id);
    add(node.name, node.id);
  }
  return { tree, byKey };
}

/** Template with a Department dropdown (full path, e.g. "Sekolah › Teacher") and instructions. */
export async function assetUserTemplate() {
  const { tree } = await departmentLookup();
  return masterTemplateBuffer({
    name: "Asset Users",
    columns: [...ASSET_USER_COLUMNS],
    data: [["Budi Santoso", "budi@example.com", "08123456789", tree[0]?.path ?? "", "Contoh baris, hapus sebelum upload"]],
    options: { Department: tree.map((node) => ({ id: node.id, name: node.path, code: node.code ?? undefined })) },
    instructions: [
      ["Kolom", "Wajib", "Format", "Keterangan"],
      ["Name", "Ya", "Teks", `Nama pengguna aset, maksimal ${TEXT_LIMITS.name} karakter.`],
      ["Email", "Tidak", "email", "Jika diisi harus valid. Email yang sudah terdaftar dilewati (tidak dobel)."],
      ["Phone", "Tidak", "Teks", `Maksimal ${TEXT_LIMITS.phone} karakter. Simpan sebagai teks agar angka 0 di depan tidak hilang.`],
      ["Department", "Tidak", "Dropdown", "Pilih dari dropdown (daftar ada di sheet Reference Data). Untuk file CSV boleh diisi kode, nama, atau path department."],
      ["Notes", "Tidak", "Teks", `Catatan, maksimal ${TEXT_LIMITS.description} karakter.`],
      ["", "", "", ""],
      ["Duplikat", "", "", "Baris dilewati jika email sudah ada, atau (tanpa email) nama + department yang sama sudah ada, termasuk duplikat di dalam file."],
      ["Batas", "", "", `Maksimal ${MAX_BULK_ROWS} baris per file, ukuran 2 MB, format .xlsx atau .csv.`],
    ],
  });
}

function readMatrix(buffer: Buffer, filename: string) {
  if (!buffer.length || buffer.length > MAX_BULK_BYTES) throw new Error("File wajib diisi dan maksimal 2 MB.");
  const excel = /\.xlsx$/i.test(filename);
  if (!excel && !/\.csv$/i.test(filename)) throw new Error("Hanya file .xlsx atau .csv yang didukung.");
  if (excel) validateZip(buffer);
  else if (buffer.includes(0) || buffer.subarray(0, 2).toString() === "PK") throw new Error("File CSV harus berupa teks UTF-8.");
  // Formatted-but-empty rows (the template's dropdowns) count toward the sheet size, so read a
  // generous window and limit the rows that actually hold data.
  const book = XLSX.read(excel ? buffer : buffer.toString("utf8"), { type: excel ? "buffer" : "string", raw: true, sheetRows: SCAN_ROWS + 1 });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet) throw new Error("Sheet pertama tidak ditemukan.");
  const range = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"] || "A1");
  if (range.e.r > SCAN_ROWS) throw new Error(`File terlalu besar. Maksimal ${MAX_BULK_ROWS} baris data.`);
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "", raw: false, blankrows: true });
  const filled = matrix.slice(1).filter((cells) => cells.some((value) => String(value ?? "").trim() !== "")).length;
  if (filled > MAX_BULK_ROWS) throw new Error(`Maksimal ${MAX_BULK_ROWS} baris data per file (file berisi ${filled}).`);
  return { sheet, matrix };
}

const dupKey = (name: string, departmentId: string | null) => `${name.toLowerCase()}|${departmentId ?? ""}`;

/** Parses and validates the file without writing anything. */
export async function previewAssetUserImport(buffer: Buffer, filename: string): Promise<AssetUserImportRow[]> {
  const { sheet, matrix } = readMatrix(buffer, filename);
  const headers = (matrix[0] ?? []).map((value) => String(value).trim());
  if (!headers.includes("Name") || headers.some((h) => !(ASSET_USER_COLUMNS as readonly string[]).includes(h)) || new Set(headers).size !== headers.length) {
    throw new Error(`Header tidak valid. Gunakan template: kolom ${ASSET_USER_COLUMNS.join(", ")} (Name wajib).`);
  }

  const { byKey } = await departmentLookup();
  const existing = await prisma.assetUser.findMany({ select: { name: true, email: true, departmentId: true } });
  const emails = new Set(existing.filter((u) => u.email).map((u) => u.email!.toLowerCase()));
  const names = new Set(existing.map((u) => dupKey(u.name, u.departmentId)));
  const fileEmails = new Set<string>();
  const fileNames = new Set<string>();

  const rows: AssetUserImportRow[] = [];
  matrix.slice(1).forEach((cells, index) => {
    if (cells.every((value) => String(value ?? "").trim() === "")) return;
    const values = {} as Record<Column, string>;
    let reason = "";
    for (const column of ASSET_USER_COLUMNS) values[column] = "";
    headers.forEach((header, col) => {
      if (sheet[XLSX.utils.encode_cell({ r: index + 1, c: col })]?.f) reason = "Formula tidak diizinkan; gunakan nilai biasa.";
      const column = header as Column;
      values[column] = column === "Name" ? readName(String(cells[col] ?? "")) : String(cells[col] ?? "").trim();
      if (values[column].length > LIMITS[column]) reason = `${column} maksimal ${LIMITS[column]} karakter.`;
    });
    const email = values.Email.toLowerCase();

    let departmentId: string | null = null;
    if (!values.Name) reason = "Name wajib diisi.";
    else if (email && !EMAIL.test(email)) reason = "Format email tidak valid.";
    else if (values.Department) {
      const match = byKey.get(values.Department.toLowerCase());
      if (match === undefined) reason = `Department "${values.Department}" tidak ditemukan.`;
      else if (match === null) reason = `Department "${values.Department}" ada lebih dari satu; isi kode atau path lengkapnya.`;
      else departmentId = match;
    }

    let duplicate = "";
    if (!reason) {
      const key = dupKey(values.Name, departmentId);
      if (email && emails.has(email)) duplicate = "Email sudah terdaftar sebagai pengguna aset.";
      else if (email && fileEmails.has(email)) duplicate = "Email dobel di dalam file.";
      else if (!email && names.has(key)) duplicate = "Nama dengan department yang sama sudah ada.";
      else if (!email && fileNames.has(key)) duplicate = "Nama dengan department yang sama dobel di dalam file.";
      if (email) fileEmails.add(email);
      fileNames.add(key);
    }

    rows.push({
      row: index + 2,
      name: values.Name,
      email,
      phone: values.Phone,
      department: values.Department,
      notes: values.Notes,
      departmentId,
      result: reason ? "Invalid" : duplicate ? "Duplicate" : "Ready",
      reason: reason || duplicate,
    });
  });
  if (rows.length === 0) throw new Error("File tidak memiliki data pengguna aset.");
  return rows;
}

/** Validates the file again (data may have changed since the preview) and creates the Ready rows. */
export async function importAssetUsers(buffer: Buffer, filename: string) {
  const rows = await previewAssetUserImport(buffer, filename);
  for (const row of rows) {
    if (row.result !== "Ready") continue;
    try {
      await prisma.assetUser.create({
        data: {
          name: row.name,
          email: row.email || null,
          phone: row.phone || null,
          departmentId: row.departmentId,
          notes: row.notes || null,
        },
      });
      row.result = "Success";
      row.reason = "";
    } catch {
      row.result = "Failed";
      row.reason = "Gagal disimpan. Coba lagi.";
    }
  }
  return rows;
}
