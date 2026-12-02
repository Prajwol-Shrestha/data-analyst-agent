import { ensureGuestToken } from "@/lib/guest";
import { BadFile, deleteDataset, loadDataset, toDataset } from "@/lib/load";
import { fileKind, parseFile } from "@/lib/files";
import { saveOriginal } from "@/lib/storage";

// Vercel rejects request bodies over 4.5 MB before they reach us; fail first with a clear message.
const MAX_MB = 4;

const fail = (status: number, error: string) => Response.json({ error }, { status });

export async function POST(request: Request) {
  const file = (await request.formData().catch(() => null))?.get("file");
  if (!(file instanceof File)) return fail(400, "No file uploaded.");
  const kind = fileKind(file.name);
  if (!kind) return fail(400, `${file.name} isn't a CSV, Excel (.xlsx) or XML file.`);
  if (file.size > MAX_MB * 1024 * 1024) {
    return fail(413, `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_MB} MB.`);
  }

  let parsed;
  try {
    parsed = await parseFile(kind, Buffer.from(await file.arrayBuffer()));
  } catch (e) {
    // Parser errors only say what's wrong with the file, so they're fine to show.
    return fail(400, e instanceof Error ? e.message : "Couldn't read the file.");
  }
  if (!parsed.rows.length) return fail(400, "No data rows found in the file.");

  const token = await ensureGuestToken();
  try {
    const id = await loadDataset(parsed, file.name, token);
    try {
      await saveOriginal(id, kind, file);
    } catch (e) {
      // Keep the table and the file together: no file, no dataset.
      console.error("saving the original file failed", e);
      await deleteDataset(id).catch((err) => console.error("cleanup failed", id, err));
      return fail(500, "Couldn't save the dataset. Try again in a moment.");
    }
    return Response.json(toDataset(id, file.name, parsed));
  } catch (e) {
    // Only problems with the file are shown; anything else (Postgres, network) is logged.
    if (e instanceof BadFile) return fail(400, e.message);
    console.error("upload failed", e);
    return fail(500, "Couldn't save the dataset. Try again in a moment.");
  }
}
