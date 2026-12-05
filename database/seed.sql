BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.products) THEN
        RAISE EXCEPTION 'Refusing to seed products: public.products is not empty';
    END IF;
END;
$$;

INSERT INTO public.products (
    id,
    name,
    category,
    price,
    image_url,
    is_available
) OVERRIDING SYSTEM VALUE
VALUES
    (1, 'Cheese Pizza (Slice)', 'Pizza', 59.00, NULL, TRUE),
    (2, 'Cheese Pizza (Whole)', 'Pizza', 499.00, NULL, TRUE),
    (3, 'Pepperoni Pizza (Slice)', 'Pizza', 69.00, NULL, TRUE),
    (4, 'Pepperoni Pizza (Whole)', 'Pizza', 549.00, NULL, TRUE),
    (5, 'Hawaiian Pizza (Slice)', 'Pizza', 79.00, NULL, TRUE),
    (6, 'Hawaiian Pizza (Whole)', 'Pizza', 599.00, NULL, TRUE),
    (7, 'All-Meat Pizza (Slice)', 'Pizza', 79.00, NULL, TRUE),
    (8, 'All-Meat Pizza (Whole)', 'Pizza', 599.00, NULL, TRUE),
    (9, 'Regular Fries', 'Fries', 89.00, NULL, TRUE),
    (10, 'Cheese Fries', 'Fries', 119.00, NULL, TRUE),
    (11, 'Bacon Cheese Fries', 'Fries', 149.00, NULL, TRUE),
    (12, 'Classic Cheeseburger', 'Burgers', 129.00, NULL, TRUE),
    (13, 'Double Cheeseburger', 'Burgers', 179.00, NULL, TRUE),
    (14, 'Crispy Chicken Burger', 'Burgers', 149.00, NULL, TRUE),
    (15, 'Soft Drink', 'Drinks', 59.00, NULL, TRUE),
    (16, 'Iced Tea', 'Drinks', 59.00, NULL, TRUE),
    (17, 'Lemonade', 'Drinks', 69.00, NULL, TRUE),
    (18, 'Water', 'Drinks', 35.00, NULL, TRUE),
    (19, 'Burger Combo', 'Combos', 179.00, NULL, TRUE),
    (20, 'Barkada Combo - Choose 2 Whole Pizzas', 'Combos', 899.00, NULL, TRUE);

SELECT setval(
    pg_get_serial_sequence('public.products', 'id'),
    (SELECT MAX(id) FROM public.products),
    TRUE
);

COMMIT;
