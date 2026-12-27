CREATE TABLE `pantry_items` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	`device_id` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`sync_status` text NOT NULL,
	`field_versions_json` text,
	`product_id` text NOT NULL,
	`purchase_id` text,
	`quantity` integer DEFAULT 1 NOT NULL,
	`expires_at` integer,
	`purchased_at` integer NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`purchase_id`) REFERENCES `purchases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `pantry_items_product_id_idx` ON `pantry_items` (`product_id`);--> statement-breakpoint
CREATE INDEX `pantry_items_purchase_id_idx` ON `pantry_items` (`purchase_id`);--> statement-breakpoint
CREATE INDEX `pantry_items_expires_at_idx` ON `pantry_items` (`expires_at`);--> statement-breakpoint
CREATE INDEX `pantry_items_purchased_at_idx` ON `pantry_items` (`purchased_at`);--> statement-breakpoint
CREATE INDEX `pantry_items_updated_at_idx` ON `pantry_items` (`updated_at`);--> statement-breakpoint
CREATE INDEX `pantry_items_deleted_at_idx` ON `pantry_items` (`deleted_at`);--> statement-breakpoint
CREATE INDEX `pantry_items_sync_status_idx` ON `pantry_items` (`sync_status`);--> statement-breakpoint
ALTER TABLE `products` ADD `shelf_life_days` integer;