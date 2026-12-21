require("dotenv").config();

const { createErpNextClient } = require("./client");

async function main() {
  const client = createErpNextClient({ env: process.env });

  const warehouses = await client.getResourceList(
    "/api/resource/Warehouse",
    ["name", "warehouse_name", "company", "is_group", "disabled"]
  );

  console.log("\n=== ERPNext WAREHOUSE INSPECTION ===");
  console.log("Total Warehouses:", warehouses.length);
  console.log(JSON.stringify(warehouses, null, 2));
  console.log("\nREAD-ONLY INSPECTION COMPLETE.");
}

main().catch((error) => {
  console.error("Warehouse inspection failed.");
  console.error("Error code:", error.code || error.name);
  console.error("HTTP status:", error.httpStatus || "N/A");
  process.exitCode = 1;
});

