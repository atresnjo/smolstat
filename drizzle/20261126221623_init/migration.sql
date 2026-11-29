CREATE TABLE `events` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`ts` integer NOT NULL,
	`path` text NOT NULL,
	`visitor` text NOT NULL,
	`session_id` text NOT NULL,
	`user_id` text,
	`country` text,
	`browser` text,
	`os` text,
	`device` text,
	`props` text
);
--> statement-breakpoint
CREATE TABLE `profiles` (
	`site_id` text NOT NULL,
	`user_id` text NOT NULL,
	`traits` text NOT NULL,
	`first_seen` integer NOT NULL,
	`last_seen` integer NOT NULL,
	`country` text,
	`browser` text,
	`os` text,
	`device` text,
	CONSTRAINT `profiles_pk` PRIMARY KEY(`site_id`, `user_id`)
);
--> statement-breakpoint
CREATE TABLE `rollups` (
	`site_id` text NOT NULL,
	`day` text NOT NULL,
	`dimension` text NOT NULL,
	`value` text NOT NULL,
	`visitors` integer NOT NULL,
	`count` integer NOT NULL,
	`pageviews` integer DEFAULT 0 NOT NULL,
	`events` integer DEFAULT 0 NOT NULL,
	`bounces` integer DEFAULT 0 NOT NULL,
	`viewed` integer DEFAULT 0 NOT NULL,
	`duration` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `rollups_pk` PRIMARY KEY(`site_id`, `dimension`, `day`, `value`)
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY,
	`site_id` text NOT NULL,
	`visitor` text NOT NULL,
	`user_id` text,
	`start_ts` integer NOT NULL,
	`end_ts` integer NOT NULL,
	`pageviews` integer NOT NULL,
	`events` integer NOT NULL,
	`entry_path` text,
	`exit_path` text,
	`referrer` text,
	`utm_source` text,
	`utm_medium` text,
	`utm_campaign` text,
	`country` text,
	`browser` text,
	`os` text,
	`device` text,
	`language` text
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sites` (
	`id` text PRIMARY KEY,
	`domain` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `events_site_ts` ON `events` (`site_id`,`ts`);--> statement-breakpoint
CREATE INDEX `events_site_name_ts` ON `events` (`site_id`,`name`,`ts`);--> statement-breakpoint
CREATE INDEX `events_site_user_ts` ON `events` (`site_id`,`user_id`,`ts`);--> statement-breakpoint
CREATE INDEX `profiles_site_last_seen` ON `profiles` (`site_id`,`last_seen`);--> statement-breakpoint
CREATE INDEX `sessions_site_start` ON `sessions` (`site_id`,`start_ts`);--> statement-breakpoint
CREATE INDEX `sessions_site_visitor_end` ON `sessions` (`site_id`,`visitor`,`end_ts`);--> statement-breakpoint
CREATE INDEX `sessions_site_start_user` ON `sessions` (`site_id`,`start_ts`,`user_id`) WHERE user_id is not null;