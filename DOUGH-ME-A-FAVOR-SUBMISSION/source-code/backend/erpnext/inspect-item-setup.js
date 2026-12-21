require("dotenv").config();

const { createErpNextClient } = require("./client");

async function main() {
  const client = createErpNextClient({ env: process.env });

  const checks = [
    {
      name: "Item Group",
      path: "/api/resource/Item Group",
      fields: ["name", "parent_item_group", "is_group", "disabled"],
    },
    {
      name: "UOM",
      path: "/api/resource/UOM",
      fields: ["name", "enabled"],
    },
    {
      name: "Item",
      path: "/api/resource/Item",
      fields: ["name", "item_name", "item_group", "stock_uom", "is_stock_item", "disabled"],
    },
  ];

  for (const check of checks) {
    try {
      const rows = await client.getResourceList(check.path, check.fields);
      console.log(`${check.name}: SUCCESS (${rows.length} records)`);
    } catch (error) {
      console.log(`${check.name}: FAILED`);
      console.log("Code:", error.code || error.name);
      console.log("HTTP:", error.httpStatus || "N/A");
    }
  }
}

main().catch(() => {
  console.error("Inspection could not complete.");
  process.exitCode = 1;
});
