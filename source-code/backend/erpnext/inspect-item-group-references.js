require("dotenv").config();

const { createErpNextClient } = require("./client");

async function main() {
  const client = createErpNextClient({ env: process.env });

  const fields = await client.getResourceList(
    "/api/resource/DocField",
    ["parent", "fieldname", "fieldtype", "options"],
    [
      ["fieldtype", "=", "Link"],
      ["options", "=", "Item Group"]
    ]
  );

  console.log("\n=== ITEM GROUP LINK REFERENCES ===");
  console.log("Total references:", fields.length);
  console.log(JSON.stringify(fields, null, 2));
  console.log("\nREAD-ONLY INSPECTION COMPLETE.");
}

main().catch((error) => {
  console.error("Inspection failed.");
  console.error("Code:", error.code || error.name);
  console.error("HTTP:", error.httpStatus || "N/A");
  process.exitCode = 1;
});

