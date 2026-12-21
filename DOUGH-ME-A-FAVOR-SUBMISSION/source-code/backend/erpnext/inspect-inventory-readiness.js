require("dotenv").config({
  path: process.env.DOTENV_CONFIG_PATH || ".env",
  override: process.env.DOTENV_CONFIG_OVERRIDE === "true",
});
const { createErpNextClient } = require("./client");

async function main() {
  try {
    const client = createErpNextClient({ env: process.env });

    const user = await client.getLoggedInUser();

    console.log("ERPNext authenticated:", user);

    const [items, bins, ledgerEntries] = await Promise.all([
      client.getResourceList("/api/resource/Item", [
        "name",
        "item_name",
        "is_stock_item",
        "disabled",
      ], [["is_stock_item", "=", 1]]),

      client.getResourceList("/api/resource/Bin", [
        "item_code",
        "warehouse",
        "actual_qty",
        "projected_qty",
      ]),

      client.getResourceList("/api/resource/Stock Ledger Entry", [
        "item_code",
        "warehouse",
        "actual_qty",
        "posting_date",
        "voucher_type",
      ]),
    ]);

    console.log("\n=== INVENTORY READINESS ===");
    console.log("Stock Items:", items.length);
    console.log("Bin Records:", bins.length);
    console.log("Stock Ledger Entries:", ledgerEntries.length);

    console.log("\n=== BIN SUMMARY ===");
    console.log(
      JSON.stringify(
        bins.slice(0, 10).map((row) => ({
          item_code: row.item_code,
          warehouse: row.warehouse,
          actual_qty: row.actual_qty,
          projected_qty: row.projected_qty,
        })),
        null,
        2
      )
    );

    console.log("\n=== STOCK LEDGER SUMMARY ===");
    console.log(
      JSON.stringify(
        ledgerEntries.slice(0, 10).map((row) => ({
          item_code: row.item_code,
          warehouse: row.warehouse,
          actual_qty: row.actual_qty,
          posting_date: row.posting_date,
          voucher_type: row.voucher_type,
        })),
        null,
        2
      )
    );

    console.log("\nREAD-ONLY INSPECTION COMPLETE.");
  } catch (error) {
    console.error("\nINVENTORY INSPECTION FAILED.");
    console.error("Error code:", error.code || "INSPECTION_FAILED");
    console.error("No inventory records were modified.");
    process.exitCode = 1;
  }
}

main();

