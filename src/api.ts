const headers = { "X-Pilot": "1" };

export async function api<T = any>(path: string, body?: any): Promise<T> {
  const res = await fetch(
    "/api/" + path,
    body !== undefined
      ? {
          headers: { ...headers, "Content-Type": "application/json" },
          method: "POST",
          body: JSON.stringify(body),
        }
      : { headers },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw Error(err.detail || `请求失败 (${res.status})`);
  }
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return res.json();
  return (await res.text()) as any;
}
