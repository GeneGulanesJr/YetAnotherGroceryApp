ALTER TABLE `categories` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `images` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `pantry_items` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `prices` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `product_barcodes` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `products` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `purchases` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `receipt_aliases` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `receipt_lines` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `receipts` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `shopping_list_items` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `shopping_lists` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `stores` ADD `household_id` text;--> statement-breakpoint
ALTER TABLE `trips` ADD `household_id` text;