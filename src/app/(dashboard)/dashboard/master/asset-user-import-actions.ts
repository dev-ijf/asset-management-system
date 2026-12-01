"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth";
import { assetUserTemplate, importAssetUsers, previewAssetUserImport, type AssetUserImportRow } from "@/lib/asset-user-import";

type Reply<T> = { data: T; error?: never } | { error: string; data?: never };

async function safely<T>(run: () => Promise<T>): Promise<Reply<T>> {
  try {
    return { data: await run() };
  } catch (error) {
    // Do not expose database internals in action responses.
    const message =
      error instanceof Error && !/prisma|invocation|database|connect|relation|column/i.test(error.message)
        ? error.message
        : "Import gagal diproses. Silakan coba lagi.";
    return { error: message };
  }
}

async function readFile(form: FormData) {
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new Error("Pilih file Excel atau CSV.");
  return { buffer: Buffer.from(await file.arrayBuffer()), name: file.name };
}

export async function downloadAssetUserTemplateAction(): Promise<Reply<string>> {
  await requirePermission("assets.manage");
  return safely(async () => (await assetUserTemplate()).toString("base64"));
}

export async function previewAssetUserImportAction(form: FormData): Promise<Reply<AssetUserImportRow[]>> {
  await requirePermission("assets.manage");
  return safely(async () => {
    const { buffer, name } = await readFile(form);
    return previewAssetUserImport(buffer, name);
  });
}

export async function confirmAssetUserImportAction(form: FormData): Promise<Reply<AssetUserImportRow[]>> {
  await requirePermission("assets.manage");
  return safely(async () => {
    const { buffer, name } = await readFile(form);
    const rows = await importAssetUsers(buffer, name);
    revalidatePath("/dashboard/master/asset-users");
    return rows;
  });
}
