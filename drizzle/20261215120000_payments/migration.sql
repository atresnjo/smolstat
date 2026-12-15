CREATE TABLE `payments` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`ts` integer NOT NULL,
	`amount` integer NOT NULL,
	`refunded` integer DEFAULT 0 NOT NULL,
	`currency` text NOT NULL,
	`user_id` text,
	`email` text,
	`description` text,
	`source` text NOT NULL,
	`product` text,
	`domain` text,
	`site_hint` text,
	CONSTRAINT `payments_pk` PRIMARY KEY(`site_id`, `id`)
);
--> statement-breakpoint
CREATE INDEX `payments_site_ts` ON `payments` (`site_id`,`ts`);--> statement-breakpoint
CREATE INDEX `payments_site_user` ON `payments` (`site_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `payments_site_email` ON `payments` (`site_id`,`email`);--> statement-breakpoint
CREATE INDEX `payments_source_id` ON `payments` (`source`,`id`);