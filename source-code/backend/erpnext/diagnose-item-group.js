require("dotenv").config();

async function main() {
  const baseUrl = process.env.ERPNEXT_BASE_URL.replace(/\/+$/, "");
  const credentials = Buffer.from(
    `${process.env.ERPNEXT_API_KEY}:${process.env.ERPNEXT_API_SECRET}`
  ).toString("base64");

  const url = new URL("/api/resource/Item%20Group", baseUrl);
  url.searchParams.set(
    "fields",
    JSON.stringify(["name", "parent_item_group", "is_group", "disabled"])
  );
  url.searchParams.set("limit_page_length", "500");

  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Basic ${credentials}`,
      Accept: "application/json",
    },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });

  const body = await response.text();

  console.log("HTTP Status:", response.status);

  try {
    const parsed = JSON.parse(body);
    console.log("Response:", JSON.stringify({
      exc_type: parsed.exc_type,
      exception: parsed.exception,
      message: parsed.message,
      _server_messages: parsed._server_messages,
    }, null, 2));
  } catch {
    console.log("Response: Non-JSON response received.");
  }
}

main().catch((error) => {
  console.error("Diagnostic failed:", error.name);
  process.exitCode = 1;
});
