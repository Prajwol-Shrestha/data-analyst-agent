import { parseCsv } from "@/lib/csv";
import { ensureGuestToken } from "@/lib/guest";
import { loadDataset, toDataset } from "@/lib/load";

// Vercel rejects request bodies over 4.5 MB before they reach us; fail first with a clear message.
const MAX_MB = 4;

const fail = (status: number, error: string) => Response.json({ error }, { status });

export async function POST(request: Request) {
  const file = (await request.formData().catch(() => null))?.get("file");
  if (!(file instanceof File)) return fail(400, "No file uploaded.");
  if (!file.name.toLowerCase().endsWith(".csv")) return fail(400, `${file.name} isn't a CSV file.`);
  if (file.size > MAX_MB * 1024 * 1024) {
    return fail(413, `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_MB} MB.`);
  }

  // ponytail: assumes UTF-8. Excel's Windows-1252 exports show � for accents; sniff the encoding if that comes up.
  const parsed = parseCsv(await file.text());
  if (!parsed.rows.length) return fail(400, "No data rows found in the file.");

  const token = await ensureGuestToken();
  try {
    const id = await loadDataset(parsed, file.name, token);
    return Response.json(toDataset(id, file.name, parsed));
  } catch (e) {
    // Errors with a code come from Postgres or the network: log them, don't show them.
    if (e instanceof Error && !("code" in e)) return fail(400, e.message);
    console.error("upload failed", e);
    return fail(500, "Couldn't save the dataset. Try again in a moment.");
  }
}
