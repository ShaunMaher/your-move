CREATE TABLE `household_link_children` (
	`child_id` text NOT NULL,
	`other_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`child_id`, `other_user_id`),
	FOREIGN KEY (`child_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`other_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `household_link_children_other_user_id` ON `household_link_children` (`other_user_id`);--> statement-breakpoint
CREATE TABLE `household_links` (
	`user_a` text NOT NULL,
	`user_b` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_a`, `user_b`),
	FOREIGN KEY (`user_a`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_b`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "household_links_ordered" CHECK("household_links"."user_a" < "household_links"."user_b")
);
--> statement-breakpoint
CREATE INDEX `household_links_user_b` ON `household_links` (`user_b`);--> statement-breakpoint
CREATE TABLE `household_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`requester_id` text NOT NULL,
	`target_user_id` text,
	`target_email_hash` text,
	`invite_email` text,
	`delivery` text DEFAULT 'normal' NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`requester_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `household_requests_typed` ON `household_requests` (`requester_id`,`target_email_hash`) WHERE "household_requests"."target_email_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `household_requests_picked` ON `household_requests` (`requester_id`,`target_user_id`) WHERE "household_requests"."target_email_hash" IS NULL;--> statement-breakpoint
CREATE INDEX `household_requests_requester_id` ON `household_requests` (`requester_id`);--> statement-breakpoint
CREATE INDEX `household_requests_target_user_id` ON `household_requests` (`target_user_id`);--> statement-breakpoint
CREATE INDEX `household_requests_target_email_hash` ON `household_requests` (`target_email_hash`);--> statement-breakpoint
CREATE INDEX `household_requests_expires_at` ON `household_requests` (`expires_at`);--> statement-breakpoint
CREATE TABLE `pairing_codes` (
	`child_id` text PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`child_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pairing_codes_code_hash_unique` ON `pairing_codes` (`code_hash`);--> statement-breakpoint
CREATE INDEX `pairing_codes_expires_at` ON `pairing_codes` (`expires_at`);--> statement-breakpoint
CREATE INDEX `pairing_codes_created_by` ON `pairing_codes` (`created_by`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `household_step_up_until` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `adult_attested_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `adult_attested_age` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `child_consent_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `child_consent_version` text;