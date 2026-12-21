require("dotenv").config();

const { createErpNextClient } = require("./client");

async function main() {
  const client = createErpNextClient({ env: process.env });

  const groups = await client.getResourceList(
    "/api/resource/Item Group",
    ["name", "parent_item_group", "is_group"]
  );

  console.log("\n=== ITEM GROUP HIERARCHY ===");

  const parents = groups.filter((g) => g.is_group === 1);
  const leaves = groups.filter((g) => g.is_group === 0);

  console.log("\nPARENT / GROUP RECORDS:");
  console.log(JSON.stringify(parents, null, 2));

  console.log("\nLEAF RECORDS:");
  console.log(JSON.stringify(leaves, null, 2));

  console.log("\n=== CHILD GROUPS ===");

  for (const parent of parents) {
    const children = groups.filter(
      (g) => g.parent_item_group === parent.name
    );

    console.log(`\n${parent.name}:`);

    for (const child of children) {
      console.log(
        `  - ${child.name} (${child.is_group === 1 ? "GROUP" : "LEAF"})`
      );
    }
  }

  console.log("\nREAD-ONLY INSPECTION COMPLETE.");
}

main().catch((error) => {
  console.error("Inspection failed.");
  console.error("Code:", error.code || error.name);
  console.error("HTTP:", error.httpStatus || "N/A");
  process.exitCode = 1;
});

