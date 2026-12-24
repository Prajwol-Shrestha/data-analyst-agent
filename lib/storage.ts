// Original uploads, kept in a private Supabase Storage bucket (made by sql/004) as <id>/<table>.<ext>.
// Plain fetch to the Storage REST API; the secret key stays on the server.
// Here rather than in files.ts so code that only stores or deletes files doesn't load the parsers.
export type FileKind = "csv" | "xml" | "xlsx";

export const MIME: Record<FileKind, string> = {
  csv: "text/csv",
  xml: "application/xml",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const BUCKET = "uploads";

const env = () => ({ url: process.env.SUPABASE_URL?.replace(/\/+$/, ""), key: process.env.SUPABASE_SECRET_KEY });

export async function saveOriginal(id: string, table: string, ext: FileKind, file: File) {
  const { url, key } = env();
  if (!url || !key) throw new Error("SUPABASE_URL or SUPABASE_SECRET_KEY is not set");

  const res = await fetch(`${url}/storage/v1/object/${BUCKET}/${id}/${table}.${ext}`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": MIME[ext],
    },
    body: file,
  });
  if (!res.ok) throw new Error(`Storage upload failed: ${res.status} ${await res.text()}`);
}

// Best effort: the caller logs a failure, so deleting the dataset still finishes.
export async function removeOriginals(id: string) {
  const { url, key } = env();
  // Scripts and the eval run without storage keys; their datasets have no files to remove.
  if (!url || !key) return;
  const call = async (method: string, path: string, body: unknown) => {
    const res = await fetch(`${url}/storage/v1/object/${path}`, {
      method,
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Storage ${method} failed: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const files: { name: string }[] = await call("POST", `list/${BUCKET}`, { prefix: id });
  if (files.length) await call("DELETE", BUCKET, { prefixes: files.map((f) => `${id}/${f.name}`) });
}
