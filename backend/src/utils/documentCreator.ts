import prisma from "../config/database.js";

const PLACEHOLDER_CREATORS = new Set([
  "user",
  "system",
  "admin",
  "unknown",
  "unknown user",
]);

export function usableCreatorName(value?: string | null): string | null {
  const name = String(value || "").trim();
  if (!name) return null;
  const lower = name.toLowerCase();
  if (PLACEHOLDER_CREATORS.has(lower)) return null;
  if (lower.startsWith("role:")) return null;
  return name;
}

/** Creator name from the first successful create activity for this document. */
export async function lookupDocumentCreator(
  entityId?: string | null,
  fallback?: string | null,
): Promise<string | null> {
  const id = String(entityId || "").trim();
  if (id) {
    const log = await prisma.activityLog.findFirst({
      where: {
        entityId: id,
        actionType: "create",
        status: "success",
      },
      orderBy: { createdAt: "asc" },
      select: { user: true },
    });
    const fromActivity = usableCreatorName(log?.user);
    if (fromActivity) return fromActivity;
  }
  return usableCreatorName(fallback);
}
