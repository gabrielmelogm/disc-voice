import { limited } from "@/lib/limits";
import { redirectToDownload } from "@/lib/releases";

// /download/mac/aarch64 and /download/mac/x64: signed links to the macOS .dmg
// for Apple Silicon and Intel in releases/latest/ (src/lib/releases.ts).
export const dynamic = "force-dynamic";

const ARCHES = ["aarch64", "x64"] as const;

export async function GET(request: Request, { params }: { params: Promise<{ arch: string }> }) {
  const { arch } = await params;
  const found = ARCHES.find(a => a === arch);
  if (!found) return new Response("Not found", { status: 404 });
  return limited("download", request, () => redirectToDownload(`mac-${found}`));
}
