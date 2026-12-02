import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { QrLabelSheet } from "@/components/assets/qr-label-sheet";
import { hasPermission, requireAuth } from "@/lib/auth";
import { assetListWhere, readAssetListFilters } from "@/lib/asset-list-filter";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Print QR Asset" };

type PageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SELECTED = 200;

/**
 * Printable sheet of QR labels. With `ids` it prints only the assets ticked in Data Asset;
 * otherwise every asset matching the Data Asset filters (all active assets when none).
 * Lives outside the dashboard layout so only the labels are printed.
 */
export default async function PrintQrLabelsPage({ searchParams }: PageProps) {
  const user = await requireAuth();
  if (!hasPermission(user, "assets.view") && !hasPermission(user, "reports.view")) redirect("/dashboard");

  const params = await searchParams;
  const rawIds = Array.isArray(params.ids) ? params.ids.join(",") : (params.ids ?? "");
  const ids = [...new Set(rawIds.split(",").map((id) => id.trim()).filter((id) => UUID.test(id)))].slice(0, MAX_SELECTED);
  const select = { code: true, name: true, qrToken: true } as const;

  if (rawIds) {
    const assets = ids.length
      ? await prisma.asset.findMany({ where: { id: { in: ids }, deletedAt: null }, orderBy: { code: "asc" }, select })
      : [];
    return <QrLabelSheet assets={assets} scope="dipilih di Data Asset" />;
  }

  const filters = readAssetListFilters(params);
  const assets = await prisma.asset.findMany({ where: await assetListWhere(filters), orderBy: { code: "asc" }, select });
  const filtered = Object.values(filters).some(Boolean);

  return <QrLabelSheet assets={assets} scope={filtered ? "sesuai filter Data Asset" : "(semua asset aktif)"} />;
}
