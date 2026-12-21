require("dotenv").config();

const { createErpNextClient } = require("./client");

async function main() {
  const client = createErpNextClient({ env: process.env });

  const groups = await client.getResourceList(
    "/api/resource/Item Group",
    ["name", "parent_item_group", "is_group"]
  );

  console.log("\n=== ITEM GROUP INSPECTION ===");
  console.log("Total Item Groups:", groups.length);
  console.log(JSON.stringify(groups, null, 2));
  console.log("\nREAD-ONLY INSPECTION COMPLETE.");
}

main().catch((error) => {
  console.error("Inspection failed.");
  console.error("Code:", error.code || error.name);
  console.error("HTTP:", error.httpStatus || "N/A");
  process.exitCode = 1;
});

