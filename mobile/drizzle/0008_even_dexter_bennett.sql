CREATE TABLE `price_alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	`device_id` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`sync_status` text NOT NULL,
	`field_versions_json` text,
	`household_id` text,
	`product_id` text NOT NULL,
	`currency` text NOT NULL,
	`target_minor` integer NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `price_alerts_product_id_idx` ON `price_alerts` (`product_id`);--> statement-breakpoint
CREATE INDEX `price_alerts_updated_at_idx` ON `price_alerts` (`updated_at`);--> statement-breakpoint
CREATE INDEX `price_alerts_deleted_at_idx` ON `price_alerts` (`deleted_at`);--> statement-breakpoint
CREATE INDEX `price_alerts_sync_status_idx` ON `price_alerts` (`sync_status`);