import type { NextRequest } from "next/server";
import { limited } from "@/lib/limits";
import { latestResponse } from "@/lib/updates";

// Newest desktop version on ?channel=, with no download link (src/lib/updates.ts).
export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return limited("update-latest", request, () => latestResponse(request.nextUrl.searchParams.get("channel")));
}
