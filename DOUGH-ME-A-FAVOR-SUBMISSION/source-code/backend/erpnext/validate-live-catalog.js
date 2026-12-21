const pool = require("../db");
const { createErpNextClient } = require("./client");
const { createErpNextService } = require("./service");

async function main() {
  try {
    const { rows: products } = await pool.query(`
      SELECT id, name, category, price, erpnext_item_code
      FROM public.products
      ORDER BY id
    `);

    const { rows: dateRows } = await pool.query(`
      SELECT TO_CHAR(
        (NOW() AT TIME ZONE 'Asia/Manila')::date,
        'YYYY-MM-DD'
      ) AS as_of_date
    `);

    if (products.length !== 20) {
      throw new Error("Unexpected local product count.");
    }

    const erpNextService = createErpNextService({
      getClient: () => createErpNextClient({ env: process.env }),
    });

    console.log("Starting read-only ERPNext catalog validation...");
    console.log(`Local products: ${products.length}`);
    console.log(`Validation date: ${dateRows[0].as_of_date}`);

    const validated = await erpNextService.getValidatedCatalog({
      products,
      asOfDate: dateRows[0].as_of_date,
    });

    const localById = new Map(
      products.map((product) => [Number(product.id), product])
    );

    const priceDifferences = validated.filter((item) => {
      const local = localById.get(Number(item.productId));

      return (
        local &&
        Number(item.price).toFixed(2) !== Number(local.price).toFixed(2)
      );
    });

    console.log("\nVALIDATION RESULT: PASSED");
    console.log(`Validated products: ${validated.length}`);
    console.log(`Price differences: ${priceDifferences.length}`);

    if (priceDifferences.length > 0) {
      console.log("\nPrice differences (ERPNext vs DMF):");

      for (const item of priceDifferences) {
        const local = localById.get(Number(item.productId));

        console.log(
          `${local.name}: ERPNext PHP ${Number(item.price).toFixed(2)} | ` +
          `DMF PHP ${Number(local.price).toFixed(2)}`
        );
      }
    } else {
      console.log("All validated ERPNext prices match DMF prices.");
    }
  } catch (error) {
    console.error("\nVALIDATION FAILED.");
    console.error(`Error code: ${error.code || "VALIDATION_FAILED"}`);
    console.error("No product or price updates were performed.");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
