-- Migration 011: ERPNext Product Mapping
-- Preserves existing DMF product IDs, prices, and order references.

ALTER TABLE public.products
    ADD COLUMN erpnext_item_code TEXT;

DO $migration$
DECLARE
    missing_count INTEGER;
BEGIN
    SELECT COUNT(*)
    INTO missing_count
    FROM (
        VALUES
            (1, 'Cheese Pizza (Slice)', 'CHEESE-PIZZA-SLICE'),
            (2, 'Cheese Pizza (Whole)', 'CHEESE-PIZZA-WHOLE'),
            (3, 'Pepperoni Pizza (Slice)', 'PEPPERONI-PIZZA-SLICE'),
            (4, 'Pepperoni Pizza (Whole)', 'PEPPERONI-PIZZA-WHOLE'),
            (5, 'Hawaiian Pizza (Slice)', 'HAWAIIAN-PIZZA-SLICE'),
            (6, 'Hawaiian Pizza (Whole)', 'HAWAIIAN-PIZZA-WHOLE'),
            (7, 'All-Meat Pizza (Slice)', 'ALL-MEAT-PIZZA-SLICE'),
            (8, 'All-Meat Pizza (Whole)', 'ALL-MEAT-PIZZA-WHOLE'),
            (9, 'Regular Fries', 'REGULAR-FRIES'),
            (10, 'Cheese Fries', 'CHEESE-FRIES'),
            (11, 'Bacon Cheese Fries', 'BACON-CHEESE-FRIES'),
            (12, 'Classic Cheeseburger', 'CLASSIC-CHEESEBURGER'),
            (13, 'Double Cheeseburger', 'DOUBLE-CHEESEBURGER'),
            (14, 'Crispy Chicken Burger', 'CRISPY-CHICKEN-BURGER'),
            (15, 'Soft Drink', 'SOFT-DRINK'),
            (16, 'Iced Tea', 'ICED-TEA'),
            (17, 'Lemonade', 'LEMONADE'),
            (18, 'Water', 'WATER'),
            (19, 'Burger Combo', 'BURGER-COMBO'),
            (20, 'Barkada Combo - Choose 2 Whole Pizzas', 'BARKADA-COMBO')
    ) AS expected(id, product_name, item_code)
    LEFT JOIN public.products AS product
        ON product.id = expected.id
       AND product.name = expected.product_name
    WHERE product.id IS NULL;

    IF missing_count > 0 THEN
        RAISE EXCEPTION
            'Expected 20 known products; % products are missing or have changed names',
            missing_count;
    END IF;

    UPDATE public.products AS product
    SET erpnext_item_code = expected.item_code
    FROM (
        VALUES
            (1, 'Cheese Pizza (Slice)', 'CHEESE-PIZZA-SLICE'),
            (2, 'Cheese Pizza (Whole)', 'CHEESE-PIZZA-WHOLE'),
            (3, 'Pepperoni Pizza (Slice)', 'PEPPERONI-PIZZA-SLICE'),
            (4, 'Pepperoni Pizza (Whole)', 'PEPPERONI-PIZZA-WHOLE'),
            (5, 'Hawaiian Pizza (Slice)', 'HAWAIIAN-PIZZA-SLICE'),
            (6, 'Hawaiian Pizza (Whole)', 'HAWAIIAN-PIZZA-WHOLE'),
            (7, 'All-Meat Pizza (Slice)', 'ALL-MEAT-PIZZA-SLICE'),
            (8, 'All-Meat Pizza (Whole)', 'ALL-MEAT-PIZZA-WHOLE'),
            (9, 'Regular Fries', 'REGULAR-FRIES'),
            (10, 'Cheese Fries', 'CHEESE-FRIES'),
            (11, 'Bacon Cheese Fries', 'BACON-CHEESE-FRIES'),
            (12, 'Classic Cheeseburger', 'CLASSIC-CHEESEBURGER'),
            (13, 'Double Cheeseburger', 'DOUBLE-CHEESEBURGER'),
            (14, 'Crispy Chicken Burger', 'CRISPY-CHICKEN-BURGER'),
            (15, 'Soft Drink', 'SOFT-DRINK'),
            (16, 'Iced Tea', 'ICED-TEA'),
            (17, 'Lemonade', 'LEMONADE'),
            (18, 'Water', 'WATER'),
            (19, 'Burger Combo', 'BURGER-COMBO'),
            (20, 'Barkada Combo - Choose 2 Whole Pizzas', 'BARKADA-COMBO')
    ) AS expected(id, product_name, item_code)
    WHERE product.id = expected.id
      AND product.name = expected.product_name;
END;
$migration$;

ALTER TABLE public.products
    ADD CONSTRAINT products_erpnext_item_code_unique
    UNIQUE (erpnext_item_code);