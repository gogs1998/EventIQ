CREATE TABLE `login_failures` (
	`promoter_id` text NOT NULL,
	`bucket` text NOT NULL,
	`failed_logins` integer NOT NULL,
	`first_failed_login_at` integer NOT NULL,
	PRIMARY KEY(`promoter_id`, `bucket`),
	FOREIGN KEY (`promoter_id`) REFERENCES `promoters`(`id`) ON UPDATE no action ON DELETE cascade
);
